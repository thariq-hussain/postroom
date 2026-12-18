/**
 * A publication's progress, step by step, for the app: what it is waiting on, the step it is on, and how it ended.
 * Kept on publications.progress (newest last). Writing it never fails a publish: errors are only logged.
 *
 * Publishers report their own steps through pre() and commitStep() (publishers/http.ts), which read the
 * publication being sent from an async context set by withPubProgress, so no publisher needs to know about this.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { PubStep, PubStepKind } from "../db/schema.js";
import { logger } from "../lib/logger.js";

/** Most lines kept per publication; the oldest go first. */
export const MAX_PUB_STEPS = 60;

const store = new AsyncLocalStorage<{ publicationId: number; attempt?: number }>();

/** Run fn with steps from publishers recorded on this publication. */
export function withPubProgress<T>(publicationId: number, attempt: number | undefined, fn: () => Promise<T>): Promise<T> {
  return store.run({ publicationId, ...(attempt !== undefined ? { attempt } : {}) }, fn);
}

/**
 * Add a line. A line with the same label and kind as the last one replaces it (a wait checked again every minute
 * stays one line), keeping when it first appeared in `since`.
 */
export async function addPubStep(
  publicationId: number,
  label: string,
  kind: PubStepKind = "step",
  opts: { detail?: string | null; attempt?: number } = {},
): Promise<void> {
  try {
    const now = new Date().toISOString();
    const attempt = opts.attempt ?? store.getStore()?.attempt;
    await getDb().transaction(async (tx) => {
      const [row] = await tx
        .select({ progress: schema.publications.progress })
        .from(schema.publications)
        .where(eq(schema.publications.id, publicationId))
        .for("update");
      if (!row) return;
      const steps = [...(row.progress ?? [])];
      const last = steps[steps.length - 1];
      const entry: PubStep = {
        at: now,
        label: label.slice(0, 160),
        kind,
        ...(attempt !== undefined ? { attempt } : {}),
        ...(opts.detail ? { detail: opts.detail.slice(0, 400) } : {}),
      };
      if (last && last.label === entry.label && last.kind === entry.kind && last.attempt === entry.attempt) {
        steps[steps.length - 1] = { ...entry, since: last.since ?? last.at };
      } else {
        steps.push(entry);
      }
      await tx
        .update(schema.publications)
        .set({ progress: steps.slice(-MAX_PUB_STEPS) })
        .where(eq(schema.publications.id, publicationId));
    });
  } catch (err) {
    logger.warn({ publicationId, label, err: err instanceof Error ? err.message : String(err) }, "publication progress not saved");
  }
}

/** Plain words for the step names publishers use. */
const FRIENDLY: [RegExp, string][] = [
  [/^X token$/, "Getting the X sign-in ready"],
  [/^X media upload$/, "Uploading the image to X"],
  [/^X create post$/, "Posting to X"],
  [/^LinkedIn image upload init$/, "Preparing the image upload to LinkedIn"],
  [/^LinkedIn image upload$/, "Uploading the image to LinkedIn"],
  [/^LinkedIn image processing$/, "Waiting for LinkedIn to process the image"],
  [/^LinkedIn create post$/, "Posting to LinkedIn"],
  [/^(Instagram|Threads) carousel item$/, "Uploading a carousel slide to $1"],
  [/^(Instagram|Threads) carousel item processing$/, "Waiting for $1 to process the slide"],
  [/^(Instagram|Threads) carousel container$/, "Putting the carousel together on $1"],
  [/^(Instagram|Threads) container$/, "Sending the post to $1"],
  [/^(Instagram|Threads) container processing$/, "Waiting for $1 to process the post"],
  [/^(Instagram|Threads) publish$/, "Making it live on $1"],
  [/^check existing article$/, "Checking the blog for an article at this address"],
  [/^read branch$/, "Reading the blog repository"],
  [/^read head commit$/, "Reading the latest blog commit"],
  [/^upload (.+)$/, "Uploading $1"],
  [/^create tree$/, "Preparing the blog commit"],
  [/^create commit$/, "Creating the blog commit"],
  [/^update branch$/, "Publishing the blog commit"],
];

export function friendlyStep(step: string): string {
  for (const [re, out] of FRIENDLY) if (re.test(step)) return step.replace(re, out);
  return step;
}

/**
 * Called by publishers as each step starts. Repeated steps (each carousel slide) update one line instead of adding
 * one per slide, so an eight-slide carousel stays readable.
 */
export async function noteStep(step: string): Promise<void> {
  const ctx = store.getStore();
  if (!ctx) return;
  await addPubStep(ctx.publicationId, friendlyStep(step), "step");
}

/** For tests and the clear action: read the lines. */
export async function pubSteps(publicationId: number): Promise<PubStep[]> {
  const [row] = await getDb()
    .select({ progress: schema.publications.progress })
    .from(schema.publications)
    .where(eq(schema.publications.id, publicationId));
  return row?.progress ?? [];
}
