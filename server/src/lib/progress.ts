import { and, asc, eq, gte, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { Platform, StepState } from "../db/schema.js";
import { logger } from "./logger.js";

/**
 * Live progress for a post's drafting run.
 *
 * Each step is one row in post_steps. The pipeline marks steps active and done as it goes, and the
 * web view polls GET /api/posts/:id/progress to draw them. Progress is best effort: a failed write
 * here is logged and never stops the pipeline.
 */

export type StepDef = { key: string; label: string };

export const RESEARCH_STEPS: StepDef[] = [
  { key: "search", label: "Searching the web" },
  { key: "facts", label: "Pulling out sourced facts" },
];

export const WRITING_STEPS: StepDef[] = [
  { key: "angle", label: "Choosing the angle" },
  { key: "outline", label: "Outlining" },
  { key: "draft", label: "Writing the article" },
  { key: "critic", label: "Critic pass" },
  { key: "revise", label: "Revising" },
];

export const VARIANT_LABELS: Record<Exclude<Platform, "blog">, string> = {
  linkedin: "LinkedIn post",
  x: "X thread",
  threads: "Threads post",
  instagram: "Instagram carousel",
};

export const IMAGE_STEPS: StepDef[] = [
  { key: "images", label: "Making the background art" },
  { key: "cards", label: "Laying out the image cards" },
];

export const variantKey = (p: Platform) => `variant_${p}`;

/** Rough first guesses (ms) used until this server has timed a few runs of its own. */
export const DEFAULT_MS: Record<string, number> = {
  search: 20_000,
  facts: 25_000,
  angle: 6_000,
  outline: 15_000,
  draft: 60_000,
  critic: 20_000,
  revise: 60_000,
  variant_linkedin: 15_000,
  variant_x: 15_000,
  variant_threads: 10_000,
  variant_instagram: 20_000,
  images: 30_000,
  cards: 5_000,
  read: 25_000,
};

/** The full plan for a run that starts with research. */
export function draftPlan(socialPlatforms: Platform[]): StepDef[] {
  const variants = socialPlatforms
    .filter((p): p is Exclude<Platform, "blog"> => p !== "blog")
    .map((p) => ({ key: variantKey(p), label: VARIANT_LABELS[p] }));
  return [...RESEARCH_STEPS, ...WRITING_STEPS, ...variants, ...IMAGE_STEPS];
}

async function safe(what: string, postId: number, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    logger.warn({ err, postId, what }, "progress write failed");
  }
}

/** Replace any earlier run's steps with a fresh pending plan. Steps named in keep (e.g. a finished read of a shared link) stay. */
export async function planRun(postId: number, steps: StepDef[], opts: { keep?: string[] } = {}): Promise<void> {
  await safe("plan", postId, async () => {
    const db = getDb();
    const keep = (opts.keep ?? []).filter((k) => !steps.some((s) => s.key === k));
    await db
      .delete(schema.postSteps)
      .where(keep.length ? and(eq(schema.postSteps.postId, postId), notInArray(schema.postSteps.key, keep)) : eq(schema.postSteps.postId, postId));
    if (steps.length) {
      await db.insert(schema.postSteps).values(steps.map((s, i) => ({ postId, key: s.key, label: s.label, position: i, state: "pending" as const })));
    }
  });
}

async function setStep(postId: number, def: StepDef, state: StepState, extra: { detail?: string | null; start?: boolean; end?: boolean } = {}) {
  await safe(state, postId, async () => {
    const now = new Date();
    const set: Partial<typeof schema.postSteps.$inferInsert> = { state };
    if (extra.detail !== undefined) set.detail = extra.detail;
    if (extra.start) {
      set.startedAt = now;
      set.endedAt = null;
    }
    if (extra.end) set.endedAt = now;
    await getDb()
      .insert(schema.postSteps)
      .values({
        postId,
        key: def.key,
        label: def.label,
        position: 1000,
        state,
        detail: extra.detail ?? null,
        startedAt: extra.start ? now : null,
        endedAt: extra.end ? now : null,
      })
      .onConflictDoUpdate({ target: [schema.postSteps.postId, schema.postSteps.key], set });
  });
}

export const startStep = (postId: number, def: StepDef, detail?: string) => setStep(postId, def, "active", { start: true, detail: detail ?? null });
export const finishStep = (postId: number, def: StepDef, detail?: string) => setStep(postId, def, "done", { end: true, ...(detail !== undefined ? { detail } : {}) });
export const failStep = (postId: number, def: StepDef, detail: string) => setStep(postId, def, "failed", { end: true, detail: detail.slice(0, 200) });
export const skipStep = (postId: number, def: StepDef, detail?: string) => setStep(postId, def, "skipped", { end: true, detail: detail ?? null });

/** Run fn as one tracked step: active while it runs, then done (with an optional detail) or failed. */
export async function track<T>(postId: number, def: StepDef, fn: () => Promise<T>, detail?: (r: T) => string | undefined): Promise<T> {
  await startStep(postId, def);
  try {
    const r = await fn();
    let d: string | undefined;
    try {
      d = detail?.(r);
    } catch {
      d = undefined;
    }
    await finishStep(postId, def, d);
    return r;
  } catch (err) {
    await failStep(postId, def, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

/**
 * Mark whatever step is still active as failed (used when a job dies outside a tracked step), and the steps
 * that never started as skipped, so the progress view doesn't keep showing them as waiting.
 */
export async function failActiveSteps(postId: number, detail: string): Promise<void> {
  await safe("fail-active", postId, async () => {
    const db = getDb();
    const now = new Date();
    await db
      .update(schema.postSteps)
      .set({ state: "failed", endedAt: now, detail: detail.slice(0, 200) })
      .where(and(eq(schema.postSteps.postId, postId), eq(schema.postSteps.state, "active")));
    await db
      .update(schema.postSteps)
      .set({ state: "skipped", endedAt: now, detail: "Stopped before this step" })
      .where(and(eq(schema.postSteps.postId, postId), eq(schema.postSteps.state, "pending")));
  });
}

/**
 * The job hit an error and will run again by itself: show the step that broke as trying again, and leave the
 * steps that never started waiting, since the next attempt will reach them.
 */
export async function retryActiveSteps(postId: number, detail: string): Promise<void> {
  await safe("retry-active", postId, async () => {
    await getDb()
      .update(schema.postSteps)
      .set({ state: "failed", endedAt: new Date(), detail: `Trying again: ${detail}`.slice(0, 200) })
      .where(and(eq(schema.postSteps.postId, postId), eq(schema.postSteps.state, "active")));
  });
}

export type StepView = {
  key: string;
  label: string;
  state: StepState;
  detail: string | null;
  startedAt: string | null;
  endedAt: string | null;
};

export async function stepsFor(postId: number): Promise<StepView[]> {
  const rows = await getDb()
    .select()
    .from(schema.postSteps)
    .where(eq(schema.postSteps.postId, postId))
    .orderBy(asc(schema.postSteps.position), asc(schema.postSteps.id));
  return rows.map((r) => ({
    key: r.key,
    label: r.label,
    state: r.state,
    detail: r.detail,
    startedAt: r.startedAt?.toISOString() ?? null,
    endedAt: r.endedAt?.toISOString() ?? null,
  }));
}

/** Median time per step over the last 30 days of finished steps, falling back to DEFAULT_MS. */
export async function typicalStepMs(): Promise<Record<string, number>> {
  const out: Record<string, number> = { ...DEFAULT_MS };
  try {
    const since = new Date(Date.now() - 30 * 24 * 3600_000);
    const rows = await getDb()
      .select({
        key: schema.postSteps.key,
        ms: sql<number>`percentile_cont(0.5) within group (order by extract(epoch from ${schema.postSteps.endedAt} - ${schema.postSteps.startedAt}) * 1000)`,
        n: sql<number>`count(*)`,
      })
      .from(schema.postSteps)
      .where(and(eq(schema.postSteps.state, "done"), gte(schema.postSteps.endedAt, since)))
      .groupBy(schema.postSteps.key);
    for (const r of rows) {
      const ms = Number(r.ms);
      if (Number.isFinite(ms) && ms > 0) out[r.key] = Math.round(ms);
    }
  } catch (err) {
    logger.warn({ err }, "typical step times failed");
  }
  return out;
}
