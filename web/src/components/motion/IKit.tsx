import { useRef, type CSSProperties, type ReactNode } from "react";
import { motion, useInView, useReducedMotion } from "motion/react";
import { cx } from "../ui";

/** Shared motion bits for the Queue, Published, Newsletter, Sources, Accounts, Settings, Activity and Usage pages. */

export const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;
export const SOFT = { type: "spring", stiffness: 260, damping: 26 } as const;
export const SNAP = { type: "spring", stiffness: 700, damping: 38 } as const;

/** Archivo width axis. 75 is condensed, 125 is expanded. */
export function wdth(w = 75): CSSProperties {
  return { fontVariationSettings: `"wdth" ${w}` };
}

export const CAPS = "text-[11px] font-semibold uppercase tracking-[0.14em] text-muted";
export const DISPLAY = "font-display font-extrabold leading-[0.9] tracking-[-0.03em]";

/** Newspaper section head: small caps label, a hard rule to the right, optional trailing bits. */
export function SectionHead({ children, right, className, id }: { children: ReactNode; right?: ReactNode; className?: string; id?: string }) {
  return (
    <div className={cx("flex items-center gap-3", className)}>
      <h2 id={id} className={cx(CAPS, "shrink-0")}>
        {children}
      </h2>
      <span aria-hidden className="h-px flex-1 bg-line-strong" />
      {right}
    </div>
  );
}

/** Rises into place (y 12 to 0, fade). Stagger by index, capped at 10 steps. */
export function Rise({ i = 0, children, className, as = "div", style }: { i?: number; children: ReactNode; className?: string; as?: "div" | "li" | "section"; style?: CSSProperties }) {
  const reduce = useReducedMotion();
  const C = as === "li" ? motion.li : as === "section" ? motion.section : motion.div;
  return (
    <C
      className={className}
      style={style}
      initial={{ opacity: 0, y: reduce ? 0 : 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...SOFT, delay: Math.min(i, 10) * 0.03 }}
    >
      {children}
    </C>
  );
}

/** A highlighter stroke drawn behind a word, like a marker pen. */
export function Hi({ children, className, delay = 0.15 }: { children: ReactNode; className?: string; delay?: number }) {
  const reduce = useReducedMotion();
  return (
    <span className={cx("relative inline-block whitespace-nowrap px-[0.12em]", className)}>
      <motion.span
        aria-hidden
        className="absolute inset-x-0 bottom-[0.06em] top-[0.18em] rounded-[3px] bg-hi"
        style={{ originX: 0, skewX: -8 }}
        initial={{ scaleX: reduce ? 1 : 0 }}
        animate={{ scaleX: 1 }}
        transition={{ ...SOFT, delay: reduce ? 0 : delay }}
      />
      <span className="relative text-hi-ink">{children}</span>
    </span>
  );
}

/** A switch whose thumb springs across. Same contract as ui Toggle (role switch, aria-checked). */
export function ISwitch({
  checked,
  onChange,
  disabled,
  ariaLabel,
  tone = "accent",
  size = "md",
  id,
}: {
  checked: boolean;
  onChange?: (v: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  tone?: "accent" | "danger";
  size?: "sm" | "md";
  id?: string;
}) {
  const reduce = useReducedMotion();
  const on = tone === "danger" ? "bg-danger border-danger" : "bg-accent border-accent";
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={cx(
        "relative inline-flex shrink-0 items-center rounded-full border-2 p-[2px] transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "h-6 w-10" : "h-8 w-[3.4rem]",
        checked ? cx(on, "justify-end") : "justify-start border-line-strong bg-panel-3",
      )}
    >
      <motion.span
        layout={!reduce}
        transition={SNAP}
        whileTap={disabled ? undefined : { scaleX: 1.25 }}
        className={cx("block rounded-full shadow-card", size === "sm" ? "size-4" : "size-6", checked ? "bg-accent-ink" : "bg-ink")}
      />
    </button>
  );
}

/** A bar that fills from zero when it scrolls into view. Turns amber past 80% and red at the cap. */
export function FillBar({ value, max, className, tone = "accent", thick = false, thresholds = true }: { value: number; max: number; className?: string; tone?: "accent" | "hi" | "ink"; thick?: boolean; thresholds?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "0px 0px -10% 0px" });
  const reduce = useReducedMotion();
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const color = thresholds && pct >= 100 ? "bg-danger" : thresholds && pct >= 80 ? "bg-warn" : tone === "hi" ? "bg-hi" : tone === "ink" ? "bg-ink" : "bg-accent";
  return (
    <div
      ref={ref}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.round(value * 100) / 100}
      className={cx("w-full overflow-hidden rounded-full bg-panel-3", thick ? "h-3" : "h-1.5", className)}
    >
      <motion.div
        className={cx("h-full rounded-full", color)}
        initial={{ width: reduce ? `${pct}%` : "0%" }}
        animate={{ width: seen || reduce ? `${pct}%` : "0%" }}
        transition={{ ...SOFT, delay: 0.1 }}
      />
    </div>
  );
}

/** Row of ink dots: filled red for each failure in a row, ink for a clean run, hollow when unknown. */
export function InkDots({ fails, known, total = 8, label }: { fails: number; known: boolean; total?: number; label: string }) {
  const reduce = useReducedMotion();
  const red = Math.min(fails, total);
  return (
    <span className="inline-flex items-center gap-[3px]" role="img" aria-label={label} title={label}>
      {Array.from({ length: total }, (_, i) => {
        const fromEnd = total - 1 - i;
        const failed = fromEnd < red;
        return (
          <motion.span
            key={i}
            className={cx("block size-[7px] rounded-full", !known ? "border border-line-strong" : failed ? "bg-danger" : "bg-ink/80")}
            initial={{ scale: reduce ? 1 : 0 }}
            animate={{ scale: 1 }}
            transition={{ ...SNAP, delay: reduce ? 0 : i * 0.025 }}
          />
        );
      })}
    </span>
  );
}

/** A rubber stamp that thumps onto the page (rotated caps in a box). */
export function Stamp({ children, tone = "accent", className }: { children: ReactNode; tone?: "accent" | "danger" | "ok" | "muted"; className?: string }) {
  const reduce = useReducedMotion();
  const t = { accent: "text-accent border-accent", danger: "text-danger border-danger", ok: "text-ok border-ok", muted: "text-muted border-line-strong" }[tone];
  return (
    <motion.span
      className={cx("inline-block rounded-[6px] border-[3px] px-2 py-0.5 font-display text-[13px] font-black uppercase tracking-[0.08em]", t, className)}
      style={wdth(90)}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.8, rotate: -14 }}
      animate={{ opacity: 1, scale: 1, rotate: -6 }}
      transition={{ type: "spring", stiffness: 520, damping: 22 }}
    >
      {children}
    </motion.span>
  );
}
