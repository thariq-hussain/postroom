import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import { Battery, Check, CheckCheck, CircleCheck, CircleX, LoaderCircle, Reply, Signal, Wifi } from "lucide-react";
import { cx } from "../components/ui";
import { buzz } from "../lib/haptics";

/**
 * Demo only: the phone frame and Telegram-style pieces for the simulated chat.
 * Colours come from the press-room tokens through a few local variables, so light and dark both work.
 */

export const PHONE_STYLE = `
.tg-phone {
  --tg-bezel: color-mix(in srgb, var(--ink) 92%, var(--paper));
  --tg-glass: color-mix(in srgb, var(--card) 82%, transparent);
  --tg-wall: color-mix(in srgb, var(--cobalt) 9%, var(--paper));
  --tg-dot: color-mix(in srgb, var(--cobalt) 16%, transparent);
  --tg-in: var(--card);
  --tg-out: color-mix(in srgb, var(--cobalt) 15%, var(--card));
  --tg-key: color-mix(in srgb, var(--cobalt-deep) 62%, transparent);
  --tg-key-ink: var(--on-cobalt);
}
@media (prefers-color-scheme: dark) {
  .tg-phone {
    --tg-bezel: color-mix(in srgb, var(--paper-2) 55%, black);
    --tg-wall: color-mix(in srgb, var(--cobalt) 10%, var(--paper));
    --tg-dot: color-mix(in srgb, var(--cobalt) 22%, transparent);
    --tg-out: color-mix(in srgb, var(--cobalt) 42%, var(--card));
    --tg-key: color-mix(in srgb, var(--card-2) 88%, transparent);
    --tg-key-ink: var(--ink);
  }
}
.tg-wall {
  background-color: var(--tg-wall);
  background-image:
    radial-gradient(var(--tg-dot) 1.2px, transparent 1.6px),
    radial-gradient(var(--tg-dot) 1.2px, transparent 1.6px);
  background-size: 22px 22px;
  background-position: 0 0, 11px 11px;
}
`;

export type Btn = { label: string; action: string; tone?: "primary" | "danger"; check?: boolean };
export type Quote = { title: string; text: string };
export type ReportRow = { name: string; glyph: string; ok: string; fail?: string };
export type Msg = {
  id: number;
  from: "bot" | "me";
  time: string;
  body?: ReactNode;
  buttons?: Btn[][];
  img?: string;
  dim?: boolean;
  quote?: Quote;
  /** Swiping this message left (or pressing its Reply button) starts an edit by reply. */
  reply?: Quote & { target: string };
  report?: { rows: ReportRow[]; retried: boolean };
};

const POP = { type: "spring", stiffness: 520, damping: 32, mass: 0.8 } as const;

export function StatusBar({ time }: { time: string }) {
  return (
    <div className="relative flex h-11 shrink-0 items-center justify-between px-7 pt-1 text-[13px] font-semibold tabular-nums text-ink">
      <span>{time}</span>
      <span aria-hidden className="absolute left-1/2 top-2 h-[26px] w-[96px] -translate-x-1/2 rounded-full" style={{ background: "var(--tg-bezel)" }} />
      <span className="flex items-center gap-1.5" aria-hidden>
        <Signal className="size-3.5" strokeWidth={2.5} />
        <Wifi className="size-3.5" strokeWidth={2.5} />
        <Battery className="size-5" strokeWidth={2} />
      </span>
    </div>
  );
}

export function TypingBubble() {
  const reduce = useReducedMotion();
  return (
    <motion.div
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6, y: 8 }}
      animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
      transition={POP}
      style={{ originX: 0, originY: 1, background: "var(--tg-in)" }}
      className="flex w-fit items-center gap-1 rounded-[18px] rounded-bl-md px-3.5 py-3 shadow-[0_1px_0_var(--rule)]"
      aria-label="Postroom is typing"
      role="status"
    >
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="size-2 rounded-full bg-muted"
          animate={reduce ? { opacity: [0.35, 1, 0.35] } : { y: [0, -4, 0], opacity: [0.4, 1, 0.4] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.15, ease: "easeInOut" }}
        />
      ))}
    </motion.div>
  );
}

function ReportRows({ rows, retried, onSettled }: { rows: ReportRow[]; retried: boolean; onSettled?: () => void }) {
  const reduce = useReducedMotion();
  const [ticked, setTicked] = useState(reduce ? rows.length : 0);
  const settled = useRef(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!retried) return;
    setRetrying(true);
    const t = window.setTimeout(() => {
      setRetrying(false);
      buzz(6);
    }, reduce ? 0 : 900);
    return () => window.clearTimeout(t);
  }, [retried, reduce]);
  useEffect(() => {
    if (ticked >= rows.length) {
      if (!settled.current) {
        settled.current = true;
        onSettled?.();
      }
      return;
    }
    const t = window.setTimeout(() => {
      setTicked((n) => n + 1);
      buzz(4);
    }, 520);
    return () => window.clearTimeout(t);
  }, [ticked, rows.length, onSettled]);

  return (
    <ul className="my-1.5 divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel-2/60">
      {rows.map((r, i) => {
        const done = i < ticked && !(r.fail && retrying);
        const failed = done && r.fail && !retried;
        return (
          <li key={r.name} className="flex items-start gap-2.5 px-2.5 py-2">
            <span className="mt-px flex size-6 shrink-0 items-center justify-center rounded-md bg-panel-3 font-mono text-[9.5px] font-bold text-ink-2">{r.glyph}</span>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="text-[13px] font-semibold text-ink">{r.name}</div>
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={!done ? "wait" : failed ? "fail" : "ok"}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18 }}
                  className={cx("mt-0.5 break-words text-[12px]", failed ? "text-danger" : "text-muted")}
                >
                  {!done ? (r.fail && retrying ? "Retrying" : "Publishing") : failed ? r.fail : r.ok}
                </motion.div>
              </AnimatePresence>
            </div>
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
              <AnimatePresence mode="popLayout" initial={false}>
                {!done ? (
                  <motion.span key="spin" exit={{ opacity: 0, scale: 0.5 }} className="text-muted">
                    <LoaderCircle className="size-4 animate-spin" />
                  </motion.span>
                ) : failed ? (
                  <motion.span key="x" initial={reduce ? { opacity: 0 } : { scale: 0, rotate: 90 }} animate={reduce ? { opacity: 1 } : { scale: 1, rotate: 0, x: [0, -3, 3, 0] }} transition={{ ...POP, x: { duration: 0.4, ease: "easeInOut" } }} className="text-danger">
                    <CircleX className="size-5" />
                  </motion.span>
                ) : (
                  <motion.span key="ok" initial={reduce ? { opacity: 0 } : { scale: 0 }} animate={reduce ? { opacity: 1 } : { scale: [0, 1.25, 1] }} transition={{ duration: 0.35 }} className="text-ok">
                    <CircleCheck className="size-5" />
                  </motion.span>
                )}
              </AnimatePresence>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Keyboard({ rows, dim, onTap }: { rows: Btn[][]; dim?: boolean; onTap: (a: string) => void }) {
  return (
    <div className="mt-1 space-y-1">
      {rows.map((row, i) => (
        <div key={i} className="flex gap-1">
          {row.map((b) => (
            <motion.button
              key={b.action}
              type="button"
              disabled={dim}
              whileTap={dim ? undefined : { scale: 0.95, opacity: 0.8 }}
              onClick={() => {
                buzz(6);
                onTap(b.action);
              }}
              style={b.tone ? undefined : { background: "var(--tg-key)", color: "var(--tg-key-ink)" }}
              className={cx(
                "flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-[12px] px-2 text-[13.5px] font-semibold backdrop-blur-sm transition-[filter] hover:brightness-110 disabled:cursor-not-allowed",
                b.tone === "primary" && "bg-accent text-accent-ink",
                b.tone === "danger" && "bg-danger text-accent-ink",
              )}
            >
              {b.check !== undefined && (b.check ? <Check className="size-4" strokeWidth={3} /> : <span className="size-3.5 rounded-full border-2 border-current opacity-70" />)}
              {b.label}
            </motion.button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function Bubble({ m, onTap, onReply, onReportSettled }: { m: Msg; onTap: (a: string) => void; onReply: (m: Msg) => void; onReportSettled?: () => void }) {
  const reduce = useReducedMotion();
  const mine = m.from === "me";
  const canReply = Boolean(m.reply) && !m.dim;
  const x = useMotionValue(0);
  const iconOpacity = useTransform(x, [-56, -12], [1, 0]);
  const iconScale = useTransform(x, [-56, -12], [1, 0.4]);
  const armed = useRef(false);
  useMotionValueEvent(x, "change", (v) => {
    const now = v < -48;
    if (now && !armed.current) buzz(8);
    armed.current = now;
  });

  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.x < -70) onReply(m);
  };

  return (
    <motion.div
      layout={reduce ? false : "position"}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.7, y: 18 }}
      animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
      transition={POP}
      style={{ originX: mine ? 1 : 0, originY: 1 }}
      className={cx("group relative flex items-center", mine ? "justify-end" : "justify-start")}
    >
      {canReply && (
        <motion.span aria-hidden style={{ opacity: iconOpacity, scale: iconScale }} className="pointer-events-none absolute right-1 flex size-8 items-center justify-center rounded-full bg-ink/15 text-ink">
          <Reply className="size-4" />
        </motion.span>
      )}
      <motion.div
        drag={canReply && !reduce ? "x" : false}
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={{ left: 0.45, right: 0 }}
        dragSnapToOrigin
        onDragEnd={onDragEnd}
        style={{ x }}
        className={cx("relative max-w-[86%] touch-pan-y transition-opacity", m.dim && "opacity-50", canReply && "cursor-grab active:cursor-grabbing")}
      >
        <div
          style={{ background: mine ? "var(--tg-out)" : "var(--tg-in)" }}
          className={cx("overflow-hidden rounded-[18px] text-[14px] leading-[1.38] text-ink shadow-[0_1px_0_var(--rule)]", mine ? "rounded-br-md" : "rounded-bl-md")}
        >
          {m.img && <img src={m.img} alt="" draggable={false} className="block w-full" />}
          <div className="whitespace-pre-wrap px-3 pb-1.5 pt-2">
            {m.quote && (
              <div className="mb-1.5 rounded-md border-l-[3px] border-accent bg-accent/10 px-2 py-1">
                <div className="text-[12.5px] font-semibold text-accent">{m.quote.title}</div>
                <div className="truncate text-[12.5px] text-ink-2">{m.quote.text}</div>
              </div>
            )}
            {m.body}
            {m.report && <ReportRows rows={m.report.rows} retried={m.report.retried} onSettled={onReportSettled} />}
            <span className={cx("float-right ml-3 mt-1.5 inline-flex translate-y-0.5 items-center gap-0.5 text-[11px] tabular-nums", mine ? "text-accent" : "text-faint")}>
              {m.time}
              {mine && <CheckCheck className="size-3.5" />}
            </span>
          </div>
        </div>
        {m.buttons && <Keyboard rows={m.buttons} dim={m.dim} onTap={onTap} />}
      </motion.div>
      {canReply && (
        <button
          type="button"
          onClick={() => onReply(m)}
          aria-label={`Reply to ${m.reply!.title}`}
          className="ml-1 flex size-8 shrink-0 items-center justify-center self-end rounded-full text-muted opacity-0 transition hover:bg-ink/10 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
        >
          <Reply className="size-4" />
        </button>
      )}
    </motion.div>
  );
}
