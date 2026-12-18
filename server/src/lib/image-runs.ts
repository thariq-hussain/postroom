/**
 * Image remakes started from the web, kept in memory so the post page can show "making new images" until they
 * land or fail, also after a reload. A restart ends the work itself, so losing this with the process is right.
 */
export type ImagesRun = { working: boolean; startedAt: string; finishedAt?: string; made?: number; error?: string };

const runs = new Map<number, ImagesRun>();
/** A finished run stays visible this long, so the page can say how it ended. */
const KEEP_MS = 10 * 60_000;

export function startImagesRun(postId: number, now = new Date()): ImagesRun {
  const run: ImagesRun = { working: true, startedAt: now.toISOString() };
  runs.set(postId, run);
  return run;
}

export function finishImagesRun(postId: number, result: { made: number; error?: string }, now = new Date()): void {
  const run = runs.get(postId);
  if (!run) return;
  runs.set(postId, { ...run, working: false, finishedAt: now.toISOString(), made: result.made, ...(result.error ? { error: result.error } : {}) });
}

export function imagesRun(postId: number, now = new Date()): ImagesRun | null {
  const run = runs.get(postId);
  if (!run) return null;
  if (!run.working && run.finishedAt && now.getTime() - Date.parse(run.finishedAt) > KEEP_MS) {
    runs.delete(postId);
    return null;
  }
  return run;
}

export function clearImagesRunsForTests(): void {
  runs.clear();
}

/**
 * Image work of any kind (the first images of a draft, a remake from the web or Telegram, a new background
 * picked in the Images tab) counted per post while it runs, so an approval can't land in the middle of it.
 * Every path that writes images goes through images/index.ts, which counts itself here. Postroom runs its web
 * server, bot and job workers in one process, so this is seen by every approval path.
 */
const work = new Map<number, { count: number; since: Date }>();

export function beginImageWork(postId: number, now = new Date()): void {
  const cur = work.get(postId);
  work.set(postId, { count: (cur?.count ?? 0) + 1, since: cur?.since ?? now });
}

export function endImageWork(postId: number): void {
  const cur = work.get(postId);
  if (!cur) return;
  if (cur.count <= 1) work.delete(postId);
  else work.set(postId, { ...cur, count: cur.count - 1 });
}

/** When image work for this post started, while any is running. */
export function imageWorkSince(postId: number): Date | null {
  return work.get(postId)?.since ?? null;
}

/** Run fn as image work for this post (nests safely). */
export async function withImageWork<T>(postId: number, fn: () => Promise<T>): Promise<T> {
  beginImageWork(postId);
  try {
    return await fn();
  } finally {
    endImageWork(postId);
  }
}

/**
 * Image work that has run this long is treated as hung for approval purposes, so a stuck provider call can't block
 * approving forever. If it does land later, the drift check after it voids the approval and says so.
 */
export const IMAGE_WORK_MAX_MS = 15 * 60_000;

/** True while images for this post are being made in this process (a run started from the web counts from its start). */
export function imageWorkActive(postId: number, now = new Date()): boolean {
  const fresh = (since: number) => now.getTime() - since < IMAGE_WORK_MAX_MS;
  const w = work.get(postId);
  if (w && fresh(w.since.getTime())) return true;
  const run = imagesRun(postId, now);
  return run?.working === true && fresh(Date.parse(run.startedAt));
}

export function clearImageWorkForTests(): void {
  work.clear();
}
