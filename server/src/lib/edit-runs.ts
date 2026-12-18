/**
 * Writer edits the owner asked for (from the web or Telegram), kept in memory so the post page can show "rewriting" until
 * the new text lands or the edit fails, also after a reload. A restart ends the work itself, so losing this with the
 * process is right.
 */
export type EditTarget = string;
export type EditRun = {
  working: boolean;
  target: EditTarget;
  instruction: string;
  via: "web" | "telegram";
  startedAt: string;
  finishedAt?: string;
  error?: string;
};

const runs = new Map<number, EditRun>();
/** A finished edit stays visible this long, so the page can say how it ended. */
const KEEP_MS = 5 * 60_000;
/** An edit that has run this long is treated as gone (a hung model call), so it can't lock the box forever. */
export const EDIT_MAX_MS = 15 * 60_000;

export function startEditRun(postId: number, run: { target: EditTarget; instruction: string; via: "web" | "telegram" }, now = new Date()): EditRun {
  const r: EditRun = { working: true, ...run, instruction: run.instruction.slice(0, 300), startedAt: now.toISOString() };
  runs.set(postId, r);
  return r;
}

export function finishEditRun(postId: number, result: { error?: string } = {}, now = new Date()): void {
  const run = runs.get(postId);
  if (!run) return;
  runs.set(postId, { ...run, working: false, finishedAt: now.toISOString(), ...(result.error ? { error: result.error.slice(0, 300) } : {}) });
}

export function editRun(postId: number, now = new Date()): EditRun | null {
  const run = runs.get(postId);
  if (!run) return null;
  const t = now.getTime();
  if (run.working && t - Date.parse(run.startedAt) > EDIT_MAX_MS) {
    const gone: EditRun = { ...run, working: false, finishedAt: now.toISOString(), error: "The edit took too long and was stopped. Try again." };
    runs.set(postId, gone);
    return gone;
  }
  if (!run.working && run.finishedAt && t - Date.parse(run.finishedAt) > KEEP_MS) {
    runs.delete(postId);
    return null;
  }
  return run;
}

export function editRunning(postId: number, now = new Date()): boolean {
  return Boolean(editRun(postId, now)?.working);
}

export function clearEditRunsForTests(): void {
  runs.clear();
}
