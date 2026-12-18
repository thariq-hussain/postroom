import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { recordEvent } from "../lib/events.js";
import { autoFixText, checkText } from "../lib/text-rules.js";
import { embedTexts, llmJson } from "../providers/registry.js";
import { learnSystem, learnUser } from "./prompts/learn.js";

const MAX_SAMPLE_CHARS = 1200;

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function trimSample(t: string): string {
  const s = t.trim();
  if (s.length <= MAX_SAMPLE_CHARS) return s;
  const cut = s.slice(0, MAX_SAMPLE_CHARS);
  const lastBreak = Math.max(cut.lastIndexOf("\n\n"), cut.lastIndexOf(". "));
  return (lastBreak > MAX_SAMPLE_CHARS / 2 ? cut.slice(0, lastBreak + 1) : cut).trim();
}

/**
 * Few-shot samples of the owner's writing. With a topic and stored embeddings, the most similar samples win;
 * otherwise the newest ones.
 */
export async function voiceExamples(k = 4, topic?: string): Promise<string[]> {
  const rows = await getDb().select().from(schema.voiceSamples).orderBy(desc(schema.voiceSamples.createdAt), desc(schema.voiceSamples.id)).limit(200);
  if (rows.length === 0 || k <= 0) return [];
  const withEmb = rows.filter((r) => Array.isArray(r.embedding) && r.embedding.length > 0);
  if (topic && withEmb.length > 0) {
    const q = await embedTexts([topic]);
    const qv = q?.[0];
    if (qv) {
      const ranked = withEmb
        .map((r) => ({ r, score: cosine(qv, r.embedding as number[]) }))
        .sort((a, b) => b.score - a.score)
        .map((x) => x.r);
      // Fill up with newest samples that have no embedding, if needed.
      const rest = rows.filter((r) => !withEmb.includes(r));
      return [...ranked, ...rest].slice(0, k).map((r) => trimSample(r.text));
    }
  }
  return rows.slice(0, k).map((r) => trimSample(r.text));
}

const LearnOut = z.object({
  rules: z.array(z.object({ rule: z.string().min(5).max(300), editIds: z.array(z.number().int()) })).max(10),
});

/**
 * Turn unlearned edits into at most 3 new voice rules (each backed by 2+ edits), append them to
 * settings.profile.voiceRules and mark the edits learned.
 */
export async function learnFromEdits(): Promise<{ rulesAdded: number }> {
  const db = getDb();
  const edits = await db
    .select()
    .from(schema.editEvents)
    .where(eq(schema.editEvents.learned, false))
    .orderBy(schema.editEvents.createdAt, schema.editEvents.id)
    .limit(60);
  if (edits.length < 2) return { rulesAdded: 0 };

  const settings = await getSettings();
  const profile = settings.profile;
  const out = await llmJson(
    {
      purpose: "learn",
      tier: "writer",
      system: learnSystem(profile),
      messages: [
        {
          role: "user",
          content: learnUser(edits.map((e) => ({ id: e.id, target: e.platform ?? "article", instruction: e.instruction, before: e.before, after: e.after }))),
        },
      ],
      maxTokens: 2000,
    },
    LearnOut,
  );

  const validIds = new Set(edits.map((e) => e.id));
  const existing = new Set(profile.voiceRules.map((r) => r.trim().toLowerCase()));
  const added: { rule: string; editIds: number[] }[] = [];
  for (const r of out.rules) {
    if (added.length >= 3) break;
    const support = [...new Set(r.editIds.filter((id) => validIds.has(id)))];
    if (support.length < 2) continue;
    const rule = autoFixText(r.rule.trim()).replace(/\s+/g, " ");
    if (!rule || existing.has(rule.toLowerCase())) continue;
    if (checkText(rule, { bannedPhrases: profile.bannedPhrases }).length > 0) continue;
    existing.add(rule.toLowerCase());
    added.push({ rule, editIds: support });
  }

  if (added.length > 0) {
    await updateSetting("profile", { ...profile, voiceRules: [...profile.voiceRules, ...added.map((a) => a.rule)] });
  }
  await db
    .update(schema.editEvents)
    .set({ learned: true })
    .where(inArray(schema.editEvents.id, edits.map((e) => e.id)));
  await recordEvent({
    type: "voice.learned",
    entity: "settings",
    data: { editsReviewed: edits.length, rulesAdded: added },
  });
  return { rulesAdded: added.length };
}
