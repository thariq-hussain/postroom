import { useEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { RotateCw } from "lucide-react";
import { buzz } from "../../lib/haptics";

const THRESHOLD = 72;
const MAX = 128;
const HOLD = 58;

function atTop(): boolean {
  return (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
}

/**
 * Pull down at the top of the page to refresh. Works with touch and pen; a "Refresh" button
 * appears for keyboard users when it takes focus. Mark any element that owns its own drag
 * (a swipe deck, a slider) with `data-no-pull` so a drag there never starts a refresh.
 */
export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown>; children: ReactNode }) {
  const reduce = useReducedMotion();
  const wrap = useRef<HTMLDivElement>(null);
  const pull = useMotionValue(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  const rotate = useTransform(pull, [0, MAX], [0, 320]);
  const opacity = useTransform(pull, [0, 24, THRESHOLD], [0, 0.5, 1]);
  const scale = useTransform(pull, [0, THRESHOLD, MAX], [0.6, 1, 1.12]);
  const contentY = useTransform(pull, (v) => (reduce ? 0 : v));

  async function run() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    buzz(10);
    animate(pull, HOLD, { type: "spring", stiffness: 420, damping: 30 });
    try {
      await refreshRef.current();
    } catch {
      /* the caller shows its own error */
    } finally {
      busyRef.current = false;
      setBusy(false);
      animate(pull, 0, { type: "spring", stiffness: 300, damping: 30 });
    }
  }

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let startY: number | null = null;
    let startX = 0;
    let pulling = false;
    let passed = false;

    const onStart = (e: TouchEvent) => {
      const target = e.target as Element | null;
      if (busyRef.current || e.touches.length !== 1 || !atTop() || target?.closest?.("[data-no-pull]")) {
        startY = null;
        return;
      }
      const t = e.touches[0]!;
      startY = t.clientY;
      startX = t.clientX;
      pulling = false;
      passed = false;
    };
    const onMove = (e: TouchEvent) => {
      if (startY === null) return;
      const t = e.touches[0]!;
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;
      if (!pulling) {
        if (dy > 6 && Math.abs(dy) > Math.abs(dx) * 1.2 && atTop()) pulling = true;
        else if (dy < 0 || Math.abs(dx) > 10) {
          startY = null;
          return;
        } else return;
      }
      if (e.cancelable) e.preventDefault();
      // rubber band: easy at first, heavier near the end
      const v = MAX * (1 - Math.exp(-Math.max(0, dy) / 190));
      pull.set(v);
      if (!passed && v >= THRESHOLD) {
        passed = true;
        buzz(6);
      } else if (passed && v < THRESHOLD) passed = false;
    };
    const onEnd = () => {
      if (startY === null) return;
      startY = null;
      if (!pulling) return;
      pulling = false;
      if (pull.get() >= THRESHOLD) void run();
      else animate(pull, 0, { type: "spring", stiffness: 420, damping: 28 });
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  return (
    <div ref={wrap} className="relative">
      <motion.div aria-hidden style={{ height: pull }} className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-center overflow-visible">
        <motion.div
          style={{ opacity, scale }}
          className="flex size-10 items-center justify-center rounded-full border border-line bg-panel text-accent shadow-card"
        >
          <motion.span style={busy ? undefined : { rotate }} animate={busy && !reduce ? { rotate: [0, 360] } : undefined} transition={busy ? { duration: 0.8, ease: "linear", repeat: Infinity } : undefined}>
            <RotateCw className="size-4.5" strokeWidth={2.4} />
          </motion.span>
        </motion.div>
      </motion.div>
      <button
        type="button"
        onClick={() => void run()}
        className="sr-only focus:not-sr-only focus:absolute focus:right-0 focus:top-0 focus:z-20 focus:rounded-full focus:bg-ink focus:px-3 focus:py-1.5 focus:text-[12px] focus:font-semibold focus:text-bg"
      >
        {busy ? "Refreshing" : "Refresh"}
      </button>
      <motion.div style={{ y: contentY }}>{children}</motion.div>
    </div>
  );
}
