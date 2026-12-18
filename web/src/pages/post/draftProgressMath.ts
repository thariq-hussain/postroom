import type { DraftStep } from "../../api/types";

/**
 * Pure helpers for the live drafting view: which phase a step belongs to, how long it has run and
 * how long the whole run probably has left. Kept apart from the component so they can be tested.
 */

export type PhaseId = "research" | "writing" | "platforms" | "images";

export const PHASES: { id: PhaseId; label: string }[] = [
  { id: "research", label: "Research" },
  { id: "writing", label: "Writing" },
  { id: "platforms", label: "Platforms" },
  { id: "images", label: "Images" },
];

export function phaseOf(key: string): PhaseId {
  if (key === "search" || key === "facts") return "research";
  if (key.startsWith("variant_")) return "platforms";
  if (key === "images" || key === "cards") return "images";
  return "writing";
}

const FINISHED = new Set(["done", "skipped", "failed"]);
export const isFinished = (s: DraftStep) => FINISHED.has(s.state);

/** Milliseconds a step has run: end minus start, or now minus start while it runs. */
export function stepMs(s: DraftStep, now: number): number | null {
  if (!s.startedAt) return null;
  const start = Date.parse(s.startedAt);
  const end = s.endedAt ? Date.parse(s.endedAt) : now;
  return Math.max(0, end - start);
}

/** When the run started: the earliest step start. */
export function runStart(steps: DraftStep[]): number | null {
  const starts = steps.map((s) => (s.startedAt ? Date.parse(s.startedAt) : NaN)).filter(Number.isFinite);
  return starts.length ? Math.min(...starts) : null;
}

/** When the run ended, if every step is finished. */
export function runEnd(steps: DraftStep[]): number | null {
  if (!steps.length || !steps.every(isFinished)) return null;
  const ends = steps.map((s) => (s.endedAt ? Date.parse(s.endedAt) : NaN)).filter(Number.isFinite);
  return ends.length ? Math.max(...ends) : null;
}

/** Time left for one step: its typical time for a pending one, what is left of it for a running one. */
function stepLeft(s: DraftStep, typical: Record<string, number>, now: number): number {
  if (isFinished(s)) return 0;
  const t = typical[s.key] ?? 15_000;
  if (s.state === "pending") return t;
  const ran = stepMs(s, now) ?? 0;
  // A step that runs past its usual time still needs a moment: never claim it is about to finish.
  return Math.max(t - ran, Math.min(8_000, t * 0.25));
}

/**
 * Estimated milliseconds left. Research and writing run one step after another; the platform
 * versions and the background art run side by side, so that stretch costs its slowest step; the
 * image cards come last.
 */
export function estimateLeft(steps: DraftStep[], typical: Record<string, number>, now: number): number {
  let left = 0;
  let parallel = 0;
  for (const s of steps) {
    const ms = stepLeft(s, typical, now);
    if (s.key.startsWith("variant_") || s.key === "images") parallel = Math.max(parallel, ms);
    else left += ms;
  }
  return left + parallel;
}

/** 0 to 1, for the bar. Never reaches 1 until the run is done. */
export function fraction(elapsed: number, left: number, done: boolean): number {
  if (done) return 1;
  const total = elapsed + left;
  if (total <= 0) return 0;
  return Math.min(0.97, Math.max(0.02, elapsed / total));
}

/** "0:07", "2:41", "1:02:05". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "about 2 min left", "under a minute left". */
export function leftWords(ms: number): string {
  if (ms < 45_000) return "Under a minute left";
  const min = Math.round(ms / 60_000);
  return `About ${min} min left`;
}

/** "41 s", "2 min 5 s". */
export function shortDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}

/** What each step does, shown under the running step a line at a time while it works. */
export const STEP_LINES: Record<string, string[]> = {
  search: ["Looking for coverage from the last three days", "Checking official sources first", "Collecting links worth citing"],
  facts: ["Reading each source", "Keeping only claims with a link behind them", "Writing the research brief"],
  angle: ["Looking for the take only you would have", "Tying it to what you build"],
  outline: ["Ordering the argument", "Picking where each fact goes", "Planning a strong opening"],
  draft: ["Writing in your voice from past posts", "Opening with the strongest fact", "Linking every claim to its source", "Keeping it tight"],
  critic: ["Checking every claim against the research", "Looking for filler and weak openings", "Scoring voice, hook and structure"],
  revise: ["Fixing what the critic flagged", "Tightening the wording", "Running the house rules"],
  variant_linkedin: ["Fitting the story to LinkedIn", "Moving the link to the first comment"],
  variant_x: ["Splitting it into a thread", "Keeping each post under the limit"],
  variant_threads: ["Writing a short Threads version"],
  variant_instagram: ["Planning the carousel slides", "Writing the caption"],
  images: ["Thinking up the art", "Making the wide and tall backgrounds"],
  cards: ["Setting the title on each image", "Rendering the carousel slides"],
};
