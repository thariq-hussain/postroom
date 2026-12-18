import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { recordEvent } from "../lib/events.js";
import { getSettings } from "../lib/settings.js";
import { enqueue, JOBS } from "../jobs/queue.js";
import { canonicalizeUrl, isHttpUrl } from "./ingest/canonical.js";
import { fetchReadable } from "./ingest/readable.js";
import type { FetchFn } from "./ingest/types.js";
import { appTz } from "../lib/tz.js";
import { zonedDate, zonedTimeToUtc } from "../publishers/util.js";

export const SHORTLIST_WINDOW_MS = 48 * 3600_000;
/** Start of today (local midnight) in the app time zone, daylight saving included. */
export function localDayStart(now: Date = new Date(), tz: string = appTz()): Date {
  const [y, m, d] = zonedDate(now, tz).split("-").map(Number) as [number, number, number];
  return zonedTimeToUtc(y, m, d, 0, 0, tz);
}

function actorFor(via: "telegram" | "web" | "auto"): "telegram" | "web" | "system" {
  return via === "auto" ? "system" : via;
}

/**
 * Mark the top N new stories from the last 48h with score >= minScoreToShortlist as shortlisted.
 * Earlier shortlisted stories that were never picked go back to "new" (or "archived" once out of the window),
 * so each shortlist is fresh. Returns story ids, best first.
 */
export async function buildShortlist(): Promise<number[]> {
  const db = getDb();
  const s = await getSettings();
  const since = new Date(Date.now() - SHORTLIST_WINDOW_MS);

  await db.update(schema.stories).set({ status: "archived" }).where(and(eq(schema.stories.status, "shortlisted"), lt(schema.stories.firstSeenAt, since)));
  await db.update(schema.stories).set({ status: "new" }).where(eq(schema.stories.status, "shortlisted"));

  const top = await db
    .select({ id: schema.stories.id, score: schema.stories.score })
    .from(schema.stories)
    .where(
      and(
        eq(schema.stories.status, "new"),
        gte(schema.stories.score, s.schedule.minScoreToShortlist),
        gte(schema.stories.firstSeenAt, since),
      ),
    )
    .orderBy(desc(schema.stories.score), desc(schema.stories.sourceCount), desc(schema.stories.firstSeenAt))
    .limit(Math.max(0, s.schedule.shortlistSize));
  const ids = top.map((t) => t.id);
  if (ids.length) await db.update(schema.stories).set({ status: "shortlisted" }).where(inArray(schema.stories.id, ids));
  await recordEvent({ type: "shortlist.built", entity: "story", data: { storyIds: ids, scores: top.map((t) => t.score) } });
  return ids;
}

/**
 * Fill the shortlist back up to its size from the best new stories, keeping the ones already on it.
 * Runs after a pick or a skip, and at startup, so the shortlist doesn't sit empty until the next
 * morning's build. Returns the ids it added.
 */
export async function topUpShortlist(): Promise<number[]> {
  const db = getDb();
  const s = await getSettings();
  const since = new Date(Date.now() - SHORTLIST_WINDOW_MS);
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.stories)
    .where(and(eq(schema.stories.status, "shortlisted"), gte(schema.stories.firstSeenAt, since)));
  const room = Math.max(0, s.schedule.shortlistSize - n);
  if (room === 0) return [];
  const top = await db
    .select({ id: schema.stories.id, score: schema.stories.score })
    .from(schema.stories)
    .where(
      and(
        eq(schema.stories.status, "new"),
        gte(schema.stories.score, s.schedule.minScoreToShortlist),
        gte(schema.stories.firstSeenAt, since),
      ),
    )
    .orderBy(desc(schema.stories.score), desc(schema.stories.sourceCount), desc(schema.stories.firstSeenAt))
    .limit(room);
  const ids = top.map((t) => t.id);
  if (!ids.length) return [];
  await db.update(schema.stories).set({ status: "shortlisted" }).where(inArray(schema.stories.id, ids));
  await recordEvent({ type: "shortlist.topped_up", entity: "story", data: { storyIds: ids, scores: top.map((t) => t.score) } });
  await enqueue(JOBS.highlightShortlist, {}, { singletonKey: "highlight.shortlist" });
  return ids;
}

/**
 * Pick a story: creates a post (status "drafting", angle copied), marks the story picked and
 * enqueues research. Picking an already picked story returns its existing post.
 */
export async function pickStory(storyId: number, via: "telegram" | "web" | "auto"): Promise<number> {
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const [story] = await tx.select().from(schema.stories).where(eq(schema.stories.id, storyId)).for("update");
    if (!story) throw new Error(`story ${storyId} not found`);
    const [existing] = await tx
      .select({ id: schema.posts.id })
      .from(schema.posts)
      .where(and(eq(schema.posts.storyId, storyId), sql`${schema.posts.status} <> 'skipped'`))
      .orderBy(desc(schema.posts.id))
      .limit(1);
    if (existing && story.status === "picked") return { postId: existing.id, created: false };
    const [post] = await tx
      .insert(schema.posts)
      .values({ storyId, kind: "article", status: "drafting", angle: story.angle, title: story.title })
      .returning({ id: schema.posts.id });
    await tx.update(schema.stories).set({ status: "picked", pickedAt: new Date() }).where(eq(schema.stories.id, storyId));
    return { postId: post!.id, created: true };
  });
  if (result.created) {
    await enqueue(JOBS.researchStory, { postId: result.postId });
    await recordEvent({ actor: actorFor(via), type: "story.picked", entity: "story", entityId: storyId, data: { postId: result.postId, via } });
    await topUpShortlist();
  }
  return result.postId;
}

export async function skipStory(storyId: number, via: "telegram" | "web" = "web"): Promise<void> {
  const [row] = await getDb()
    .update(schema.stories)
    .set({ status: "skipped" })
    .where(eq(schema.stories.id, storyId))
    .returning({ id: schema.stories.id });
  if (!row) throw new Error(`story ${storyId} not found`);
  await recordEvent({ actor: via, type: "story.skipped", entity: "story", entityId: storyId });
  await topUpShortlist();
}

/**
 * Gate 1 in "auto" mode: when nothing was picked today (app time zone), pick the highest shortlisted story.
 * Returns the new post id, or null when the gate is manual, something was already picked, or the shortlist is empty.
 */
export async function autoConfirmPick(): Promise<number | null> {
  const s = await getSettings();
  if (s.gates.pick !== "auto") return null;
  const db = getDb();
  const [pickedToday] = await db
    .select({ id: schema.stories.id })
    .from(schema.stories)
    .where(gte(schema.stories.pickedAt, localDayStart()))
    .limit(1);
  if (pickedToday) return null;
  const [top] = await db
    .select({ id: schema.stories.id })
    .from(schema.stories)
    .where(eq(schema.stories.status, "shortlisted"))
    .orderBy(desc(schema.stories.score), desc(schema.stories.sourceCount), desc(schema.stories.firstSeenAt))
    .limit(1);
  if (!top) return null;
  return pickStory(top.id, "auto");
}

let manualFetch: FetchFn | undefined;
/** Tests can inject a fetch; defaults to global fetch. */
export function setPickFetch(f: FetchFn | undefined): void {
  manualFetch = f;
}

/**
 * A post the owner started by hand. For a URL, reuse the story that already holds that URL or make one
 * from the fetched page title; for a free-text idea, the post has only the seed. Enqueues research.
 */
export async function createManualPost(seed: string, via: "telegram" | "web" = "web"): Promise<number> {
  const text = seed.trim();
  if (!text) throw new Error("seed is empty");
  const db = getDb();
  let storyId: number | null = null;
  let title = "";
  let angle: string | null = null;

  if (isHttpUrl(text) && !/\s/.test(text)) {
    const canonicalUrl = canonicalizeUrl(text);
    const [known] = await db
      .select({ storyId: schema.items.storyId })
      .from(schema.items)
      .where(eq(schema.items.canonicalUrl, canonicalUrl));
    if (known?.storyId) {
      const [story] = await db.select().from(schema.stories).where(eq(schema.stories.id, known.storyId));
      if (story) {
        storyId = story.id;
        title = story.title;
        angle = story.angle;
      }
    }
    if (!storyId) {
      const page = await fetchReadable(manualFetch ?? ((...a) => fetch(...a)), text);
      if (page?.title) {
        const summary = page.text || page.excerpt;
        const [story] = await db
          .insert(schema.stories)
          .values({ title: page.title, summary, status: "picked", pickedAt: new Date() })
          .returning({ id: schema.stories.id });
        storyId = story!.id;
        title = page.title;
        await db
          .insert(schema.items)
          .values({ url: text, canonicalUrl, title: page.title, summary, storyId, publishedAt: new Date(), raw: { manual: true } })
          .onConflictDoUpdate({ target: schema.items.canonicalUrl, set: { storyId } });
      }
    }
    if (storyId) {
      await db.update(schema.stories).set({ status: "picked", pickedAt: new Date() }).where(eq(schema.stories.id, storyId));
    }
  }

  const [post] = await db
    .insert(schema.posts)
    .values({ storyId, seed: text, kind: "article", status: "drafting", title, angle })
    .returning({ id: schema.posts.id });
  const postId = post!.id;
  await enqueue(JOBS.researchStory, { postId });
  await recordEvent({ actor: via, type: "post.manual", entity: "post", entityId: postId, data: { storyId, isUrl: isHttpUrl(text) } });
  return postId;
}
