import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type MotionValue, type PanInfo } from "motion/react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { buzz } from "../../lib/haptics";
import { cx } from "../ui";
import { BrandIcon } from "../platform";

export type CarouselItem = {
  id: string;
  label: string;
  /** Short readable mark shown in the scrubber (no brand logos). */
  glyph?: string;
  content: ReactNode;
  /** Draw the slide dimmed, e.g. a platform turned off for this post. */
  muted?: boolean;
  note?: string;
};

const GAP = 18;
const SPRING = { type: "spring", stiffness: 300, damping: 34, mass: 0.9 } as const;

function Slide({
  item,
  index,
  active,
  x,
  slideW,
  offset,
  total,
  onSelect,
  clampH,
  expanded,
  onExpand,
}: {
  item: CarouselItem;
  index: number;
  active: boolean;
  x: MotionValue<number>;
  slideW: number;
  offset: number;
  total: number;
  onSelect: () => void;
  /** Every slide is cut to this height so swiping never changes the page height. */
  clampH: number;
  expanded: boolean;
  onExpand: (open: boolean) => void;
}) {
  const reduce = useReducedMotion();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const check = () => setTall(el.scrollHeight > clampH + 8);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el.firstElementChild ?? el);
    return () => ro.disconnect();
  }, [clampH]);
  const open = active && expanded;
  const center = offset - index * (slideW + GAP);
  const dist = useTransform(x, (v) => Math.min(1, Math.abs(v - center) / (slideW + GAP)));
  const scale = useTransform(dist, [0, 1], [1, reduce ? 1 : 0.9]);
  const opacity = useTransform(dist, [0, 1], [1, 0.42]);
  const rotate = useTransform(x, (v) => (reduce ? 0 : Math.max(-4, Math.min(4, ((v - center) / (slideW + GAP)) * 4))));
  return (
    <motion.div
      role="group"
      aria-roledescription="slide"
      aria-label={`${item.label}, ${index + 1} of ${total}`}
      style={{ width: slideW, scale, opacity, rotateY: rotate, transformPerspective: 1200 }}
      className="relative shrink-0 origin-center"
    >
      <div className="mb-2 flex items-center gap-2 px-1">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">{item.label}</span>
        <span className="h-px flex-1 bg-line" aria-hidden />
        {item.note && <span className="rounded-md bg-panel-3 px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-muted">{item.note}</span>}
      </div>
      <div
        ref={bodyRef}
        inert={!active}
        style={open ? undefined : { maxHeight: clampH }}
        className={cx("relative overflow-hidden transition-[filter,opacity] duration-300", item.muted && "opacity-55 grayscale")}
      >
        <div>{item.content}</div>
        {tall && !open && <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-bg-2 via-bg-2/80 to-transparent" />}
      </div>
      {tall && active && (
        <div className={cx("flex justify-center", open ? "mt-2" : "relative z-20 -mt-11")}>
          <button
            type="button"
            onClick={() => onExpand(!open)}
            aria-expanded={open}
            className="rounded-full border border-line-strong bg-panel px-4 py-1.5 text-[12.5px] font-semibold text-ink shadow-sm transition hover:bg-panel-3"
          >
            {open ? "Show less" : "Show all"}
          </button>
        </div>
      )}
      {!active && <button type="button" tabIndex={-1} aria-hidden onClick={onSelect} className="absolute inset-0 z-10 cursor-pointer" />}
    </motion.div>
  );
}

/**
 * Swipeable carousel of platform previews: drag with velocity-aware snapping, arrow buttons,
 * arrow keys, and a scrubber you can tap or drag across.
 */
export function PlatformCarousel({
  items,
  index: controlled,
  onIndexChange,
  className,
  label = "Platform previews",
}: {
  items: CarouselItem[];
  index?: number;
  onIndexChange?: (i: number) => void;
  className?: string;
  label?: string;
}) {
  const reduce = useReducedMotion();
  const uid = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [inner, setInner] = useState(0);
  const index = Math.max(0, Math.min(items.length - 1, controlled ?? inner));
  const x = useMotionValue(0);
  const dragged = useRef(false);
  const sectionRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [vh, setVh] = useState(() => (typeof window === "undefined" ? 800 : window.innerHeight));
  useEffect(() => {
    const onResize = () => setVh(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Room for a preview on this screen once the label, the controls and the bottom bar are counted.
  const clampH = Math.round(Math.min(620, Math.max(300, vh - 270)));

  /** Bring the carousel's top back into view, so each swipe starts at the top of the next preview. */
  const keepInView = useCallback(() => {
    const el = sectionRef.current;
    if (!el || typeof window === "undefined") return;
    const top = el.getBoundingClientRect().top;
    if (top < 0) el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, [reduce]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(el.getBoundingClientRect().width || 360);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const slideW = Math.max(200, Math.min(width - (width < 380 ? 28 : 44), 440));
  const offset = (width - slideW) / 2;
  const target = useCallback((i: number) => offset - i * (slideW + GAP), [offset, slideW]);

  const setIndex = useCallback(
    (i: number) => {
      const n = Math.max(0, Math.min(items.length - 1, i));
      if (n !== index) {
        buzz(6);
        setExpanded(false);
        window.requestAnimationFrame(keepInView);
      }
      setInner(n);
      onIndexChange?.(n);
      if (reduce) x.set(target(n));
      else void animate(x, target(n), SPRING);
    },
    [items.length, index, onIndexChange, reduce, target, x, keepInView],
  );

  // Follow external index changes with a spring; resizes and the first placement are instant.
  const lastIndex = useRef(index);
  useEffect(() => {
    const moved = lastIndex.current !== index;
    lastIndex.current = index;
    if (moved) setExpanded(false);
    if (reduce || !moved) x.set(target(index));
    else void animate(x, target(index), SPRING);
  }, [index, target, reduce, x]);

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const step = slideW + GAP;
    const projected = x.get() + info.velocity.x * 0.18;
    let next = Math.round((offset - projected) / step);
    if (next === index && Math.abs(info.offset.x) > step * 0.18) next = index + (info.offset.x < 0 ? 1 : -1);
    next = Math.max(index - 2, Math.min(index + 2, next));
    setIndex(next);
    window.setTimeout(() => (dragged.current = false), 0);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setIndex(index + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setIndex(index - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      setIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setIndex(items.length - 1);
    }
  };

  // Scrubber: press and drag along the dots to move through the slides.
  const scrubRef = useRef<HTMLDivElement>(null);
  const scrubbing = useRef(false);
  const scrubTo = (clientX: number) => {
    const el = scrubRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const i = Math.floor(((clientX - r.left) / Math.max(1, r.width)) * items.length);
    const n = Math.max(0, Math.min(items.length - 1, i));
    if (n !== index) setIndex(n);
  };
  const onScrubDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse") return; // mouse users click the buttons
    scrubbing.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    scrubTo(e.clientX);
  };
  const onScrubMove = (e: PointerEvent<HTMLDivElement>) => {
    if (scrubbing.current) scrubTo(e.clientX);
  };
  const onScrubUp = () => {
    scrubbing.current = false;
  };

  if (items.length === 0) return null;
  const minX = target(items.length - 1);
  const maxX = target(0);
  const cur = items[index];

  return (
    <section ref={sectionRef} aria-roledescription="carousel" aria-label={label} className={cx("relative scroll-mt-4", className)}>
      <div
        ref={wrapRef}
        tabIndex={0}
        onKeyDown={onKey}
        className="relative -mx-1 overflow-hidden rounded-[28px] px-1 py-2 focus-visible:outline-offset-4"
        aria-label={`${label}. Use the arrow keys to move between platforms.`}
      >
        <motion.div
          drag="x"
          dragConstraints={{ left: minX, right: maxX }}
          dragElastic={0.14}
          dragMomentum={false}
          onDragStart={() => (dragged.current = true)}
          onDragEnd={onDragEnd}
          onClickCapture={(e) => {
            if (dragged.current) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          style={{ x, gap: GAP }}
          className="flex cursor-grab touch-pan-y items-center active:cursor-grabbing"
        >
          {items.map((it, i) => (
            <Slide
              key={it.id}
              item={it}
              index={i}
              active={i === index}
              x={x}
              slideW={slideW}
              offset={offset}
              total={items.length}
              onSelect={() => setIndex(i)}
              clampH={clampH}
              expanded={expanded}
              onExpand={(o) => {
                setExpanded(o);
                if (!o) window.requestAnimationFrame(keepInView);
              }}
            />
          ))}
        </motion.div>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <motion.button
          type="button"
          whileTap={{ scale: 0.92 }}
          onClick={() => setIndex(index - 1)}
          disabled={index === 0}
          aria-label="Previous platform"
          className="flex size-10 shrink-0 items-center justify-center rounded-full border border-line-strong bg-panel text-ink transition hover:bg-panel-3 disabled:opacity-30"
        >
          <ArrowLeft className="size-4" />
        </motion.button>

        <div
          ref={scrubRef}
          onPointerDown={onScrubDown}
          onPointerMove={onScrubMove}
          onPointerUp={onScrubUp}
          onPointerCancel={onScrubUp}
          className="relative flex min-w-0 flex-1 touch-none items-center justify-between rounded-full border border-line bg-panel-2 p-1"
          role="tablist"
          aria-label="Choose a platform"
        >
          {items.map((it, i) => {
            const on = i === index;
            return (
              <button
                key={it.id}
                type="button"
                role="tab"
                aria-selected={on}
                aria-label={it.label}
                onClick={() => setIndex(i)}
                className={cx("relative z-0 flex h-8 min-w-0 flex-1 items-center justify-center rounded-full text-[11.5px] font-bold tracking-wide transition-colors", on ? "text-accent-ink" : "text-muted hover:text-ink")}
              >
                {on && (
                  <motion.span
                    layoutId={`${uid}-dot`}
                    className="absolute inset-0 -z-10 rounded-full bg-accent"
                    transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }}
                  />
                )}
                <span className={cx("inline-flex size-4 items-center justify-center", it.muted && !on && "opacity-45")}>
                  <BrandIcon id={it.id} className="size-full" />
                </span>
                <span className="sr-only">{on ? ", current" : ""}</span>
              </button>
            );
          })}
        </div>

        <motion.button
          type="button"
          whileTap={{ scale: 0.92 }}
          onClick={() => setIndex(index + 1)}
          disabled={index === items.length - 1}
          aria-label="Next platform"
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ink text-bg transition hover:opacity-90 disabled:opacity-30"
        >
          <ArrowRight className="size-4" />
        </motion.button>
      </div>
      <p className="sr-only" aria-live="polite">
        {cur ? `Showing ${cur.label}, ${index + 1} of ${items.length}` : ""}
      </p>
    </section>
  );
}
