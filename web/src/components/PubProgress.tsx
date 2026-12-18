import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown } from "lucide-react";
import type { PubStep, PubStepKind, PubSummary } from "../api/types";
import { cx } from "./ui";
import { fmtElapsed, fmtTimeSec } from "../lib/format";

const KIND_DOT: Record<PubStepKind, string> = {
  scheduled: "border border-accent bg-panel",
  wait: "bg-warn",
  step: "bg-line-strong",
  done: "bg-ok",
  failed: "bg-danger",
  unknown: "bg-warn",
  info: "bg-faint",
};

/** A worker that has not picked a due row up after this long is late, not just about to start. */
const LATE_MS = 90_000;

/** What the row is doing right now, in one line, or null when there is nothing live to say. */
export function nowLine(p: PubSummary, now: number): { text: string; tone: "live" | "wait" | "late" } | null {
  const steps = p.progress ?? [];
  const last = steps.at(-1);
  if (p.status === "publishing") {
    if (!last || last.kind === "scheduled") return { text: "Starting", tone: "live" };
    const from = new Date(last.since ?? last.at).getTime();
    return { text: `${last.label}${now - from > 5_000 ? ` (${fmtElapsed(now - from)})` : ""}`, tone: last.kind === "wait" ? "wait" : "live" };
  }
  if (p.status === "pending") {
    if (last?.kind === "wait") {
      const from = new Date(last.since ?? last.at).getTime();
      return { text: `${last.label} (${fmtElapsed(now - from)} so far)`, tone: "wait" };
    }
    const due = p.runAt ? new Date(p.runAt).getTime() : null;
    if (due !== null && now - due > LATE_MS) return { text: `Due ${fmtElapsed(now - due)} ago, waiting for Postroom to start it`, tone: "late" };
    if (due !== null && now >= due) return { text: "Due now, starting any moment", tone: "live" };
  }
  return null;
}

function Detail({ d }: { d: string }) {
  if (/^https?:\/\/\S+$/.test(d)) {
    let host = d;
    try {
      host = new URL(d).hostname.replace(/^www\./, "");
    } catch {
      /* keep the raw text */
    }
    return (
      <a href={d} target="_blank" rel="noreferrer noopener" className="font-medium text-accent hover:underline">
        Open on {host}
      </a>
    );
  }
  return <span className="break-words">{d}</span>;
}

function StepLine({ s, showAttempt }: { s: PubStep; showAttempt: boolean }) {
  return (
    <li className="relative flex gap-2.5 pb-2 last:pb-0">
      <span className="mt-[5px] flex w-2 shrink-0 justify-center" aria-hidden>
        <span className={cx("size-2 rounded-full", KIND_DOT[s.kind])} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className={cx("text-[12.5px] leading-snug", s.kind === "failed" ? "text-danger" : s.kind === "unknown" ? "text-warn" : "text-ink-2")}>{s.label}</span>
          {showAttempt && s.attempt && s.attempt > 1 && <span className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-faint">try {s.attempt}</span>}
        </div>
        <div className="text-[11px] tabular-nums text-faint">
          {s.since && s.since !== s.at ? `${fmtTimeSec(s.since)} to ${fmtTimeSec(s.at)}` : fmtTimeSec(s.at)}
        </div>
        {s.detail && <div className={cx("mt-0.5 text-[12px] leading-snug", s.kind === "failed" ? "text-danger" : "text-muted")}><Detail d={s.detail} /></div>}
      </div>
    </li>
  );
}

/**
 * Where a publication is in the process: one live line while it runs or waits, and every step it took
 * on a tap. Rows from before steps were recorded show only the live line.
 */
export function PubProgress({ p, now, defaultOpen, className }: { p: PubSummary; now: number; defaultOpen?: boolean; className?: string }) {
  const reduce = useReducedMotion();
  const steps = p.progress ?? [];
  const [open, setOpen] = useState(defaultOpen ?? false);
  const live = nowLine(p, now);
  const attempts = new Set(steps.map((s) => s.attempt ?? 1)).size > 1;
  if (!live && steps.length === 0) return null;
  return (
    <div className={cx("mt-1.5", className)}>
      {live && (
        <p className={cx("flex items-center gap-1.5 text-[12.5px] leading-snug", live.tone === "late" ? "text-danger" : live.tone === "wait" ? "text-warn" : "text-ink-2")} aria-live="polite">
          <span className="relative inline-flex size-1.5 shrink-0" aria-hidden>
            {!reduce && live.tone !== "late" && (
              <motion.span className={cx("absolute inset-0 rounded-full", live.tone === "wait" ? "bg-warn" : "bg-accent")} animate={{ scale: [1, 2.4], opacity: [0.6, 0] }} transition={{ duration: 1.4, repeat: Infinity }} />
            )}
            <span className={cx("relative size-1.5 rounded-full", live.tone === "late" ? "bg-danger" : live.tone === "wait" ? "bg-warn" : "bg-accent")} />
          </span>
          <span>
            <span className="font-semibold">Now:</span> {live.text}
          </span>
        </p>
      )}
      {steps.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="mt-1 inline-flex items-center gap-1 rounded-full text-[12px] font-semibold text-accent hover:underline"
          >
            {open ? "Hide steps" : `Show ${steps.length} ${steps.length === 1 ? "step" : "steps"}`}
            <ChevronDown className={cx("size-3.5 transition-transform", open && "rotate-180")} />
          </button>
          <AnimatePresence initial={false}>
            {open && (
              <motion.ol
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: reduce ? 0 : 0.2 }}
                className="mt-2 overflow-hidden rounded-xl border border-line bg-panel-2 px-3 py-2.5"
              >
                {steps.map((s, i) => (
                  <StepLine key={`${s.at}-${i}`} s={s} showAttempt={attempts} />
                ))}
              </motion.ol>
            )}
          </AnimatePresence>
        </>
      )}
    </div>
  );
}
