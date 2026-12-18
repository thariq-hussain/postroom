import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import { Ellipsis } from "lucide-react";
import { buzz } from "../../lib/haptics";
import { cx } from "../ui";

export type SwipeAction = {
  label: string;
  icon?: React.ReactNode;
  tone: "accent" | "danger" | "hi";
  onCommit: () => void;
  /**
   * Keep the row in place after the commit (it springs back) instead of flying out.
   * Use it when the action opens a sheet or changes the row rather than removing it.
   */
  keep?: boolean;
};

const TONE_BG: Record<SwipeAction["tone"], string> = {
  accent: "bg-accent text-accent-ink",
  danger: "bg-danger text-accent-ink",
  hi: "bg-hi text-hi-ink",
};
const TONE_BTN: Record<SwipeAction["tone"], string> = {
  accent: "border-accent/40 text-accent hover:bg-accent hover:text-accent-ink",
  danger: "border-danger/40 text-danger hover:bg-danger hover:text-accent-ink",
  hi: "border-line-strong text-ink hover:bg-hi hover:text-hi-ink",
};

const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

/**
 * A list row you can swipe.
 * Drag right to reveal and commit `right` (its panel shows on the left edge), drag left for `left`.
 * Past the threshold the icon pops and the phone ticks; letting go commits, otherwise it springs back.
 * For mouse and keyboard users the same actions sit behind a "..." button that also opens on hover.
 *
 * Put rows inside <AnimatePresence initial={false}> keyed by id: a committed row flies out and its
 * height collapses on exit.
 */
export function SwipeRow({
  children,
  left,
  right,
  className,
  as = "div",
  layout = true,
  menuLabel = "Actions",
}: {
  children: ReactNode;
  left?: SwipeAction;
  right?: SwipeAction;
  className?: string;
  as?: "div" | "li";
  layout?: boolean;
  menuLabel?: string;
}) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const rootRef = useRef<HTMLElement | null>(null);
  const [armed, setArmed] = useState<"left" | "right" | null>(null);
  const armedRef = useRef<"left" | "right" | null>(null);
  const dragged = useRef(false);
  const [menu, setMenu] = useState(false);
  const [hover, setHover] = useState(false);
  const menuId = useId();
  const busy = useRef(false);

  const width = () => rootRef.current?.offsetWidth ?? 360;
  const threshold = () => Math.min(140, Math.max(84, width() * 0.28));

  useMotionValueEvent(x, "change", (v) => {
    const t = threshold();
    const a = v > t && right ? "right" : v < -t && left ? "left" : null;
    if (a !== armedRef.current) {
      armedRef.current = a;
      setArmed(a);
      if (a) buzz(6);
    }
  });

  // Panels only show on their own side.
  const rightOpacity = useTransform(x, [0, 24], [0, 1]);
  const leftOpacity = useTransform(x, [-24, 0], [1, 0]);

  function commit(side: "left" | "right", viaGesture: boolean) {
    const action = side === "right" ? right : left;
    if (!action || busy.current) return;
    busy.current = true;
    buzz(12);
    setMenu(false);
    if (action.keep || reduce || !viaGesture) {
      if (viaGesture) void animate(x, 0, SPRING);
      action.onCommit();
      busy.current = false;
      return;
    }
    const dir = side === "right" ? 1 : -1;
    void animate(x, dir * (width() + 48), { type: "spring", stiffness: 380, damping: 40, restDelta: 4 }).then(() => {
      action.onCommit();
      busy.current = false;
    });
  }

  function onDragEnd(_e: PointerEvent | MouseEvent | TouchEvent, info: PanInfo) {
    const t = threshold();
    const v = x.get();
    const fling = Math.abs(info.velocity.x) > 900 && Math.abs(v) > t * 0.5;
    if ((v > t || (fling && v > 0)) && right) commit("right", true);
    else if ((v < -t || (fling && v < 0)) && left) commit("left", true);
    else void animate(x, 0, SPRING);
    window.setTimeout(() => (dragged.current = false), 0);
  }

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);

  const canDrag = Boolean(left || right);
  const actions = [right, left].filter(Boolean) as SwipeAction[];
  const showStrip = menu || hover;
  const Root = as === "li" ? motion.li : motion.div;

  return (
    <Root
      ref={rootRef as never}
      layout={layout && !reduce ? "position" : false}
      initial={false}
      exit={{ height: 0, opacity: 0, transition: { height: { ...SPRING, delay: 0.05 }, opacity: { duration: 0.15 } } }}
      transition={SPRING}
      className="relative overflow-hidden"
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(false)}
    >
      {right && (
        <motion.div aria-hidden style={{ opacity: rightOpacity }} className={cx("absolute inset-0 flex items-center justify-start gap-2.5 pl-5", TONE_BG[right.tone])}>
          <motion.span animate={{ scale: armed === "right" ? 1.35 : 0.8, rotate: armed === "right" ? 0 : -8 }} transition={{ type: "spring", stiffness: 600, damping: 18 }} className="flex">
            {right.icon}
          </motion.span>
          <span className="font-display text-[15px] font-black uppercase tracking-[0.04em]" style={{ fontVariationSettings: '"wdth" 80' }}>
            {right.label}
          </span>
        </motion.div>
      )}
      {left && (
        <motion.div aria-hidden style={{ opacity: leftOpacity }} className={cx("absolute inset-0 flex items-center justify-end gap-2.5 pr-5", TONE_BG[left.tone])}>
          <span className="font-display text-[15px] font-black uppercase tracking-[0.04em]" style={{ fontVariationSettings: '"wdth" 80' }}>
            {left.label}
          </span>
          <motion.span animate={{ scale: armed === "left" ? 1.35 : 0.8, rotate: armed === "left" ? 0 : 8 }} transition={{ type: "spring", stiffness: 600, damping: 18 }} className="flex">
            {left.icon}
          </motion.span>
        </motion.div>
      )}

      <motion.div
        drag={canDrag ? "x" : false}
        dragDirectionLock
        dragMomentum={false}
        dragConstraints={{ left: left ? undefined : 0, right: right ? undefined : 0 }}
        dragElastic={{ left: left ? 1 : 0.08, right: right ? 1 : 0.08 }}
        onDragStart={() => {
          dragged.current = true;
          setMenu(false);
        }}
        onDragEnd={onDragEnd}
        onClickCapture={(e) => {
          if (dragged.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        style={{ x, touchAction: "pan-y" }}
        className={cx("relative flex items-stretch bg-panel", className)}
      >
        <div className="min-w-0 flex-1">{children}</div>
        {actions.length > 0 && (
          <div className="relative flex shrink-0 items-center pr-2 sm:pr-3">
            <AnimatePresence initial={false}>
              {showStrip && (
                <motion.div
                  id={menuId}
                  role="group"
                  aria-label={menuLabel}
                  initial={{ opacity: 0, x: 12, scale: 0.96 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: 12, scale: 0.96 }}
                  transition={SPRING}
                  className="absolute right-full top-1/2 z-10 mr-1 flex -translate-y-1/2 gap-1 rounded-full border border-line bg-panel p-1 shadow-card"
                >
                  {actions.map((a) => (
                    <motion.button
                      key={a.label}
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      onClick={() => commit(a === right ? "right" : "left", false)}
                      className={cx("inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12.5px] font-semibold transition-colors", TONE_BTN[a.tone])}
                    >
                      <span className="flex [&>svg]:size-3.5">{a.icon}</span>
                      {a.label}
                    </motion.button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              aria-label={menuLabel}
              aria-expanded={showStrip}
              aria-controls={showStrip ? menuId : undefined}
              onClick={() => setMenu((m) => !m)}
              className={cx("flex size-9 items-center justify-center rounded-full text-muted transition-colors hover:bg-panel-3 hover:text-ink", showStrip && "bg-panel-3 text-ink")}
            >
              <Ellipsis className="size-4" />
            </motion.button>
          </div>
        )}
      </motion.div>
    </Root>
  );
}
