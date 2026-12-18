/** App-like behaviour around the pages: update prompt, install hint, notification taps, icon badge. */
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowDownToLine, RefreshCw, Smartphone, WifiOff, X } from "lucide-react";
import { api, isDemo } from "../api/client";
import { applyUpdate, isStandalone, listenToWorker, promptInstall, setBadge, swCapable, usePwa } from "../lib/pwa";
import { APK_URL, checkShellUpdate, inAndroidApp, skipShell, type ShellVersion } from "../lib/appShell";
import { reconnectUrl, useServerReach } from "../lib/serverReach";
import { useMedia } from "../lib/layout";
import { cx } from "./ui";

const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

/** Floats above the tab bar on phones, bottom right elsewhere. */
const FLOAT = "fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5.75rem)] z-[75] mx-auto max-w-md fold:inset-x-auto fold:bottom-6 fold:right-6 fold:mx-0";

/** "New version ready, tap to reload". */
export function UpdateBanner() {
  const { updateReady } = usePwa();
  const reduce = useReducedMotion();
  return (
    <AnimatePresence>
      {updateReady && (
        <motion.button
          type="button"
          onClick={applyUpdate}
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0 }}
          transition={SPRING}
          whileTap={{ scale: 0.97 }}
          className={cx(FLOAT, "flex items-center gap-3 rounded-full bg-ink py-2 pl-2 pr-4 text-left text-bg shadow-card")}
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-hi text-hi-ink">
            <RefreshCw className="size-4" strokeWidth={2.4} />
          </span>
          <span className="text-[13.5px] font-semibold">New version ready, tap to reload</span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}

/**
 * Inside the Android app: a newer app shell is on the server. Tapping downloads it and Android asks to install
 * it over the old one (same signing key, so nothing is lost). Screens update without this; it only appears
 * when the app's icon, name or full screen setup changed.
 */
export function AppUpdateBanner() {
  const { updateReady } = usePwa();
  const reduce = useReducedMotion();
  const [update, setUpdate] = useState<ShellVersion | null>(null);
  useEffect(() => {
    if (isDemo()) return;
    let alive = true;
    const check = () => void checkShellUpdate().then((u) => alive && setUpdate(u));
    check();
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const show = Boolean(update) && !updateReady;
  return (
    <AnimatePresence>
      {show && update && (
        <motion.div
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0 }}
          transition={SPRING}
          className={cx(FLOAT, "flex items-center gap-2 rounded-full bg-ink py-2 pl-2 pr-2 text-bg shadow-card")}
        >
          <a href={APK_URL} download="postroom.apk" className="flex min-w-0 flex-1 items-center gap-3 text-left">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-hi text-hi-ink">
              <Smartphone className="size-4" strokeWidth={2.4} />
            </span>
            <span className="min-w-0 text-[13.5px] font-semibold leading-tight">
              New app version {update.versionName}, tap to install
            </span>
          </a>
          <button
            type="button"
            aria-label="Not now"
            onClick={() => {
              skipShell(update.versionCode);
              setUpdate(null);
            }}
            className="flex size-9 shrink-0 items-center justify-center rounded-full text-bg/70 hover:text-bg"
          >
            <X className="size-4" />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * The server stopped answering (usually Tailscale is off). In the Android app, Reconnect opens the app's own
 * connect screen, which turns Tailscale on and comes back here. It hides itself once the server answers.
 */
export function ServerBanner() {
  const reduce = useReducedMotion();
  const { pathname, search } = useLocation();
  const { state, checking, retry } = useServerReach(!isDemo());
  const app = inAndroidApp();
  return (
    <AnimatePresence>
      {state === "lost" && (
        <motion.div
          role="status"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={SPRING}
          className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-[80] mx-auto flex max-w-md items-center gap-3 rounded-[22px] bg-ink py-2.5 pl-3 pr-2 text-bg shadow-card"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-bg/10">
            <WifiOff className="size-4" strokeWidth={2.4} />
          </span>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block text-[13.5px] font-semibold">Can't reach your server</span>
            <span className="block text-[12px] text-bg/70">
              {checking ? "Checking again" : app ? "Tailscale may be off" : "Check that Tailscale is on"}
            </span>
          </span>
          {app ? (
            <a
              href={reconnectUrl(pathname + search)}
              className="shrink-0 rounded-full bg-hi px-4 py-2 text-[13px] font-bold text-hi-ink"
            >
              Reconnect
            </a>
          ) : (
            <button type="button" onClick={retry} className="shrink-0 rounded-full bg-hi px-4 py-2 text-[13px] font-bold text-hi-ink">
              Try again
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const HINT_KEY = "postroom-install-hint";

function hintDismissed(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === "done";
  } catch {
    return true;
  }
}

/** One gentle hint on a phone browser tab: install Postroom as an app. Shown once, on Today. */
export function InstallHint() {
  const { installEvent, installed } = usePwa();
  const phone = useMedia("(max-width: 599.98px)");
  const loc = useLocation();
  const reduce = useReducedMotion();
  const [ready, setReady] = useState(false);
  const [gone, setGone] = useState(hintDismissed);
  useEffect(() => {
    const t = window.setTimeout(() => setReady(true), 4000);
    return () => window.clearTimeout(t);
  }, []);
  const android = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
  const show = ready && !gone && phone && !installed && !isStandalone() && swCapable() && loc.pathname === "/" && (installEvent !== null || android);

  function done() {
    setGone(true);
    try {
      localStorage.setItem(HINT_KEY, "done");
    } catch {
      /* private mode */
    }
  }

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          role="dialog"
          aria-label="Install Postroom"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: reduce ? 0 : 30 }}
          transition={SPRING}
          className={cx(FLOAT, "rounded-[24px] border border-line bg-panel p-3.5 shadow-card")}
        >
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-accent font-display text-[20px] font-black text-accent-ink">P</span>
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-semibold text-ink">Put Postroom on your home screen</div>
              <p className="mt-0.5 text-[12.5px] leading-snug text-muted">
                It opens full screen like an app and can show notifications.
                {!installEvent && " In Chrome, open the menu and choose Add to home screen."}
              </p>
            </div>
            <button type="button" onClick={done} aria-label="Not now" className="-mr-1 -mt-1 rounded-full p-1.5 text-muted hover:text-ink">
              <X className="size-4" />
            </button>
          </div>
          {installEvent && (
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={done} className="rounded-full px-3.5 py-2 text-[13px] font-semibold text-muted hover:text-ink">
                Not now
              </button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={() => {
                  void promptInstall().finally(done);
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-[13px] font-semibold text-accent-ink"
              >
                <ArrowDownToLine className="size-4" /> Install
              </motion.button>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Taps on notifications open the right screen in place; a push refreshes the data on screen. */
export function WorkerBridge() {
  const nav = useNavigate();
  const qc = useQueryClient();
  useEffect(
    () =>
      listenToWorker({
        navigate: (url) => nav(url),
        pushed: () => {
          void qc.invalidateQueries({ queryKey: ["dashboard"] });
          void qc.invalidateQueries({ queryKey: ["queue"] });
          void qc.invalidateQueries({ queryKey: ["post"] });
          void qc.invalidateQueries({ queryKey: ["newsletters"] });
        },
      }),
    [nav, qc],
  );
  return null;
}

/** The number on the app icon: posts waiting for review plus stories on today's shortlist. */
export function BadgeSync() {
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard, staleTime: 30_000, enabled: !isDemo() });
  const n = dash.data ? dash.data.today.inReview.filter((p) => p.status === "in_review").length + dash.data.today.shortlist.length : null;
  useEffect(() => {
    if (n !== null) setBadge(n);
  }, [n]);
  return null;
}

/** True while the on-screen keyboard is up (the layout shrinks with interactive-widget=resizes-content). */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const full = { h: window.innerHeight };
    const check = () => {
      const el = document.activeElement as HTMLElement | null;
      const editing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      const vv = window.visualViewport?.height ?? window.innerHeight;
      const h = Math.min(window.innerHeight, vv);
      if (!editing) full.h = window.innerHeight;
      setOpen(editing && h < full.h * 0.78);
    };
    const onRotate = () => {
      full.h = window.innerHeight;
      check();
    };
    window.addEventListener("resize", check);
    window.visualViewport?.addEventListener("resize", check);
    window.addEventListener("orientationchange", onRotate);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    return () => {
      window.removeEventListener("resize", check);
      window.visualViewport?.removeEventListener("resize", check);
      window.removeEventListener("orientationchange", onRotate);
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", check);
    };
  }, []);
  return open;
}
