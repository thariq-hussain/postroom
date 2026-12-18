import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import { ArrowRight, Check, ChevronRight, LoaderCircle } from "lucide-react";
import { buzz } from "../../lib/haptics";
import { cx } from "../ui";

const THUMB = 52;
const PAD = 4;
const SNAP_AT = 0.85;
const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;
/** Clear space between the knob's yellow ring and the text, and between the text and the track's far end. */
const GAP = 12;
/** The knob plus its yellow ring takes this much of the track at either end. */
const KNOB_SPAN = THUMB + PAD * 2;

/**
 * Side padding for text that sits beside the knob. The text is centred in the free blue space, with the same gap
 * after the knob's ring as before the track's end, so it reads as centred rather than pushed left.
 */
export function labelPadding(knobAt: "start" | "end"): { paddingLeft: number; paddingRight: number } {
  return knobAt === "start"
    ? { paddingLeft: KNOB_SPAN + GAP, paddingRight: GAP }
    : { paddingLeft: GAP, paddingRight: KNOB_SPAN + GAP };
}

/**
 * Width of the highlighter fill for a thumb dragged `x` px from the start. The fill wraps the thumb with the same
 * PAD on every side as the track does, so at rest it is a circle centred on the thumb, and at the end it fills
 * the whole track.
 */
export function fillWidthAt(x: number): number {
  return x + THUMB + PAD * 2;
}

/**
 * Slide to approve. A cobalt pill track with a white thumb: drag it to the end to commit.
 * Past 85% it snaps home and fires onConfirm; released early it springs back.
 * Keyboard and assistive tech: the thumb is a button, Enter or Space confirms.
 */
export function SlideToApprove({
  label,
  onConfirm,
  disabled,
  tone = "accent",
}: {
  label: string;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  tone?: "accent" | "danger";
}) {
  const reduce = useReducedMotion();
  const trackRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [phase, setPhase] = useState<"idle" | "busy" | "done">("idle");
  const x = useMotionValue(0);
  const max = Math.max(1, width - THUMB - PAD * 2);
  const maxRef = useRef(max);
  maxRef.current = max;
  const resetTimer = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => setWidth(el.getBoundingClientRect().width || 320);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the thumb parked at the end while done, even if the track resizes.
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  useEffect(() => {
    if (phaseRef.current !== "idle") x.set(max);
  }, [max, x]);

  useEffect(
    () => () => {
      if (resetTimer.current) window.clearTimeout(resetTimer.current);
    },
    [],
  );

  const progress = useTransform(x, (v) => Math.min(1, Math.max(0, v / maxRef.current)));
  const fillWidth = useTransform(x, fillWidthAt);
  const labelOpacity = useTransform(progress, [0, 0.55], [1, 0]);
  const labelX = useTransform(progress, [0, 1], [0, 28]);
  const arrowScale = useTransform(progress, [0, 0.85, 1], [1, 1.15, 1.3]);

  const springBack = () => {
    if (reduce) x.set(0);
    else void animate(x, 0, { type: "spring", stiffness: 520, damping: 30 });
  };

  const commit = () => {
    if (disabled || phase !== "idle") return;
    setPhase("busy");
    buzz([10, 40, 14]);
    if (reduce) x.set(maxRef.current);
    else void animate(x, maxRef.current, SPRING);
    let result: void | Promise<void>;
    try {
      result = onConfirm();
    } catch {
      result = undefined;
    }
    Promise.resolve(result)
      .catch(() => undefined)
      .finally(() => {
        setPhase("done");
        resetTimer.current = window.setTimeout(() => {
          setPhase("idle");
          springBack();
        }, 1500);
      });
  };

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const projected = x.get() + (reduce ? 0 : info.velocity.x * 0.08);
    if (projected >= maxRef.current * SNAP_AT) commit();
    else springBack();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      commit();
    }
  };

  // A real pointer click on the thumb is a drag attempt, not a commit. Clicks with detail 0
  // come from the keyboard or assistive tech, and those confirm.
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail === 0) commit();
  };

  const locked = disabled || phase !== "idle";
  const danger = tone === "danger";

  return (
    <div className={cx("select-none", disabled && "opacity-50")}>
      <div
        ref={trackRef}
        className={cx(
          "relative h-[60px] w-full overflow-hidden rounded-full",
          danger ? "bg-danger" : "bg-accent",
          disabled ? "cursor-not-allowed" : "",
        )}
      >
        {/* highlighter fill that follows the thumb */}
        <motion.div aria-hidden className="absolute inset-y-0 left-0 rounded-full bg-hi" style={{ width: fillWidth }} />
        {/* subtle press-room hatch on the track */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.08]"
          style={{ backgroundImage: "repeating-linear-gradient(115deg, currentColor 0 1px, transparent 1px 9px)", color: "var(--color-accent-ink)" }}
        />
        <motion.div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-accent-ink"
          style={{ ...labelPadding("start"), opacity: labelOpacity, x: labelX }}
        >
          <span className="truncate font-display text-[14px] font-extrabold uppercase tracking-[0.05em]" style={{ fontVariationSettings: '"wdth" 78' }}>
            {label}
          </span>
          {!reduce && !disabled && (
            <span className="flex shrink-0">
              {[0, 1, 2].map((i) => (
                <motion.span
                  key={i}
                  className="-ml-1.5 first:ml-0"
                  animate={{ opacity: [0.25, 1, 0.25] }}
                  transition={{ duration: 1.4, repeat: Infinity, delay: i * 0.18, ease: "easeInOut" }}
                >
                  <ChevronRight className="size-4" strokeWidth={3} />
                </motion.span>
              ))}
            </span>
          )}
        </motion.div>
        {phase !== "idle" && (
          <motion.div
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="pointer-events-none absolute inset-0 flex items-center justify-center text-hi-ink"
            style={labelPadding("end")}
          >
            <span className="truncate font-display text-[14px] font-extrabold uppercase tracking-[0.05em]" style={{ fontVariationSettings: '"wdth" 78' }}>
              {phase === "busy" ? "Approving" : "Approved"}
            </span>
          </motion.div>
        )}
        <motion.button
          type="button"
          aria-label={label}
          title={disabled ? undefined : "Slide to the end, or press Enter"}
          disabled={disabled}
          drag={locked ? false : "x"}
          dragConstraints={{ left: 0, right: max }}
          dragElastic={0.04}
          dragMomentum={false}
          onDragEnd={onDragEnd}
          onKeyDown={onKeyDown}
          onClick={onClick}
          whileTap={locked ? undefined : { scale: 0.94 }}
          style={{ x, width: THUMB, height: THUMB, top: PAD, left: PAD }}
          className={cx(
            // A tight shadow all round: a long drop shadow darkens the highlighter below the thumb and makes it look
            // off centre. The focus ring sits on the thumb's edge, inside the track, so the track doesn't clip it.
            "absolute z-10 flex items-center justify-center rounded-full bg-panel text-ink shadow-[0_0_0_1px_rgb(0_0_0/0.08),0_1px_3px_rgb(0_0_0/0.25)]",
            "outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-solid focus-visible:outline-hi-ink",
            !locked && "cursor-grab active:cursor-grabbing",
            "touch-pan-y",
          )}
        >
          {phase === "busy" ? (
            <LoaderCircle className="size-5 animate-spin" />
          ) : phase === "done" ? (
            <motion.span initial={reduce ? { opacity: 0 } : { scale: 0, rotate: -30 }} animate={reduce ? { opacity: 1 } : { scale: 1, rotate: 0 }} transition={SPRING}>
              <Check className="size-6" strokeWidth={3} />
            </motion.span>
          ) : (
            <motion.span style={{ scale: arrowScale }} className="flex">
              <ArrowRight className="size-5" strokeWidth={2.75} />
            </motion.span>
          )}
        </motion.button>
      </div>
      <span className="sr-only" aria-live="polite">
        {phase === "done" ? "Approved" : ""}
      </span>
    </div>
  );
}
