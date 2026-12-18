/**
 * Highlighter marks for shortlisted stories: two or three short phrases, copied word for word from the
 * story's summary, that carry what the reader needs to skim (the news itself, a number, why it matters to a
 * builder). The web draws them with a marker look; the rest of the summary is unchanged.
 *
 * One fast-tier call per run for all shortlisted stories that have not been asked about yet. Phrases
 * that are not an exact part of the summary are dropped, so the summary text is never changed.
 * highlightedAt is set even when nothing usable came back, so a story is asked about once.
 */
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { logger } from "../lib/logger.js";
import { BudgetExceededError, llmJson } from "../providers/registry.js";

const MAX_PHRASES = 3;
const MIN_SUMMARY = 120;
const MAX_PHRASE_WORDS = 14;

const Answer = z.object({
  stories: z.array(z.object({ id: z.coerce.number().int(), highlights: z.array(z.string()).default([]) })),
});

/** Keep only phrases that are an exact, non-overlapping part of the summary, in reading order. */
export function cleanHighlights(summary: string, phrases: string[]): string[] {
  const spans: { start: number; end: number; text: string }[] = [];
  for (const raw of phrases) {
    const text = raw.trim().replace(/^["'“”]+|["'“”]+$/g, "").replace(/[.,;:]+$/, "");
    if (text.length < 4 || text.split(/\s+/).length > MAX_PHRASE_WORDS) continue;
    const start = summary.indexOf(text);
    if (start < 0) continue;
    const end = start + text.length;
    if (spans.some((s) => start < s.end && end > s.start)) continue;
    spans.push({ start, end, text });
    if (spans.length >= MAX_PHRASES) break;
  }
  return spans.sort((a, b) => a.start - b.start).map((s) => s.text);
}

const SYSTEM = [
  "You mark key phrases in short news summaries with a highlighter, for a busy reader who skims.",
  "For each story pick 2 or 3 phrases that carry what the reader needs: what actually happened, the key number or name, and why it matters to someone who builds with AI.",
  "Each phrase must be copied exactly, character for character, from that story's summary. 3 to 12 words each. Do not paraphrase, fix or shorten words inside a phrase.",
  "Skip filler, hype and anything already in the title. If the summary has nothing worth marking, return an empty list.",
  'Reply with JSON only: {"stories":[{"id":1,"highlights":["exact phrase","exact phrase"]}]}',
].join("\n");

export async function highlightShortlisted(): Promise<{ highlighted: number }> {
  const db = getDb();
  const rows = await db
    .select({ id: schema.stories.id, title: schema.stories.title, summary: schema.stories.summary })
    .from(schema.stories)
    .where(and(eq(schema.stories.status, "shortlisted"), isNull(schema.stories.highlightedAt), ne(schema.stories.summary, "")))
    .limit(10);
  const now = new Date();
  const short = rows.filter((r) => r.summary.length < MIN_SUMMARY).map((r) => r.id);
  if (short.length) await db.update(schema.stories).set({ highlightedAt: now }).where(inArray(schema.stories.id, short));
  const todo = rows.filter((r) => r.summary.length >= MIN_SUMMARY);
  if (todo.length === 0) return { highlighted: 0 };

  let answer: z.infer<typeof Answer>;
  try {
    answer = await llmJson(
      {
        purpose: "highlight",
        tier: "fast",
        system: SYSTEM,
        messages: [{ role: "user", content: JSON.stringify(todo.map((r) => ({ id: r.id, title: r.title, summary: r.summary })), null, 1) }],
        maxTokens: 800,
        temperature: 0,
      },
      Answer,
    );
  } catch (err) {
    // Out of budget or the model failed: leave the stories unmarked so the next run tries again.
    if (!(err instanceof BudgetExceededError)) logger.warn({ err: err instanceof Error ? err.message : String(err) }, "highlight call failed");
    return { highlighted: 0 };
  }

  const byId = new Map(answer.stories.map((a) => [a.id, a.highlights]));
  let highlighted = 0;
  for (const r of todo) {
    const marks = cleanHighlights(r.summary, byId.get(r.id) ?? []);
    if (marks.length) highlighted++;
    await db.update(schema.stories).set({ highlights: marks, highlightedAt: now }).where(eq(schema.stories.id, r.id));
  }
  return { highlighted };
}
