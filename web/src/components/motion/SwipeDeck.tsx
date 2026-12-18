import { useEffect, useImperativeHandle, useRef, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useTransform, type MotionValue, type PanInfo, type Variants } from "motion/react";
import { buzz } from "../../lib/haptics";

export type SwipeDir = "left" | "right" | "up";
export type SwipeDeckHandle = { swipe: (dir: SwipeDir) => void };

const DIST = 110;
const FLING = 620;
/** How far (px) a press may wander and still count as a tap. More than this is a drag, even if it ends where it began. */
export const TAP_SLOP = 10;

/** True only for a real tap: the card was never dragged and the press stayed within TAP_SLOP of where it started. */
export function isTap(maxMove: number, dragged: boolean) {
  return !dragged && maxMove <= TAP_SLOP;
}

/** A stamp that fades in as the card is dragged toward its side. */
function Stamp({ x, side, label }: { x: MotionValue<number>; side: "left" | "right"; label: string }) {
  const opacity = useTransform(x, side === "right" ? [24, DIST] : [-DIST, -24], side === "right" ? [0, 1] : [1, 0]);
  const scale = useTransform(x, side === "right" ? [24, DIST] : [-DIST, -24], side === "right" ? [1.4, 1] : [1, 1.4]);
  return (
    <motion.div
      aria-hidden
      style={{ opacity, scale, fontVariationSettings: '"wdth" 75' }}
      className={
        side === "right"
          ? "pointer-events-none absolute left-5 top-6 z-20 -rotate-[14deg] rounded-[10px] border-[4px] border-accent bg-panel/80 px-3 pb-0.5 pt-1 font-display text-[44px] font-black leading-none tracking-[0.02em] text-accent"
          : "pointer-events-none absolute right-5 top-6 z-20 rotate-[14deg] rounded-[10px] border-[4px] border-danger bg-panel/80 px-3 pb-0.5 pt-1 font-display text-[44px] font-black leading-none tracking-[0.02em] text-danger"
      }
    >
      {label}
    </motion.div>
  );
}

type CardCustom = { idx: number; from: SwipeDir | null; reduce: boolean };

const EASE_OUT = [0.2, 0.8, 0.3, 1] as const;

const variants: Variants = {
  enter: (c: CardCustom) =>
    c.reduce
      ? { opacity: 0 }
      : c.from === "right"
        ? { x: 480, rotate: 20, opacity: 0 }
        : c.from === "left"
          ? { x: -480, rotate: -20, opacity: 0 }
          : { y: 60 + c.idx * 14, opacity: 0, scale: 0.9 },
  exit: (d: SwipeDir | { reduce: true }) =>
    typeof d === "object"
      ? { opacity: 0, transition: { duration: 0.15 } }
      : d === "right"
        ? { x: 560, rotate: 24, opacity: 0, zIndex: 40, transition: { duration: 0.42, ease: EASE_OUT } }
        : d === "left"
          ? { x: -560, rotate: -24, opacity: 0, zIndex: 40, transition: { duration: 0.42, ease: EASE_OUT } }
          : { y: -400, opacity: 0, zIndex: 40, transition: { duration: 0.35 } },
};

function DeckCard({
  idx,
  from,
  progress,
  onDecide,
  onOpen,
  children,
  pickLabel,
  skipLabel,
  topApi,
}: {
  topApi: MutableRefObject<{ fling: (d: "left" | "right") => Promise<unknown> } | null>;
  idx: number;
  from: SwipeDir | null;
  progress: MotionValue<number>;
  onDecide: (d: "left" | "right") => void;
  onOpen: () => void;
  children: ReactNode;
  pickLabel: string;
  skipLabel: string;
}) {
  const reduce = !!useReducedMotion();
  const top = idx === 0;
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-260, 0, 260], [-15, 0, 15]);
  // cards behind lean in a little as the top card leaves
  const lift = useTransform(progress, [0, 1], [0, idx === 1 ? 0.045 : idx === 2 ? 0.03 : 0]);
  const liftY = useTransform(progress, [0, 1], [0, idx > 0 ? -10 : 0]);
  const innerScale = useTransform(lift, (v) => 1 + v);

  useEffect(() => {
    if (!top) return;
    const mine = {
      fling: (d: "left" | "right") =>
        new Promise<void>((resolve) => {
          const t = window.setTimeout(resolve, 280);
          animate(x, d === "right" ? DIST * 1.35 : -DIST * 1.35, {
            duration: 0.2,
            ease: [0.3, 0, 0.4, 1],
            onComplete: () => {
              window.clearTimeout(t);
              resolve();
            },
          });
        }),
    };
    topApi.current = mine;
    return () => {
      if (topApi.current === mine) topApi.current = null;
    };
  }, [top, topApi, x]);

  // Track each press: how far it wandered and whether it became a drag. A drag that comes back
  // to where it started must not open the card when it is let go.
  const press = useRef<{ x: number; y: number; max: number; dragged: boolean } | null>(null);

  function pressStart(e: ReactPointerEvent) {
    press.current = { x: e.clientX, y: e.clientY, max: 0, dragged: false };
  }

  function pressMove(e: ReactPointerEvent) {
    const p = press.current;
    if (!p) return;
    p.max = Math.max(p.max, Math.hypot(e.clientX - p.x, e.clientY - p.y));
  }

  function home() {
    animate(x, 0, { type: "spring", stiffness: 420, damping: 28 });
  }

  function end(_: unknown, info: PanInfo) {
    progress.set(0);
    const { offset, velocity } = info;
    if (offset.x > DIST || (velocity.x > FLING && offset.x > 20)) onDecide("right");
    else if (offset.x < -DIST || (velocity.x < -FLING && offset.x < -20)) onDecide("left");
    else home();
  }

  /** A tap (no drag) opens details, unless it landed on a button or link inside the card. */
  function tap(e: MouseEvent | TouchEvent | PointerEvent) {
    const p = press.current;
    press.current = null;
    if (p && !isTap(p.max, p.dragged)) return;
    const t = e.target as Element | null;
    if (t?.closest?.("button, a, input, select, textarea, [data-no-open]")) return;
    buzz(6);
    onOpen();
  }

  return (
    <motion.div
      custom={{ idx, from, reduce } satisfies CardCustom}
      variants={variants}
      initial="enter"
      animate={{ x: 0, y: idx * 14, scale: 1 - idx * 0.05, opacity: idx > 2 ? 0 : 1, rotate: 0 }}
      exit="exit"
      transition={{ type: "spring", stiffness: 260, damping: 26, delay: from ? 0 : idx * 0.06 }}
      style={{ zIndex: 10 - idx }}
      className="absolute inset-0 origin-bottom"
      aria-hidden={!top}
    >
      <motion.div style={{ scale: innerScale, y: liftY }} className="h-full origin-bottom">
        <motion.div
          drag={top ? "x" : false}
          dragDirectionLock
          dragMomentum={false}
          dragElastic={1}
          onPointerDown={top ? pressStart : undefined}
          onPointerMove={top ? pressMove : undefined}
          onDrag={(_, info) => {
            if (press.current && Math.abs(info.offset.x) > TAP_SLOP) press.current.dragged = true;
            progress.set(Math.min(1, Math.abs(info.offset.x) / 160));
          }}
          onDragEnd={end}
          onTap={top ? tap : undefined}
          style={top ? { x, rotate } : undefined}
          whileDrag={{ cursor: "grabbing" }}
          className={top ? "relative h-full cursor-pointer select-none touch-pan-y" : "relative h-full"}
        >
          {top && (
            <>
              <Stamp x={x} side="right" label={pickLabel} />
              <Stamp x={x} side="left" label={skipLabel} />
            </>
          )}
          {children}
        </motion.div>
      </motion.div>
    </motion.div>
  );
}

/**
 * A stack of cards. Drag the top card right or left to decide, tap it to open details.
 * Only sideways drags move the card, so an up or down swipe scrolls the page.
 * Fling velocity counts. Arrow keys do the same when the deck has focus, and `controlRef.swipe()`
 * lets buttons drive it.
 */
export function SwipeDeck<T>({
  items,
  getKey,
  renderCard,
  onSwipe,
  onOpen,
  returning,
  controlRef,
  className,
  label = "Story cards",
  pickLabel = "PICK",
  skipLabel = "SKIP",
  visible = 3,
}: {
  items: T[];
  getKey: (item: T) => string;
  renderCard: (item: T, info: { top: boolean; index: number }) => ReactNode;
  /** Called with "right" (pick) or "left" (skip). The parent removes the item from `items`. */
  onSwipe: (item: T, dir: "left" | "right") => void;
  /** Called on a tap, Enter or the up arrow: open details. */
  onOpen?: (item: T) => void;
  /** An item that came back with Undo enters from the side it left. */
  returning?: { key: string; dir: "left" | "right" } | null;
  controlRef?: Ref<SwipeDeckHandle>;
  className?: string;
  label?: string;
  pickLabel?: string;
  skipLabel?: string;
  visible?: number;
}) {
  const reduce = !!useReducedMotion();
  const progress = useMotionValue(0);
  const lastDir = useRef<SwipeDir>("right");
  const topApi = useRef<{ fling: (d: "left" | "right") => Promise<unknown> } | null>(null);
  const busy = useRef(false);
  const shown = items.slice(0, visible);
  const topItem = shown[0];

  function commit(item: T, dir: "left" | "right") {
    lastDir.current = dir;
    progress.set(0);
    buzz(dir === "right" ? [8, 40, 14] : 10);
    onSwipe(item, dir);
  }
  /** From a drag: the card is already out at the side. */
  function decide(dir: "left" | "right") {
    if (topItem) commit(topItem, dir);
  }
  /** From a key or button: lean the card out first so the stamp shows, then let it fly. */
  async function push(dir: "left" | "right") {
    const item = topItem;
    if (!item || busy.current) return;
    busy.current = true;
    try {
      if (!reduce && topApi.current) await topApi.current.fling(dir);
      commit(item, dir);
    } finally {
      busy.current = false;
    }
  }
  function open() {
    if (topItem && onOpen) onOpen(topItem);
  }

  useImperativeHandle(controlRef, () => ({
    swipe: (dir: SwipeDir) => (dir === "up" ? open() : void push(dir)),
  }));

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight") void push("right");
    else if (e.key === "ArrowLeft") void push("left");
    else if (e.key === "ArrowUp" || e.key === "Enter") open();
    else return;
    e.preventDefault();
  }

  return (
    <div
      role="group"
      data-no-pull
      aria-roledescription="card deck"
      aria-label={`${label}. Right arrow picks, left arrow skips, Enter opens details.`}
      tabIndex={0}
      onKeyDown={onKey}
      className={["relative rounded-[30px] focus-visible:outline-offset-8", className].filter(Boolean).join(" ")}
    >
      <AnimatePresence initial custom={reduce ? { reduce: true } : lastDir.current}>
        {shown
          .map((item, idx) => {
            const key = getKey(item);
            return (
              <DeckCard
                key={key}
                idx={idx}
                from={returning && returning.key === key ? returning.dir : null}
                progress={progress}
                onDecide={decide}
                onOpen={open}
                pickLabel={pickLabel}
                skipLabel={skipLabel}
                topApi={topApi}
              >
                {renderCard(item, { top: idx === 0, index: idx })}
              </DeckCard>
            );
          })
          .reverse()}
      </AnimatePresence>
    </div>
  );
}
