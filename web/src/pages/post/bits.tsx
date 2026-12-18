import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CircleExclamationPoint, TriangleExclamationPoint, Wand } from "lucide-react";
import type { Platform } from "../../api/types";
import { autoFixText, checkText, counterState, describeViolation, type RuleViolation } from "../../lib/text-rules";
import type { SaveState } from "../../lib/hooks";
import { fmtTime } from "../../lib/format";
import { cx } from "../../components/ui";

/** Live "123 / 280" counter coloured by how close it is to the limit. */
export function CharCounter({ platform, text, max, label }: { platform: Platform; text: string; max?: number; label?: string }) {
  const s = counterState(platform, text, max);
  return (
    <span
      data-testid="char-counter"
      data-level={s.level}
      className={cx("font-mono text-[12px] tabular-nums", s.level === "over" ? "font-semibold text-danger" : s.level === "near" ? "text-warn" : "text-muted")}
      title={platform === "x" ? "X counts each link as 23 characters" : undefined}
    >
      {label ? `${label} ` : ""}
      {s.count.toLocaleString()} / {s.max.toLocaleString()}
      {s.level === "over" && ` (${Math.abs(s.remaining)} over)`}
    </span>
  );
}

/** Em dash and banned phrase warnings for a text, with a one-click fix for dashes. */
export function RuleWarnings({ text, bannedPhrases, onFix, extra = [] }: { text: string; bannedPhrases: string[]; onFix?: (fixed: string) => void; extra?: RuleViolation[] }) {
  const v = [...checkText(text, { bannedPhrases }), ...extra];
  if (v.length === 0) return null;
  const hasDash = v.some((x) => x.rule === "no_em_dash");
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5" role="status">
      {v.map((x, i) => (
        <span key={`${x.rule}-${x.detail}-${i}`} className="inline-flex items-center gap-1 rounded-lg border border-warn/35 bg-warn/10 px-2 py-0.5 text-[11.5px] font-medium text-warn">
          <TriangleExclamationPoint className="size-3" />
          {describeViolation(x)}
        </span>
      ))}
      {hasDash && onFix && (
        <button type="button" onClick={() => onFix(autoFixText(text))} className="inline-flex items-center gap-1 rounded-full bg-ink px-2.5 py-0.5 text-[11.5px] font-medium text-bg transition hover:opacity-85 active:scale-95">
          <Wand className="size-3" /> Replace dashes with commas
        </button>
      )}
    </div>
  );
}

const SAVE_SPRING = { type: "spring", stiffness: 420, damping: 34, filter: { duration: 0.2 } } as const;

/** Animated autosave state: a pulsing marker while dirty, an ink bar while saving, a drawn tick when saved. */
export function SaveIndicator({ state }: { state: SaveState }) {
  const reduce = useReducedMotion();
  const enter = reduce ? { opacity: 0 } : { opacity: 0, y: 6, filter: "blur(2px)" };
  const shown = reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: "blur(0px)" };
  const leave = reduce ? { opacity: 0 } : { opacity: 0, y: -6, filter: "blur(2px)" };
  return (
    <span className="relative inline-flex h-6 min-w-[8.5rem] items-center justify-end text-[12px] font-medium" aria-live="polite">
      <AnimatePresence mode="popLayout" initial={false}>
        {state.status === "dirty" && (
          <motion.span key="dirty" initial={enter} animate={shown} exit={leave} transition={SAVE_SPRING} className="inline-flex items-center gap-1.5 text-ink-2">
            <span className="relative flex size-2">
              {!reduce && <motion.span className="absolute inset-0 rounded-full bg-hi" animate={{ scale: [1, 2.2], opacity: [0.9, 0] }} transition={{ duration: 1.1, repeat: Infinity }} />}
              <span className="relative size-2 rounded-full bg-hi ring-1 ring-hi-ink/30" />
            </span>
            Unsaved
          </motion.span>
        )}
        {state.status === "saving" && (
          <motion.span key="saving" initial={enter} animate={shown} exit={leave} transition={SAVE_SPRING} className="inline-flex items-center gap-2 text-muted">
            <span className="relative h-1 w-10 overflow-hidden rounded-full bg-line">
              <motion.span
                className="absolute inset-y-0 left-0 w-1/2 rounded-full bg-accent"
                animate={reduce ? { opacity: [0.4, 1, 0.4] } : { x: ["-100%", "200%"] }}
                transition={{ duration: 0.9, repeat: Infinity, ease: "easeInOut" }}
              />
            </span>
            Saving
          </motion.span>
        )}
        {state.status === "saved" && (
          <motion.span key="saved" initial={enter} animate={shown} exit={leave} transition={SAVE_SPRING} className="inline-flex items-center gap-1.5 text-accent">
            <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden>
              <motion.circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" initial={{ pathLength: reduce ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.35 }} />
              <motion.path d="M4.8 8.3 7 10.4l4.2-4.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: reduce ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.3, delay: reduce ? 0 : 0.25 }} />
            </svg>
            Saved {state.at ? fmtTime(state.at) : ""}
          </motion.span>
        )}
        {state.status === "error" && (
          <motion.span
            key="error"
            initial={enter}
            animate={reduce ? shown : { ...shown, x: [0, -5, 5, -3, 3, 0] }}
            exit={leave}
            transition={{ duration: 0.45 }}
            className="inline-flex items-center gap-1.5 text-danger"
          >
            <CircleExclamationPoint className="size-3.5" />
            Not saved: {state.error ?? "error"}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

/** Newspaper section head: caps label with a hairline rule running out to the right. */
export function Kicker({ children, right, className, id }: { children: ReactNode; right?: ReactNode; className?: string; id?: string }) {
  return (
    <div className={cx("flex items-center gap-3", className)}>
      <h2 id={id} className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
        {children}
      </h2>
      <span className="h-px flex-1 bg-line" aria-hidden />
      {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
    </div>
  );
}

const STATUS_WORD: Record<string, string> = {
  drafting: "Drafting",
  draft: "Draft",
  in_review: "Needs you",
  approved: "Approved",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  partially_published: "Partly published",
  failed: "Failed",
  skipped: "Skipped",
};

/** Post status as a marker-pen tag. Highlighter when the post needs the user. */
export function StatusTag({ status }: { status: string }) {
  const word = STATUS_WORD[status] ?? status.replace(/_/g, " ");
  const tone =
    status === "in_review" || status === "draft"
      ? "bg-hi text-hi-ink"
      : status === "failed"
        ? "bg-danger text-accent-ink"
        : status === "published" || status === "approved" || status === "scheduled"
          ? "bg-accent text-accent-ink"
          : "bg-panel-3 text-ink-2";
  return (
    <span className="relative inline-flex items-center" data-status={status}>
      <span aria-hidden className={cx("absolute inset-x-[-4px] inset-y-[1px] -skew-x-[8deg] rounded-[3px]", tone.split(" ")[0])} />
      <span className={cx("relative px-1 text-[11px] font-bold uppercase tracking-[0.14em]", tone.split(" ")[1])}>
        {status === "drafting" || status === "publishing" ? <span className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-current align-middle" /> : null}
        {word}
      </span>
    </span>
  );
}

/** Editorial text field: caps label, soft panel, a cobalt rule that draws across on focus. */
export const fieldCls =
  "w-full rounded-2xl border border-line bg-panel px-4 py-3 text-[15px] text-ink placeholder:text-faint transition-[border-color,box-shadow,background-color] duration-200 focus:border-accent focus:bg-panel focus:outline-none focus:ring-4 focus:ring-accent/12";

export function FieldShell({ label, htmlFor, hint, right, children, className }: { label: ReactNode; htmlFor?: string; hint?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx("group relative", className)}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted transition-colors group-focus-within:text-accent">
          {label}
          {hint && <span className="ml-2 font-normal normal-case tracking-normal text-faint">{hint}</span>}
        </label>
        {right}
      </div>
      {children}
    </div>
  );
}

/** Lets editors register a flush() so the page can save everything before approving. */
type Registry = { register: (fn: () => Promise<void>) => () => void };
export const FlushContext = createContext<Registry>({ register: () => () => undefined });

export function useRegisterFlush(fn: () => Promise<void>) {
  const reg = useContext(FlushContext);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => reg.register(() => ref.current()), [reg]);
}
