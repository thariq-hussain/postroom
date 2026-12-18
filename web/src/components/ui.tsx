import {
  useId,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { motion, useReducedMotion, type HTMLMotionProps } from "motion/react";
import { BottomSheet } from "./motion/BottomSheet";

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(" ");
}

// ---------- Identity helpers ----------

/** Condensed Archivo for display headlines (width axis 75). */
export const condensed: CSSProperties = { fontVariationSettings: '"wdth" 75' };
/** Extra condensed for giant numerals. */
export const compressed: CSSProperties = { fontVariationSettings: '"wdth" 62' };

/** UI spring from the design brief. */
export const spring = { type: "spring", stiffness: 420, damping: 34 } as const;
/** Softer spring for cards. */
export const softSpring = { type: "spring", stiffness: 260, damping: 26 } as const;

/** Stagger container and item variants. Use with initial="hidden" animate="show". */
export const stagger = {
  hidden: {},
  show: { transition: { staggerChildren: 0.03, delayChildren: 0.04 } },
};
export const rise = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: softSpring },
};
/** For long lists: pass custom={index}; the delay stops growing after 10 items. */
export const riseAt = {
  hidden: { opacity: 0, y: 12 },
  show: (i: number = 0) => ({ opacity: 1, y: 0, transition: { ...softSpring, delay: Math.min(i, 10) * 0.03 } }),
};

/** Small uppercase section label, like a newspaper section head. */
export function Kicker({ children, className, rule }: { children: ReactNode; className?: string; rule?: boolean }) {
  return (
    <div className={cx("flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted", className)}>
      <span className="shrink-0">{children}</span>
      {rule && <span aria-hidden className="h-px flex-1 bg-line" />}
    </div>
  );
}

/** A caps section head with a rule and optional right side. */
export function SectionHead({ children, right, className }: { children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cx("mb-3 flex items-center gap-3", className)}>
      <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink">{children}</span>
      <span aria-hidden className="h-px flex-1 bg-line-strong" />
      {right && <span className="shrink-0 text-[12px] text-muted">{right}</span>}
    </div>
  );
}

/** Highlighter tag: a skewed marker block behind short caps text. */
export function HiTag({ children, className, tone = "hi" }: { children: ReactNode; className?: string; tone?: "hi" | "danger" | "ink" }) {
  return (
    <span className={cx("relative inline-flex items-center px-1.5 py-0.5 text-[10.5px] font-bold uppercase leading-none tracking-[0.12em]", className)}>
      <span
        aria-hidden
        className={cx(
          "absolute inset-0 -skew-x-12 rounded-[3px]",
          tone === "hi" && "bg-hi",
          tone === "danger" && "bg-danger",
          tone === "ink" && "bg-ink",
        )}
      />
      <span className={cx("relative", tone === "hi" && "text-hi-ink", tone === "danger" && "text-accent-ink", tone === "ink" && "text-bg")}>{children}</span>
    </span>
  );
}

/** Highlighter stroke under or behind a word. */
export function Hi({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cx("relative inline-block", className)}>
      <span aria-hidden className="absolute inset-x-[-0.12em] bottom-[0.08em] top-[0.42em] -skew-x-6 rounded-[2px] bg-hi" />
      <span className="relative text-hi-ink">{children}</span>
    </span>
  );
}

// ---------- Button ----------

type Variant = "primary" | "secondary" | "ghost" | "danger" | "subtle" | "hi" | "ink" | "onAccent";
type Size = "sm" | "md" | "lg";

const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-accent-ink font-semibold hover:bg-accent-deep",
  secondary: "bg-panel text-ink border border-line-strong hover:border-ink font-medium",
  ghost: "text-ink-2 hover:text-ink hover:bg-ink/5 font-medium",
  danger: "bg-danger text-accent-ink font-semibold hover:brightness-110",
  subtle: "bg-bg-2 text-ink border border-line hover:border-line-strong font-medium",
  hi: "bg-hi text-hi-ink font-semibold hover:brightness-95",
  ink: "bg-ink text-bg font-semibold hover:bg-ink-2",
  onAccent: "bg-accent-ink/12 text-accent-ink border border-accent-ink/30 hover:bg-accent-ink/20 font-medium",
};
const SIZE: Record<Size, string> = {
  sm: "h-8 px-3.5 text-[13px] gap-1.5",
  md: "h-10 px-4.5 text-sm gap-2",
  lg: "h-13 px-6 text-[15px] gap-2",
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; icon?: ReactNode };

export function Button({ variant = "secondary", size = "md", loading, icon, className, children, disabled, ...rest }: ButtonProps) {
  const reduce = useReducedMotion();
  const off = disabled || loading;
  return (
    <motion.button
      type="button"
      {...(rest as HTMLMotionProps<"button">)}
      disabled={off}
      whileTap={off || reduce ? undefined : { scale: 0.96 }}
      transition={spring}
      className={cx(
        "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full tracking-[-0.005em] transition-colors disabled:cursor-not-allowed disabled:opacity-45",
        VARIANT[variant],
        SIZE[size],
        className,
      )}
    >
      {loading ? <Spinner className="size-4 text-current" /> : icon}
      {children}
    </motion.button>
  );
}

// ---------- Card / Section ----------

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cx("rounded-[22px] border border-line bg-panel", className)}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, actions, icon }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-4 pb-3 pt-4 sm:px-5">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {icon && <span className="text-accent [&>svg]:size-3.5">{icon}</span>}
          <h2 className="font-display text-[21px] font-extrabold uppercase leading-none tracking-[-0.02em] text-ink" style={condensed}>
            {title}
          </h2>
        </div>
        {subtitle && <p className="mt-1.5 text-[13px] leading-snug text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, kicker }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; kicker?: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <header className="mb-7 md:mb-9">
      {kicker && <Kicker className="mb-3" rule>{kicker}</Kicker>}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <motion.h1
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={softSpring}
            className="font-display text-[44px] font-black leading-[0.88] tracking-[-0.035em] text-ink sm:text-6xl lg:text-7xl"
            style={condensed}
          >
            {title}
          </motion.h1>
          {subtitle && <p className="mt-3 max-w-xl text-[14.5px] leading-relaxed text-ink-2">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div aria-hidden className="mt-5 h-[3px] bg-ink" />
      <div aria-hidden className="mt-[3px] h-px bg-ink" />
    </header>
  );
}

// ---------- Badges ----------

type Tone = "neutral" | "accent" | "warn" | "danger" | "info" | "muted" | "hi" | "ok";
const TONE: Record<Tone, string> = {
  neutral: "bg-bg-2 text-ink-2 border-line",
  accent: "bg-accent/10 text-accent border-accent/25",
  warn: "bg-warn/10 text-warn border-warn/30",
  danger: "bg-danger/10 text-danger border-danger/30",
  info: "bg-accent/8 text-accent border-accent/20",
  muted: "bg-transparent text-muted border-line",
  hi: "bg-hi text-hi-ink border-transparent",
  ok: "bg-ok/10 text-ok border-ok/25",
};

export function Badge({ tone = "neutral", children, className, icon }: { tone?: Tone; children: ReactNode; className?: string; icon?: ReactNode }) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border px-2 py-[3px] text-[11.5px] font-medium leading-4 [&>svg]:size-3",
        TONE[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

export function ScoreBadge({ score }: { score: number | null | undefined }) {
  if (score === null || score === undefined) return <Badge tone="muted">unscored</Badge>;
  const cls = score >= 85 ? "bg-hi text-hi-ink" : score >= 70 ? "bg-accent text-accent-ink" : score >= 50 ? "bg-ink text-bg" : "border border-line-strong text-muted";
  return (
    <span
      title={`Relevance score ${score} of 100`}
      className={cx("inline-flex h-8 min-w-10 items-center justify-center rounded-[8px] px-1.5 font-display text-[19px] font-black tabular-nums leading-none tracking-[-0.03em]", cls)}
      style={condensed}
    >
      {score}
    </span>
  );
}

const STATUS_TONE: Record<string, Tone> = {
  pending: "info",
  publishing: "warn",
  published: "ok",
  failed: "danger",
  unknown: "warn",
  deleted: "muted",
  edited: "info",
  dry_run: "muted",
  drafting: "muted",
  draft: "neutral",
  in_review: "hi",
  approved: "accent",
  scheduled: "info",
  partially_published: "warn",
  skipped: "muted",
  new: "neutral",
  shortlisted: "info",
  picked: "accent",
  drafted: "neutral",
  archived: "muted",
  sent: "ok",
  ok: "ok",
  expiring: "warn",
  expired: "danger",
  error: "danger",
  unset: "muted",
  info: "neutral",
  warn: "warn",
};

const DOT: Partial<Record<Tone, string>> = {
  accent: "bg-accent",
  info: "bg-accent",
  warn: "bg-warn",
  danger: "bg-danger",
  ok: "bg-ok",
  hi: "bg-hi-ink",
  neutral: "bg-ink-2",
  muted: "bg-faint",
};

const STATUS_LABEL: Record<string, string> = {
  dry_run: "dry run",
  in_review: "needs you",
  partially_published: "partly published",
  unset: "not connected",
};

export function StatusChip({ status, className }: { status: string; className?: string }) {
  const tone = STATUS_TONE[status] ?? "neutral";
  const live = status === "drafting" || status === "publishing";
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-[8px] border px-2 py-[3px] text-[10.5px] font-semibold uppercase leading-4 tracking-[0.1em]",
        TONE[tone],
        className,
      )}
    >
      <span className="relative inline-flex size-1.5">
        {live && <motion.span className={cx("absolute inset-0 rounded-full", DOT[tone])} animate={{ scale: [1, 2.4], opacity: [0.6, 0] }} transition={{ duration: 1.4, repeat: Infinity }} />}
        <span className={cx("relative size-1.5 rounded-full", DOT[tone])} />
      </span>
      {STATUS_LABEL[status] ?? status.replace(/_/g, " ")}
    </span>
  );
}

// ---------- Form controls ----------

export function Label({ children, hint, htmlFor, right }: { children: ReactNode; hint?: ReactNode; htmlFor?: string; right?: ReactNode }) {
  return (
    <div className="mb-1.5 flex items-end justify-between gap-2">
      <label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-2">
        {children}
        {hint && <span className="ml-2 font-normal normal-case tracking-normal text-muted">{hint}</span>}
      </label>
      {right}
    </div>
  );
}

const fieldBase =
  "w-full border border-line-strong bg-panel text-[14.5px] text-ink placeholder:text-faint transition-[border-color,box-shadow] hover:border-ink/40 focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60";

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={cx(fieldBase, "h-11 rounded-full px-4", className)} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cx(fieldBase, "rounded-[18px] px-4 py-3 leading-relaxed", className)} />;
}

/** Chevron drawn with two gradients in currentColor so it follows the theme without raw colours. */
const chevron: CSSProperties = {
  backgroundImage: "linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%)",
  backgroundPosition: "calc(100% - 20px) 50%, calc(100% - 15px) 50%",
  backgroundSize: "5px 5px, 5px 5px",
  backgroundRepeat: "no-repeat",
};

export function Select({ className, children, style, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} style={{ ...chevron, ...style }} className={cx(fieldBase, "h-11 appearance-none rounded-full pl-4 pr-10", className)}>
      {children}
    </select>
  );
}

export function Field({ label, hint, children, right }: { label: ReactNode; hint?: ReactNode; children: (id: string) => ReactNode; right?: ReactNode }) {
  const id = useId();
  return (
    <div>
      <Label htmlFor={id} hint={hint} right={right}>
        {label}
      </Label>
      {children(id)}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
  description,
  size = "md",
  ariaLabel,
}: {
  ariaLabel?: string;
  checked: boolean;
  onChange?: (v: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  description?: ReactNode;
  size?: "sm" | "md";
}) {
  const reduce = useReducedMotion();
  const sm = size === "sm";
  const sw = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={cx(
        "relative inline-flex shrink-0 items-center rounded-full border p-[3px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        sm ? "h-6 w-10" : "h-7 w-12",
        checked ? "justify-end border-accent bg-accent" : "justify-start border-line-strong bg-bg-2",
      )}
    >
      <motion.span
        layout={!reduce}
        transition={{ type: "spring", stiffness: 700, damping: 30 }}
        whileTap={reduce ? undefined : { scaleX: 1.25 }}
        className={cx("block rounded-full", sm ? "size-4" : "size-5", checked ? "bg-accent-ink" : "bg-ink")}
      />
    </button>
  );
  if (!label) return sw;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[14.5px] font-medium text-ink">{label}</div>
        {description && <div className="mt-0.5 text-[13px] leading-snug text-muted">{description}</div>}
      </div>
      {sw}
    </div>
  );
}

// ---------- Feedback ----------

/** Small inline busy mark: an ink roller turning. */
export function Spinner({ className }: { className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.svg
      viewBox="0 0 20 20"
      role="img"
      aria-label="Loading"
      className={cx("size-5 shrink-0 text-muted", className)}
      animate={reduce ? { opacity: [0.4, 1, 0.4] } : { rotate: 360 }}
      transition={reduce ? { duration: 1.4, repeat: Infinity } : { duration: 0.9, ease: "linear", repeat: Infinity }}
    >
      <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
      <path d="M10 2.5a7.5 7.5 0 0 1 7.5 7.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="10" cy="10" r="2" fill="currentColor" />
    </motion.svg>
  );
}

/** Page level loader: lines of type being printed by a cobalt roller. */
export function Loading({ label = "Loading" }: { label?: string }) {
  const reduce = useReducedMotion();
  const lines = [100, 86, 94, 62];
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4 px-1 py-12">
      <div className="relative w-full max-w-[280px]">
        <div className="space-y-2.5">
          {lines.map((w, i) => (
            <div key={i} className="h-2.5 overflow-hidden rounded-[3px] bg-line/70" style={{ width: `${w}%` }}>
              <motion.div
                className="h-full origin-left bg-ink"
                initial={{ scaleX: 0 }}
                animate={reduce ? { scaleX: 1, opacity: [0.3, 1, 0.3] } : { scaleX: [0, 1, 1, 0], originX: [0, 0, 1, 1] }}
                transition={{ duration: 1.8, repeat: Infinity, delay: i * 0.16, ease: [0.65, 0, 0.35, 1], times: reduce ? undefined : [0, 0.45, 0.7, 1] }}
              />
            </div>
          ))}
        </div>
        {!reduce && (
          <motion.div
            aria-hidden
            className="absolute -top-2 bottom-[-8px] w-2.5 rounded-full bg-accent"
            animate={{ left: ["0%", "100%", "0%"] }}
            transition={{ duration: 1.8, repeat: Infinity, ease: [0.65, 0, 0.35, 1] }}
          />
        )}
      </div>
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">{label}</span>
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="px-5 py-12 sm:px-8">
      <div className="mx-auto max-w-md text-center">
        <div aria-hidden className="mx-auto mb-5 flex w-28 flex-col gap-1.5">
          <span className="h-[3px] bg-ink" />
          <span className="h-px bg-ink" />
          <span className="mx-auto flex items-center gap-2 py-1 text-muted [&>svg]:size-4">{icon ?? <span className="text-[11px] font-semibold tracking-[0.3em]">***</span>}</span>
          <span className="h-px bg-ink" />
        </div>
        <div className="font-display text-[28px] font-black uppercase leading-[0.92] tracking-[-0.03em] text-ink" style={condensed}>
          {title}
        </div>
        {children && <p className="mx-auto mt-2.5 max-w-sm text-[13.5px] leading-relaxed text-muted">{children}</p>}
        {action && <div className="mt-5 flex justify-center">{action}</div>}
      </div>
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : "Something went wrong.";
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-l-[3px] border-danger bg-danger/8 py-3 pl-4 pr-3 text-[14px] text-ink">
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-danger">Stop the press</div>
        <div className="mt-0.5">{msg}</div>
      </div>
      {onRetry && (
        <Button size="sm" variant="danger" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Callout({
  tone = "info",
  icon,
  title,
  children,
  className,
}: {
  tone?: "info" | "warn" | "danger" | "accent";
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const t = {
    info: { bar: "border-accent", bg: "bg-accent/6", fg: "text-accent" },
    warn: { bar: "border-warn", bg: "bg-warn/8", fg: "text-warn" },
    danger: { bar: "border-danger", bg: "bg-danger/8", fg: "text-danger" },
    accent: { bar: "border-accent", bg: "bg-accent/8", fg: "text-accent" },
  }[tone];
  return (
    <div className={cx("flex gap-3 rounded-r-[14px] border-l-[3px] py-3 pl-4 pr-4 text-[13.5px]", t.bar, t.bg, className)}>
      {icon && <span className={cx("mt-0.5 shrink-0", t.fg)}>{icon}</span>}
      <div className="min-w-0 text-ink-2">
        {title && <div className={cx("text-[12px] font-bold uppercase tracking-[0.1em]", t.fg)}>{title}</div>}
        {children && <div className={cx("leading-relaxed", title ? "mt-1" : "")}>{children}</div>}
      </div>
    </div>
  );
}

// ---------- Tabs ----------

export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  tabs: { value: T; label: ReactNode; badge?: ReactNode }[];
  className?: string;
}) {
  const id = useId();
  const reduce = useReducedMotion();
  function onKey(e: React.KeyboardEvent, i: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    if (next) onChange(next.value);
    const btns = (e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []) as NodeListOf<HTMLButtonElement>;
    btns[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]?.focus();
  }
  return (
    <div role="tablist" className={cx("flex flex-wrap gap-x-5 border-b border-line", className)}>
      {tabs.map((t, i) => {
        const on = value === t.value;
        return (
          <button
            key={t.value}
            role="tab"
            type="button"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onKeyDown={(e) => onKey(e, i)}
            onClick={() => onChange(t.value)}
            className={cx("relative flex h-10 shrink-0 items-center gap-1.5 text-[13.5px] font-semibold transition-colors", on ? "text-ink" : "text-muted hover:text-ink")}
          >
            {t.label}
            {t.badge}
            {on && (
              <motion.span
                layoutId={reduce ? undefined : `tab-underline-${id}`}
                transition={spring}
                className="absolute inset-x-0 -bottom-px h-[3px] rounded-full bg-accent"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

// ---------- Modal (a bottom sheet on phones, a dialog on desktop) ----------

export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <BottomSheet open={open} onClose={onClose} title={title} footer={footer}>
      {children}
    </BottomSheet>
  );
}

// ---------- Stat ----------

export function Meter({ value, max, tone = "accent" }: { value: number; max: number; tone?: "accent" | "warn" | "danger" }) {
  const reduce = useReducedMotion();
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const t = pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warn" : tone === "accent" ? "bg-accent" : tone === "warn" ? "bg-warn" : "bg-danger";
  return (
    <div
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className="relative h-2 w-full overflow-hidden rounded-full bg-bg-2 ring-1 ring-inset ring-line"
    >
      <motion.div
        className={cx("h-full rounded-full", t)}
        initial={reduce ? false : { width: 0 }}
        animate={{ width: `${pct}%` }}
        transition={{ type: "spring", stiffness: 120, damping: 22 }}
      />
      <div aria-hidden className="pointer-events-none absolute inset-0 flex justify-between px-[25%]">
        <span className="w-px bg-bg/70" />
        <span className="w-px bg-bg/70" />
        <span className="w-px bg-bg/70" />
      </div>
    </div>
  );
}

/** Comma separated list input that keeps the user's typing intact. */
export function TagInput({ value, onChange, placeholder, id }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; id?: string }) {
  return (
    <Input
      id={id}
      defaultValue={value.join(", ")}
      key={value.join("|")}
      placeholder={placeholder}
      onBlur={(e) =>
        onChange(
          e.target.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        )
      }
    />
  );
}
