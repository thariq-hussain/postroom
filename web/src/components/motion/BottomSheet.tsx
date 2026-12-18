import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from "motion/react";
import { X } from "lucide-react";

function useIsDesktop(): boolean {
  const q = "(min-width: 768px)";
  const [v, setV] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(q).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(q);
    const on = () => setV(m.matches);
    on();
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return v;
}

const FOCUSABLE = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * A sheet that slides up from the bottom on phones (grab handle, drag down to dismiss)
 * and a centred dialog with a spring scale on desktop. Backdrop tap and Escape close it.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const desktop = useIsDesktop();
  const reduce = useReducedMotion();
  const drag = useDragControls();
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      }
      if (e.key === "Tab" && panel.current) {
        const els = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (els.length === 0) return;
        const first = els[0]!;
        const last = els[els.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    const t = window.setTimeout(() => {
      const body = panel.current?.querySelector<HTMLElement>("[data-sheet-body]");
      const target = body?.querySelector<HTMLElement>("input, textarea, select") ?? panel.current?.querySelector<HTMLElement>(FOCUSABLE);
      (target ?? panel.current)?.focus({ preventScroll: true });
    }, 30);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(t);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.({ preventScroll: true });
    };
  }, [open]);

  function onDragEnd(_: unknown, info: PanInfo) {
    if (info.offset.y > 110 || info.velocity.y > 650) onClose();
  }

  const phoneMotion = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { y: "100%" }, animate: { y: 0 }, exit: { y: "100%" } };
  const deskMotion = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { opacity: 0, scale: 0.92, y: 16 }, animate: { opacity: 1, scale: 1, y: 0 }, exit: { opacity: 0, scale: 0.96, y: 8 } };

  const content = (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center md:items-center md:p-6">
          <motion.div
            key="backdrop"
            aria-hidden
            className="absolute inset-0 bg-ink/45 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />
          <motion.div
            key="panel"
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            tabIndex={-1}
            {...(desktop ? deskMotion : phoneMotion)}
            transition={desktop ? { type: "spring", stiffness: 420, damping: 32 } : { type: "spring", stiffness: 380, damping: 38 }}
            drag={desktop || reduce ? false : "y"}
            dragListener={false}
            dragControls={drag}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.04, bottom: 0.7 }}
            onDragEnd={onDragEnd}
            className={
              desktop
                ? "relative flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-[28px] border border-line bg-panel shadow-card focus:outline-none"
                : "relative flex max-h-[90dvh] w-full max-w-[640px] flex-col overflow-hidden rounded-t-[28px] border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] shadow-card focus:outline-none"
            }
          >
            <div
              className={desktop ? "px-6 pt-5" : "cursor-grab touch-none px-5 pt-2.5 active:cursor-grabbing"}
              onPointerDown={(e) => {
                if (!desktop && !(e.target as HTMLElement).closest("button")) drag.start(e);
              }}
            >
              {!desktop && <div aria-hidden className="mx-auto mb-3 h-1.5 w-11 rounded-full bg-line-strong" />}
              <div className="flex items-start justify-between gap-3 pb-3">
                <div id={titleId} className="min-w-0 font-display text-[24px] font-black uppercase leading-[0.95] tracking-[-0.03em] text-ink" style={{ fontVariationSettings: '"wdth" 75' }}>
                  {title}
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close"
                  className="-mr-1 inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-line text-ink-2 transition hover:border-ink hover:text-ink"
                >
                  <X className="size-4" />
                </button>
              </div>
              <div aria-hidden className="h-px bg-line" />
            </div>
            <div data-sheet-body className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 text-[14px] text-ink-2 md:px-6">
              {children}
            </div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3.5 md:px-6">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  if (typeof document === "undefined") return null;
  return createPortal(content, document.body);
}
