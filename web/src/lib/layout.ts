/**
 * Window classes, matching Android's: compact (phone, Fold cover screen), medium (Fold inner
 * screen, small tablets, phones in landscape) and expanded (desktop). The same numbers are the
 * Tailwind breakpoints `fold` (600px) and `lg` (1024px) in index.css.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export const FOLD_MIN = 600;
export const DESK_MIN = 1024;

/** Two panes side by side: the inner screen of the Fold, or any device folded like a book. */
export const TWO_PANE_QUERY = `(min-width: ${FOLD_MIN}px) and (max-width: ${DESK_MIN - 0.02}px), (horizontal-viewport-segments: 2)`;

function matches(q: string): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(q).matches;
}

export function useMedia(query: string): boolean {
  const [v, setV] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(query);
    const on = () => setV(m.matches);
    on();
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, [query]);
  return v;
}

export function useTwoPane(): boolean {
  return useMedia(TWO_PANE_QUERY);
}

export type WindowClass = "compact" | "medium" | "expanded";

export function windowClass(width: number): WindowClass {
  return width < FOLD_MIN ? "compact" : width < DESK_MIN ? "medium" : "expanded";
}

/**
 * Keeps what you were reading in view when the window class changes (folding or unfolding the
 * phone). The browser keeps the scroll offset in pixels, but the content reflows, so this
 * remembers the element near the top of the screen and brings it back to the same height.
 */
export function useScrollAnchorOnResize(): void {
  const anchor = useRef<{ el: Element; top: number } | null>(null);
  const cls = useRef<WindowClass | null>(null);

  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    cls.current = windowClass(window.innerWidth);
    let frame = 0;
    const remember = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // The width already changed and the resize handler has not run yet: keep the old anchor.
        if (windowClass(window.innerWidth) !== cls.current) return;
        if (window.scrollY < 40) {
          anchor.current = null;
          return;
        }
        const x = Math.round(window.innerWidth / 2);
        const el = document.elementFromPoint(x, 140);
        const target = el?.closest("[data-anchor], section, li, article, h2") ?? el;
        anchor.current = target ? { el: target, top: target.getBoundingClientRect().top } : null;
      });
    };
    const onResize = () => {
      const next = windowClass(window.innerWidth);
      if (next === cls.current) return;
      cls.current = next;
      const a = anchor.current;
      if (!a || !a.el.isConnected) return;
      // Wait for the new layout (and the first frame of the pane animation) before measuring.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!a.el.isConnected) return;
          window.scrollBy({ top: a.el.getBoundingClientRect().top - a.top, behavior: "instant" as ScrollBehavior });
        }),
      );
    };
    remember();
    window.addEventListener("scroll", remember, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", remember);
      window.removeEventListener("resize", onResize);
    };
  }, []);
}
