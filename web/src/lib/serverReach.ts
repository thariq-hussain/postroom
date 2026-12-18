/**
 * Is the server reachable from this phone or browser? Postroom runs on your own server and is often reached
 * through Tailscale when away from home, so a lost connection usually means Tailscale is off.
 *
 * Inside the Android app, "Reconnect" hands over to the app's own connect screen (postroom://connect),
 * which turns Tailscale on and comes back to the same page. A web page can't start Tailscale by itself.
 */
import { useEffect, useRef, useState } from "react";
import { inAndroidApp } from "./appShell";

export const ANDROID_PACKAGE = "com.example.postroom";

/** A path inside Postroom that is safe to send back to the app (no other site, no scheme). */
export function safePath(path: string): string {
  return /^\/(?!\/)[^\s\\]*$/.test(path) ? path : "/";
}

/** The Android intent link that opens the app's connect screen and returns to `path`. */
export function reconnectUrl(path: string, pkg: string = ANDROID_PACKAGE): string {
  return `intent://connect?path=${encodeURIComponent(safePath(path))}#Intent;scheme=postroom;package=${pkg};end`;
}

export async function serverAnswers(fetchFn: typeof fetch = fetch, timeoutMs = 4000): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn("/api/health", { cache: "no-store", signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/**
 * "ok" while the server answers, "lost" after two misses in a row (one miss is often just a slow network).
 * Checks every 20 s while the page is visible, at once when it comes back into view or the phone goes
 * back online, and every 4 s while lost, so the banner goes away by itself.
 */
export function useServerReach(enabled = true): { state: "ok" | "lost"; retry: () => void; checking: boolean } {
  const [state, setState] = useState<"ok" | "lost">("ok");
  const [checking, setChecking] = useState(false);
  const misses = useRef(0);
  const run = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Coming back to the app with the server gone is the common case away from home, so say so on the first miss.
    const check = async (fast = false) => {
      if (timer) clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      setChecking(true);
      const ok = await serverAnswers();
      if (!alive) return;
      setChecking(false);
      misses.current = ok ? 0 : misses.current + 1;
      const next = ok ? "ok" : misses.current >= (fast ? 1 : 2) ? "lost" : "ok";
      setState(next);
      timer = setTimeout(() => void check(), ok ? 20_000 : 4_000);
    };
    run.current = () => void check();
    const onVisible = () => document.visibilityState === "visible" && void check(true);
    const onOffline = () => {
      misses.current = 2;
      setState("lost");
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener("offline", onOffline);
    void check();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("offline", onOffline);
    };
  }, [enabled]);

  return { state, checking, retry: () => run.current() };
}

export { inAndroidApp };
