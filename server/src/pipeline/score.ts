import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { recordEvent } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { getSettings, type Settings } from "../lib/settings.js";
import { autoFixText } from "../lib/text-rules.js";
import { BudgetExceededError, embedTexts, llmJson } from "../providers/registry.js";
import { cosine, embedInput, jaccard, titleTokens } from "./similarity.js";

export const SCORE_BATCH = 10;
/** Cap per run so one big ingest can't spend the whole day's budget. */
export const MAX_STORIES_PER_RUN = 60;
export const AVOID_PENALTY = 40;
export const REPEAT_PENALTY = 30;
export const REPEAT_WINDOW_MS = 14 * 86400_000;
export const REPEAT_EMBED_THRESHOLD = 0.85;
export const REPEAT_JACCARD_THRESHOLD = 0.45;

const ModelScore = z.object({
  id: z.coerce.number().int(),
  score: z.coerce.number(),
  reason: z.string().default(""),
  angle: z.string().default(""),
  topicTags: z.array(z.string()).default([]),
  avoid: z.boolean().default(false),
});
const ModelAnswer = z.object({ stories: z.array(ModelScore) });
export type ModelScore = z.infer<typeof ModelScore>;

export type BlendInput = {
  modelScore: number;
  /** Highest engagement among the story's items (Reddit score, HN points, GitHub stars). */
  maxSourceScore: number | null;
  /** Distinct sources that carried the story. */
  sourceCount: number;
  /** Mean `sources.weight` of those sources (1 = neutral). */
  sourceWeight: number;
  avoided: boolean;
  repeatsRecentPost: boolean;
};

/**
 * Final score, 0..100:
 *
 *   base        = 0.8 * modelScore                                (0..80, the model's judgement dominates)
 *   engagement  = 10 * min(1, log10(1 + maxSourceScore) / 3)      (0..10, saturates at about 1000 upvotes/points/stars)
 *   coverage    = min(10, 4 * (sourceCount - 1))                  (0, 4, 8, 10 for 1, 2, 3, 4+ sources)
 *   weightAdj   = clamp(10 * (sourceWeight - 1), -10, +10)        (sources the owner trusts more or less)
 *   penalties   = 40 if the story hits the avoid list, 30 if it repeats something published in the last 14 days
 *
 *   final = round(clamp(base + engagement + coverage + weightAdj - penalties, 0, 100))
 */
export function blendScore(i: BlendInput): number {
  const model = clamp(i.modelScore, 0, 100);
  const base = 0.8 * model;
  const engagement = i.maxSourceScore && i.maxSourceScore > 0 ? 10 * Math.min(1, Math.log10(1 + i.maxSourceScore) / 3) : 0;
  const coverage = Math.min(10, 4 * Math.max(0, i.sourceCount - 1));
  const weightAdj = clamp(10 * (i.sourceWeight - 1), -10, 10);
  const penalties = (i.avoided ? AVOID_PENALTY : 0) + (i.repeatsRecentPost ? REPEAT_PENALTY : 0);
  return Math.round(clamp(base + engagement + coverage + weightAdj - penalties, 0, 100));
}

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}

/** True when the text mentions an avoid-list term (whole words, case-insensitive). */
export function hitsAvoidList(text: string, avoid: string[]): boolean {
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  return avoid.some((term) => {
    const t = term.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return t.length > 0 && lower.includes(` ${t} `);
  });
}

export function scoringSystemPrompt(profile: Settings["profile"]): string {
  const topics = profile.topics
    .map((t) => `- ${t.name} (weight ${t.weight}${t.keywords.length ? `; keywords: ${t.keywords.join(", ")}` : ""})`)
    .join("\n");
  return [
    `You pick news stories for ${profile.name} to write about.`,
    `Who they are: ${profile.oneLiner}`,
    `Audience: ${profile.audience}`,
    `Topics they cover, with how much they care (0 to 1):\n${topics}`,
    `Never pick stories about: ${profile.avoid.join("; ")}.`,
    ...(profile.ownProjects.length
      ? [`Their own builds, which they can draw on for an angle:\n${profile.ownProjects.map((p) => `- ${p}`).join("\n")}`]
      : []),
    "",
    "For each story give:",
    "- score: 0 to 100. How strongly they should write about it today: fit with their weighted topics, how new and concrete it is, and whether a builder can act on it. Generic hype, funding rounds without substance and rehashes score low.",
    "- reason: one sentence on why.",
    "- angle: one or two sentences on what they could add from their own builds or setup. Be specific to their projects.",
    "- topicTags: 1 to 4 short lowercase tags.",
    "- avoid: true when the story is mainly about something on the never list.",
    "Plain language. Never use em dashes.",
    'Reply with JSON only: {"stories":[{"id":1,"score":72,"reason":"...","angle":"...","topicTags":["agents"],"avoid":false}]}',
  ].join("\n");
}

type StoryRow = typeof schema.stories.$inferSelect;
type StoryStats = { maxSourceScore: number | null; sourceWeight: number };

async function statsFor(storyIds: number[]): Promise<Map<number, StoryStats>> {
  const out = new Map<number, StoryStats>();
  if (!storyIds.length) return out;
  const rows = await getDb()
    .select({
      storyId: schema.items.storyId,
      maxScore: sql<number | null>`max(${schema.items.sourceScore})`,
      weight: sql<number | null>`avg(${schema.sources.weight})`,
    })
    .from(schema.items)
    .leftJoin(schema.sources, eq(schema.sources.id, schema.items.sourceId))
    .where(inArray(schema.items.storyId, storyIds))
    .groupBy(schema.items.storyId);
  for (const r of rows) {
    out.set(r.storyId!, {
      maxSourceScore: r.maxScore == null ? null : Number(r.maxScore),
      sourceWeight: r.weight == null ? 1 : Number(r.weight),
    });
  }
  return out;
}

type Published = { title: string; tokens: Set<string>; embedding: number[] | null };

async function recentlyPublished(): Promise<Published[]> {
  const rows = await getDb()
    .select({ title: schema.posts.title, seo: schema.posts.seoDescription })
    .from(schema.posts)
    .where(
      and(
        inArray(schema.posts.status, ["published", "partially_published"]),
        gte(schema.posts.updatedAt, new Date(Date.now() - REPEAT_WINDOW_MS)),
      ),
    );
  const withTitle = rows.filter((r) => r.title.trim());
  if (!withTitle.length) return [];
  const vecs = await embedTexts(withTitle.map((r) => embedInput(r.title, r.seo)));
  return withTitle.map((r, i) => ({ title: r.title, tokens: titleTokens(r.title), embedding: vecs?.[i] ?? null }));
}

/** Does this story repeat a recently published post? Embeddings when available, else title overlap. */
export function repeatsPublished(story: { tokens: Set<string>; embedding: number[] | null }, published: Published[]): boolean {
  return published.some((p) => {
    if (story.embedding && p.embedding && story.embedding.length === p.embedding.length) {
      return cosine(story.embedding, p.embedding) >= REPEAT_EMBED_THRESHOLD;
    }
    return jaccard(story.tokens, p.tokens) >= REPEAT_JACCARD_THRESHOLD;
  });
}

async function scoreBatch(batch: StoryRow[], s: Settings, published: Published[]): Promise<number> {
  const payload = batch.map((st) => ({ id: st.id, title: st.title, summary: st.summary.slice(0, 700), sources: st.sourceCount }));
  const answer = await llmJson(
    {
      purpose: "score",
      tier: "fast",
      system: scoringSystemPrompt(s.profile),
      messages: [{ role: "user", content: `Score these stories:\n${JSON.stringify(payload, null, 1)}` }],
      maxTokens: 2500,
      temperature: 0.2,
    },
    ModelAnswer,
  );
  const byId = new Map(answer.stories.map((a) => [a.id, a]));
  const stats = await statsFor(batch.map((b) => b.id));
  const storyVecs = published.length ? await embedTexts(batch.map((b) => embedInput(b.title, b.summary))) : null;

  let scored = 0;
  for (let i = 0; i < batch.length; i++) {
    const st = batch[i]!;
    const m = byId.get(st.id);
    if (!m) continue; // left for the next run
    const st2 = stats.get(st.id) ?? { maxSourceScore: null, sourceWeight: 1 };
    const tags = m.topicTags.map((t) => t.toLowerCase().trim()).filter(Boolean).slice(0, 6);
    const avoided = m.avoid || hitsAvoidList(`${st.title} ${st.summary} ${tags.join(" ")}`, s.profile.avoid);
    const repeats = repeatsPublished({ tokens: titleTokens(st.title), embedding: storyVecs?.[i] ?? null }, published);
    const final = blendScore({
      modelScore: m.score,
      maxSourceScore: st2.maxSourceScore,
      sourceCount: st.sourceCount,
      sourceWeight: st2.sourceWeight,
      avoided,
      repeatsRecentPost: repeats,
    });
    const notes = [avoided ? "matches the avoid list" : "", repeats ? "close to a post published in the last 14 days" : ""].filter(Boolean);
    const reason = autoFixText(m.reason.trim()) + (notes.length ? ` (Penalized: ${notes.join(", ")}.)` : "");
    await getDb()
      .update(schema.stories)
      .set({ score: final, scoreReason: reason.trim(), angle: autoFixText(m.angle.trim()) || null, topicTags: tags, scoredAt: new Date() })
      .where(eq(schema.stories.id, st.id));
    scored += 1;
  }
  return scored;
}

/** Score stories that have no score yet, 10 per model call, with the fast tier. */
export async function scoreNew(): Promise<{ scored: number }> {
  const pending = await getDb()
    .select()
    .from(schema.stories)
    .where(and(isNull(schema.stories.score), eq(schema.stories.status, "new")))
    .orderBy(asc(schema.stories.firstSeenAt), asc(schema.stories.id))
    .limit(MAX_STORIES_PER_RUN);
  if (!pending.length) return { scored: 0 };
  const s = await getSettings();
  const published = await recentlyPublished();

  let scored = 0;
  let failedBatches = 0;
  for (let i = 0; i < pending.length; i += SCORE_BATCH) {
    const batch = pending.slice(i, i + SCORE_BATCH);
    try {
      scored += await scoreBatch(batch, s, published);
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        await recordEvent({ type: "score.budget", level: "warn", data: { message: err.message, scored } });
        break;
      }
      failedBatches += 1;
      logger.warn({ err, storyIds: batch.map((b) => b.id) }, "score batch failed");
    }
  }
  await recordEvent({ type: "score.done", level: failedBatches ? "warn" : "info", data: { scored, pending: pending.length, failedBatches } });
  return { scored };
}
