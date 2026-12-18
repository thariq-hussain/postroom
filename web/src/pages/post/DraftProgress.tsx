import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, Minus, X } from "lucide-react";
import { api } from "../../api/client";
import type { DraftStep, Platform } from "../../api/types";
import { cx, compressed } from "../../components/ui";
import { buzz } from "../../lib/haptics";
import { BrandIcon } from "../../components/platform";
import {
  PHASES,
  STEP_LINES,
  clock,
  estimateLeft,
  fraction,
  isFinished,
  leftWords,
  phaseOf,
  runEnd,
  runStart,
  shortDuration,
  stepMs,
} from "./draftProgressMath";

const GLYPH: Record<string, string> = { variant_linkedin: "in", variant_x: "X", variant_threads: "@", variant_instagram: "IG" };

/** A clock that ticks every quarter second while `on`, lined up with the server's clock. */
function useNow(on: boolean, offset: number): number {
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    setNow(Date.now() + offset);
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now() + offset), 250);
    return () => window.clearInterval(t);
  }, [on, offset]);
  return now;
}

/** Cycles through a step's lines every few seconds. */
function useRotating(lines: string[], on: boolean): string {
  const [i, setI] = useState(0);
  useEffect(() => {
    setI(0);
    if (!on || lines.length < 2) return;
    const t = window.setInterval(() => setI((n) => (n + 1) % lines.length), 3200);
    return () => window.clearInterval(t);
  }, [lines, on]);
  return lines[i % Math.max(1, lines.length)] ?? "";
}

function StateDot({ step }: { step: DraftStep }) {
  const reduce = useReducedMotion();
  if (step.state === "done")
    return (
      <motion.span
        initial={reduce ? false : { scale: 0.4, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 520, damping: 22 }}
        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-ink text-bg"
      >
        <Check className="size-3" strokeWidth={3} />
      </motion.span>
    );
  if (step.state === "failed")
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-danger text-white">
        <X className="size-3" strokeWidth={3} />
      </span>
    );
  if (step.state === "skipped")
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-line-strong text-faint">
        <Minus className="size-3" />
      </span>
    );
  if (step.state === "active")
    return (
      <span className="relative flex size-5 shrink-0 items-center justify-center">
        {!reduce && <span className="absolute inset-0 animate-ping rounded-full bg-accent/40" />}
        <span className="relative size-2.5 rounded-full bg-accent" />
      </span>
    );
  return <span className="flex size-5 shrink-0 items-center justify-center"><span className="size-2 rounded-full border border-line-strong" /></span>;
}

function StepRow({ step, now }: { step: DraftStep; now: number }) {
  const ms = stepMs(step, now);
  return (
    <li className="flex items-start gap-3 py-1.5">
      <StateDot step={step} />
      <div className="min-w-0 flex-1">
        <div className={cx("text-[13.5px] leading-tight", step.state === "pending" ? "text-muted" : "font-semibold text-ink", step.state === "skipped" && "font-normal text-muted")}>
          {step.label}
        </div>
        {step.detail && (
          <div className={cx("mt-0.5 text-[12px] leading-snug", step.state === "failed" ? "text-danger" : "text-muted")}>{step.detail}</div>
        )}
      </div>
      {ms !== null && step.state !== "skipped" && (
        <span className={cx("shrink-0 font-mono text-[11.5px] tabular-nums", step.state === "active" ? "text-accent" : "text-faint")}>
          {step.state === "active" ? clock(ms) : shortDuration(ms)}
        </span>
      )}
    </li>
  );
}

/** One tile per platform. They run side by side, and a finished one can be tapped to open its preview. */
function PlatformTile({ step, now, onOpen }: { step: DraftStep; now: number; onOpen?: () => void }) {
  const reduce = useReducedMotion();
  const ms = stepMs(step, now);
  const done = step.state === "done";
  return (
    <motion.button
      type="button"
      layout={!reduce}
      disabled={!done || !onOpen}
      onClick={onOpen}
      whileTap={done ? { scale: 0.97 } : undefined}
      className={cx(
        "relative flex min-h-[74px] flex-col justify-between overflow-hidden rounded-[16px] border px-3 py-2.5 text-left transition-colors",
        done ? "border-ink bg-ink text-bg" : step.state === "failed" ? "border-danger text-danger" : "border-line-strong text-ink",
      )}
    >
      {step.state === "active" && !reduce && (
        <motion.span
          aria-hidden
          className="absolute inset-y-0 -left-1/2 w-1/2 bg-linear-to-r from-transparent via-accent/15 to-transparent"
          animate={{ x: ["0%", "300%"] }}
          transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
        />
      )}
      <div className="flex items-center justify-between gap-2">
        {step.key.startsWith("variant_") ? (
          <span className="inline-flex size-4 items-center justify-center" aria-label={step.key.slice(8)}>
            <BrandIcon id={step.key.slice(8)} className="size-full" />
          </span>
        ) : (
          <span className="font-mono text-[12px] font-bold">{GLYPH[step.key] ?? "?"}</span>
        )}
        <span className={cx("font-mono text-[11px] tabular-nums", done ? "text-bg/70" : "text-muted")}>
          {ms === null ? "Waiting" : step.state === "active" ? clock(ms) : shortDuration(ms)}
        </span>
      </div>
      <div>
        <div className="text-[13px] font-semibold leading-tight">{step.label}</div>
        <div className={cx("mt-0.5 line-clamp-1 text-[11.5px]", done ? "text-bg/70" : "text-muted")}>
          {done ? `${step.detail ?? "Ready"}. Tap to see it` : step.state === "active" ? "Writing now" : step.state === "failed" ? (step.detail ?? "Failed") : "Starts after the article"}
        </div>
      </div>
    </motion.button>
  );
}

export function DraftProgress({
  postId,
  drafting,
  onStepDone,
  onOpenPlatform,
}: {
  postId: number;
  drafting: boolean;
  /** Called once for every step that finishes while the page is open, so the post can be reloaded. */
  onStepDone?: (key: string) => void;
  onOpenPlatform?: (p: Exclude<Platform, "blog">) => void;
}) {
  const reduce = useReducedMotion();
  const q = useQuery({
    queryKey: ["post-progress", postId],
    queryFn: () => api.postProgress(postId),
    refetchInterval: drafting ? 1500 : false,
    refetchIntervalInBackground: false,
  });
  const offset = useMemo(() => (q.data ? Date.parse(q.data.now) - q.dataUpdatedAt : 0), [q.data, q.dataUpdatedAt]);
  const steps = useMemo(() => q.data?.steps ?? [], [q.data]);
  const now = useNow(drafting, offset);

  // Tell the page about each step that finishes, so new previews show up straight away.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const finished = steps.filter((s) => s.state === "done").map((s) => s.key);
    if (seen.current === null) {
      seen.current = new Set(finished);
      return;
    }
    const fresh = finished.filter((k) => !seen.current!.has(k));
    for (const k of fresh) seen.current.add(k);
    if (fresh.length) {
      buzz(6);
      for (const k of fresh) onStepDone?.(k);
    }
  }, [steps, onStepDone]);

  const active = steps.filter((s) => s.state === "active");
  const lead = active.find((s) => !s.key.startsWith("variant_")) ?? active[0];
  const leadLines = useMemo(() => (lead ? (STEP_LINES[lead.key] ?? []) : []), [lead?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const line = useRotating(leadLines, drafting && !reduce);

  if (!q.data || steps.length === 0) {
    if (!drafting) return null;
    return (
      <div className="rounded-[24px] border border-line-strong px-5 py-4 text-[13.5px] text-muted">
        <span className="font-semibold text-ink">Starting.</span> The first step begins in a moment.
      </div>
    );
  }

  const start = runStart(steps);
  const end = runEnd(steps);
  const failed = steps.find((s) => s.state === "failed");

  // After the run: a one-line receipt.
  if (!drafting) {
    if (!start) return null;
    const total = (end ?? Date.parse(q.data.now)) - start;
    return (
      <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-muted">
        {failed ? `Stopped at "${failed.label}" after ${shortDuration(total)}` : `Drafted in ${shortDuration(total)}`}
      </p>
    );
  }

  // Between automatic retries nothing runs: a step failed with "Trying again" and none is active. The clock
  // stops at that failure, so a run that is only waiting doesn't look busy.
  const waiting = active.length === 0 && failed && /^trying again/i.test(failed.detail ?? "") ? failed : undefined;
  const stoppedAt = waiting?.endedAt ? Date.parse(waiting.endedAt) : null;
  const elapsed = start ? Math.max(0, (stoppedAt ?? now) - start) : 0;
  const left = estimateLeft(steps, q.data.typicalMs, now);
  const frac = fraction(elapsed, left, Boolean(end));
  const doneCount = steps.filter(isFinished).length;
  const sideBySide = active.length > 1 && active.every((s) => s.key.startsWith("variant_") || s.key === "images");
  const headline = waiting
    ? "Waiting to try again"
    : sideBySide
      ? "Writing each platform and the art at once"
      : (lead?.label ?? (doneCount === 0 ? "Getting ready" : "Moving to the next step"));
  const subline = waiting ? `"${waiting.label}" stopped. Postroom tries again by itself in a few minutes.` : line;

  return (
    <section aria-label="Drafting progress" className="overflow-hidden rounded-[28px] border-2 border-ink bg-panel">
      <div className="px-5 pb-4 pt-4 sm:px-6">
        <div className="flex items-baseline justify-between gap-3">
          <span className={cx("text-[11px] font-semibold uppercase tracking-[0.14em]", waiting ? "text-muted" : "text-accent")}>{waiting ? "Paused" : "On the press"}</span>
          <span className="text-[12px] text-muted">{waiting ? "" : leftWords(left)}</span>
        </div>
        <div className="mt-2 flex items-end justify-between gap-4">
          <div className="min-w-0" aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
              <motion.h3
                key={headline}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8 }}
                transition={{ duration: 0.22 }}
                className="font-display text-[26px] font-black leading-[0.95] tracking-[-0.02em] text-ink sm:text-[30px]"
                style={compressed}
              >
                {headline}
              </motion.h3>
            </AnimatePresence>
            <div className="mt-1.5 h-5 overflow-hidden">
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={subline}
                  initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
                  transition={{ duration: 0.25 }}
                  className="truncate text-[13px] text-muted"
                >
                  {subline}
                </motion.p>
              </AnimatePresence>
            </div>
          </div>
          <span className="shrink-0 font-display text-[40px] font-black leading-none tabular-nums tracking-[-0.03em] text-ink" style={compressed}>
            {clock(elapsed)}
          </span>
        </div>

        <div
          className="relative mt-4 h-2 overflow-hidden rounded-full bg-bg-2"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={steps.length}
          aria-valuenow={doneCount}
          aria-valuetext={`${doneCount} of ${steps.length} steps done`}
        >
          <motion.div className="absolute inset-y-0 left-0 rounded-full bg-accent" animate={{ width: `${frac * 100}%` }} transition={{ type: "spring", stiffness: 60, damping: 20 }} />
          {!reduce && !waiting && (
            <motion.div
              aria-hidden
              className="absolute inset-y-0 w-16 bg-linear-to-r from-transparent via-white/50 to-transparent"
              animate={{ left: ["-10%", "110%"] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
            />
          )}
        </div>
        <div className="mt-1.5 text-[11.5px] text-muted">
          {doneCount} of {steps.length} steps done
        </div>
      </div>

      <div className="grid grid-cols-1 gap-x-6 border-t border-line px-5 py-4 sm:grid-cols-2 sm:px-6">
        {PHASES.map((ph) => {
          const mine = steps.filter((s) => phaseOf(s.key) === ph.id);
          if (!mine.length) return null;
          const phaseDone = mine.every(isFinished);
          return (
            <div key={ph.id} className={cx("py-2", ph.id === "platforms" && "sm:col-span-2")}>
              <div className="mb-1 flex items-center gap-2">
                <span className={cx("text-[11px] font-semibold uppercase tracking-[0.14em]", phaseDone ? "text-ink" : "text-muted")}>{ph.label}</span>
                {ph.id === "platforms" && <span className="text-[11px] text-faint">side by side, each lands on its own</span>}
              </div>
              {ph.id === "platforms" ? (
                <div className="grid grid-cols-2 gap-2 fold:grid-cols-4 lg:grid-cols-4">
                  {mine.map((s) => (
                    <PlatformTile
                      key={s.key}
                      step={s}
                      now={now}
                      onOpen={onOpenPlatform ? () => onOpenPlatform(s.key.replace("variant_", "") as Exclude<Platform, "blog">) : undefined}
                    />
                  ))}
                </div>
              ) : (
                <ul>
                  {mine.map((s) => (
                    <StepRow key={s.key} step={s} now={now} />
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
