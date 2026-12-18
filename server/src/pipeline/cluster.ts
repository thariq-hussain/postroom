import { and, asc, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { recordEvent } from "../lib/events.js";
import { embedTexts } from "../providers/registry.js";
import { cosine, embedInput, jaccard, titleTokens } from "./similarity.js";

/** Same story when embeddings are at least this similar. */
export const EMBED_THRESHOLD = 0.82;
/** Fallback when embeddings are unavailable: title token Jaccard. */
export const JACCARD_THRESHOLD = 0.5;
/** Only stories first seen in this window can gain new items. */
export const STORY_WINDOW_MS = 3 * 86400_000;
const BATCH = 500;
const EMBED_CHUNK = 64;

type Member = { title: string; tokens: Set<string>; embedding: number[] | null };
type Candidate = { storyId: number; members: Member[] };

/** Similarity of an item to a story: best match over the story's items. */
function similarity(item: Member, story: Candidate): { score: number; matched: boolean } {
  let best = 0;
  let matched = false;
  for (const m of story.members) {
    if (item.embedding && m.embedding && item.embedding.length === m.embedding.length) {
      const c = cosine(item.embedding, m.embedding);
      if (c > best) best = c;
      if (c >= EMBED_THRESHOLD) matched = true;
    } else {
      const j = jaccard(item.tokens, m.tokens);
      if (j >= JACCARD_THRESHOLD) {
        matched = true;
        // Put Jaccard on the cosine scale so the two can be compared when picking the best story.
        best = Math.max(best, EMBED_THRESHOLD + (1 - EMBED_THRESHOLD) * j);
      }
    }
  }
  return { score: best, matched };
}

/**
 * Attach items that have no story to an existing story from the last 3 days, or start a new story.
 * Embeds new items first (title + summary); falls back to title token overlap when embeddings fail.
 */
export async function clusterNew(): Promise<{ stories: number }> {
  const db = getDb();
  const pending = await db
    .select()
    .from(schema.items)
    .where(isNull(schema.items.storyId))
    .orderBy(asc(sql`coalesce(${schema.items.publishedAt}, ${schema.items.createdAt})`), asc(schema.items.id))
    .limit(BATCH);
  if (!pending.length) return { stories: 0 };

  // 1. Embeddings for items that lack one.
  const vectors = new Map<number, number[]>();
  for (const it of pending) if (it.embedding?.length) vectors.set(it.id, it.embedding);
  const toEmbed = pending.filter((it) => !vectors.has(it.id));
  for (let i = 0; i < toEmbed.length; i += EMBED_CHUNK) {
    const chunk = toEmbed.slice(i, i + EMBED_CHUNK);
    const out = await embedTexts(chunk.map((it) => embedInput(it.title, it.summary)));
    if (!out || out.length !== chunk.length) break; // provider down: text fallback for the rest
    for (let j = 0; j < chunk.length; j++) {
      const v = out[j]!;
      vectors.set(chunk[j]!.id, v);
      await db.update(schema.items).set({ embedding: v }).where(sql`${schema.items.id} = ${chunk[j]!.id}`);
    }
  }

  // 2. Candidate stories from the window with their member items.
  const since = new Date(Date.now() - STORY_WINDOW_MS);
  const recent = await db
    .select({ id: schema.stories.id })
    .from(schema.stories)
    .where(gte(schema.stories.firstSeenAt, since));
  const candidates = new Map<number, Candidate>();
  for (const s of recent) candidates.set(s.id, { storyId: s.id, members: [] });
  if (recent.length) {
    const members = await db
      .select({ storyId: schema.items.storyId, title: schema.items.title, embedding: schema.items.embedding })
      .from(schema.items)
      .where(and(isNotNull(schema.items.storyId), inArray(schema.items.storyId, recent.map((s) => s.id))));
    for (const m of members) {
      candidates.get(m.storyId!)?.members.push({ title: m.title, tokens: titleTokens(m.title), embedding: m.embedding?.length ? m.embedding : null });
    }
  }

  // 3. Assign.
  const touched = new Set<number>();
  let created = 0;
  for (const it of pending) {
    const me: Member = { title: it.title, tokens: titleTokens(it.title), embedding: vectors.get(it.id) ?? null };
    let best: { id: number; score: number } | null = null;
    for (const c of candidates.values()) {
      const s = similarity(me, c);
      if (s.matched && (!best || s.score > best.score)) best = { id: c.storyId, score: s.score };
    }
    let storyId: number;
    if (best) {
      storyId = best.id;
    } else {
      const [row] = await db
        .insert(schema.stories)
        .values({ title: it.title, summary: it.summary, firstSeenAt: it.publishedAt && it.publishedAt < new Date() ? it.publishedAt : new Date() })
        .returning({ id: schema.stories.id });
      storyId = row!.id;
      candidates.set(storyId, { storyId, members: [] });
      created += 1;
    }
    candidates.get(storyId)!.members.push(me);
    await db.update(schema.items).set({ storyId }).where(sql`${schema.items.id} = ${it.id}`);
    touched.add(storyId);
  }

  // 4. Refresh source counts and the best title/summary for every touched story.
  for (const storyId of touched) await refreshStory(storyId);

  await recordEvent({ type: "cluster.done", data: { items: pending.length, newStories: created, touched: touched.size, embeddings: vectors.size > 0 } });
  return { stories: touched.size };
}

/** Sources whose titles are written by a publisher rather than a forum poster. */
const PUBLISHER_KINDS = new Set(["rss", "newsapi"]);

/** Recompute sourceCount (distinct sources) and pick the best title and the richest summary. */
export async function refreshStory(storyId: number): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({
      id: schema.items.id,
      sourceId: schema.items.sourceId,
      title: schema.items.title,
      summary: schema.items.summary,
      sourceScore: schema.items.sourceScore,
      kind: schema.sources.kind,
    })
    .from(schema.items)
    .leftJoin(schema.sources, sql`${schema.sources.id} = ${schema.items.sourceId}`)
    .where(sql`${schema.items.storyId} = ${storyId}`)
    .orderBy(asc(schema.items.id));
  if (!rows.length) return;
  const distinct = new Set(rows.map((r) => (r.sourceId == null ? `item:${r.id}` : `src:${r.sourceId}`)));

  const titleQuality = (r: (typeof rows)[number]) => {
    const len = r.title.length;
    let q = 0;
    if (r.kind && PUBLISHER_KINDS.has(r.kind)) q += 3;
    if (len >= 25 && len <= 140) q += 2;
    else if (len > 140) q -= 1;
    if (/^(ask|show|tell) hn\b/i.test(r.title)) q -= 1;
    q += Math.min(1, Math.log10(1 + (r.sourceScore ?? 0)) / 3);
    return q;
  };
  const bestTitle = rows.reduce((a, b) => (titleQuality(b) > titleQuality(a) ? b : a));
  const bestSummary = rows.reduce((a, b) => (b.summary.length > a.summary.length ? b : a));

  await db
    .update(schema.stories)
    .set({ sourceCount: distinct.size, title: bestTitle.title, summary: bestSummary.summary })
    .where(sql`${schema.stories.id} = ${storyId}`);
}
