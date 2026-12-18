import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { PLATFORMS, type ResearchFact } from "../db/schema.js";
import { getSettings } from "../lib/settings.js";
import { recordEvent } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { autoFixText } from "../lib/text-rules.js";
import { enqueue, JOBS, willRetry } from "../jobs/queue.js";
import { draftPlan, failActiveSteps, finishStep, planRun, RESEARCH_STEPS, retryActiveSteps, startStep } from "../lib/progress.js";
import { llmJson, webResearch } from "../providers/registry.js";
import type { SearchResult } from "../providers/types.js";
import { researchSystem, researchUser } from "./prompts/research.js";
import { stopMessage } from "./retry.js";
import { pushPostStopped } from "../push/notify.js";

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

export function normalizeUrl(u: string): string {
  try {
    const url = new URL(u.trim());
    url.hash = "";
    for (const k of [...url.searchParams.keys()]) if (/^utm_|^ref$|^fbclid$|^gclid$/i.test(k)) url.searchParams.delete(k);
    let s = url.toString();
    if (s.endsWith("/")) s = s.slice(0, -1);
    return s.replace(/^http:\/\//, "https://").replace("://www.", "://").toLowerCase();
  } catch {
    return u.trim().toLowerCase();
  }
}

const ResearchOut = z.object({
  brief: z.string().min(1),
  facts: z
    .array(
      z.object({
        claim: z.string().min(1),
        sourceUrl: z.string().min(1),
        quote: z.string().optional().nullable(),
      }),
    )
    .max(40),
});

export async function setPostFailed(postId: number, step: string, err: unknown): Promise<void> {
  const message = `${step}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 1000);
  await getDb().update(schema.posts).set({ status: "failed", error: message, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  await recordEvent({ type: `${step}.failed`, entity: "post", entityId: postId, level: "error", data: { error: message } });
}

/**
 * The job broke but pg-boss will run it again: keep the post in drafting so it isn't shown as failed while
 * the next attempt is on its way. Returns false when no automatic retry is coming.
 */
export async function markRetrying(postId: number, step: string, err: unknown): Promise<boolean> {
  if (!willRetry()) return false;
  const message = err instanceof Error ? err.message : String(err);
  await retryActiveSteps(postId, message);
  await getDb().update(schema.posts).set({ status: "drafting", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  await recordEvent({ type: `${step}.retrying`, entity: "post", entityId: postId, level: "warn", data: { error: message.slice(0, 1000) } });
  return true;
}

/** Research the post's story (or the owner's manual seed), save facts with sources, then queue the draft. */
export async function researchPost(postId: number): Promise<void> {
  const db = getDb();
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new Error(`post ${postId} not found`);

  try {
    await db.update(schema.posts).set({ status: "drafting", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
    const planSettings = await getSettings();
    await planRun(postId, draftPlan(PLATFORMS.filter((p) => planSettings.platforms.enabled[p] !== false)), { keep: ["read"] });
    const story = post.storyId ? (await db.select().from(schema.stories).where(eq(schema.stories.id, post.storyId)))[0] : undefined;
    const items = story
      ? await db.select().from(schema.items).where(eq(schema.items.storyId, story.id)).orderBy(desc(schema.items.publishedAt)).limit(12)
      : [];

    const seed = post.seed?.trim() ?? "";
    if (!story && !seed) throw new Error("post has neither a story nor a seed");

    const topic = story ? [story.title, story.summary].filter(Boolean).join("\n") : seed;
    const itemUrls = items.map((i) => i.url).slice(0, 2);
    const query = story ? [story.title, story.summary, ...itemUrls].filter(Boolean).join("\n") : seed;

    let web: { notes: string; sources: SearchResult[] } = { notes: "", sources: [] };
    const searchStep = RESEARCH_STEPS[0]!;
    await startStep(postId, searchStep);
    try {
      web = await webResearch(query, { recencyDays: 3 });
      await finishStep(postId, searchStep, `${web.sources.length} ${web.sources.length === 1 ? "source" : "sources"} found`);
    } catch (err) {
      await finishStep(postId, searchStep, "Web search failed, using the story's own links");
      logger.warn({ postId, err: err instanceof Error ? err.message : String(err) }, "web research failed, continuing with story items");
      await recordEvent({ type: "research.web_failed", entity: "post", entityId: postId, level: "warn", data: { error: String(err instanceof Error ? err.message : err).slice(0, 300) } });
    }

    // Every URL the model may cite: story items, web sources, and URLs in the owner's seed.
    const allowed = new Map<string, string>();
    const sources: { url: string; title?: string }[] = [];
    const addUrl = (url: string, title?: string) => {
      const key = normalizeUrl(url);
      if (!/^https?:\/\//i.test(url) || allowed.has(key)) return;
      allowed.set(key, url);
      sources.push(title ? { url, title } : { url });
    };
    for (const i of items) addUrl(i.url, i.title);
    for (const s of web.sources) addUrl(s.url, s.title);
    for (const u of seed.match(URL_RE) ?? []) addUrl(u.replace(/[.,;:]+$/, ""));

    const settings = await getSettings();
    const factsStep = RESEARCH_STEPS[1]!;
    await startStep(postId, factsStep, `Reading ${sources.length} ${sources.length === 1 ? "source" : "sources"}`);
    const out = await llmJson(
      {
        purpose: "research",
        tier: "writer",
        system: researchSystem(settings.profile),
        messages: [
          {
            role: "user",
            content: researchUser({
              topic,
              items: items.map((i) => ({ title: i.title, url: i.url, summary: i.summary.slice(0, 1500) })),
              notes: web.notes,
              sources: web.sources,
            }),
          },
        ],
        maxTokens: 6000,
      },
      ResearchOut,
    );

    const facts: ResearchFact[] = [];
    let dropped = 0;
    for (const f of out.facts) {
      const url = allowed.get(normalizeUrl(f.sourceUrl));
      if (!url) {
        dropped++;
        continue;
      }
      const fact: ResearchFact = { claim: autoFixText(f.claim.trim()), sourceUrl: url };
      if (f.quote && f.quote.trim()) fact.quote = f.quote.trim();
      facts.push(fact);
    }

    await finishStep(postId, factsStep, `${facts.length} sourced ${facts.length === 1 ? "fact" : "facts"}${dropped ? `, ${dropped} without a source dropped` : ""}`);

    await db.delete(schema.research).where(eq(schema.research.postId, postId));
    const [row] = await db
      .insert(schema.research)
      .values({
        storyId: story?.id ?? null,
        postId,
        brief: autoFixText(out.brief.trim()),
        notes: web.notes,
        facts,
        sources,
      })
      .returning({ id: schema.research.id });

    if (!post.angle && story?.angle) {
      await db.update(schema.posts).set({ angle: story.angle }).where(eq(schema.posts.id, postId));
    }

    await recordEvent({
      type: "research.done",
      entity: "post",
      entityId: postId,
      data: { researchId: row?.id, facts: facts.length, droppedUnsourcedFacts: dropped, sources: sources.length },
    });
    await enqueue(JOBS.draftPost, { postId });
  } catch (err) {
    // A budget or credit stop won't clear on an automatic retry minutes later; the owner fixes it and presses Try again.
    const stop = stopMessage(err);
    if (!stop && (await markRetrying(postId, "research", err))) throw err;
    const reason = stop ? new Error(stop) : err;
    await failActiveSteps(postId, reason instanceof Error ? reason.message : String(reason));
    await setPostFailed(postId, "research", reason);
    if (stop) {
      await pushPostStopped(postId, (reason as Error).message);
      return;
    }
    throw err;
  }
}
