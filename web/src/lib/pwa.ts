/**
 * Installable app support: service worker registration and updates, the install prompt,
 * Web Push subscription, the app icon badge and the optional immersive (full screen) mode.
 *
 * Everything here is feature detected. In demo builds, in the sandboxed preview frame, over plain
 * http and in tests none of it runs, and the UI hides the controls instead of failing.
 */
import { useSyncExternalStore } from "react";
import { api, isDemo } from "../api/client";
import { androidNotifyAllowed, inAndroidApp, launchedFromApp } from "./appShell";

// ------------------------------------------------------------------ detection

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

function inFrame(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/** True when this build and page may use a service worker at all. */
export function swCapable(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!import.meta.env.PROD || isDemo() || import.meta.env.VITE_ROUTER === "memory") return false;
  if (inFrame() || !window.isSecureContext) return false;
  return "serviceWorker" in navigator;
}

export function pushCapable(): boolean {
  return swCapable() && "PushManager" in window && "Notification" in window;
}

/** Running as an installed app (home screen icon or the Android app), not a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const mm = (q: string) => (typeof window.matchMedia === "function" ? window.matchMedia(q).matches : false);
  return mm("(display-mode: standalone)") || mm("(display-mode: fullscreen)") || mm("(display-mode: minimal-ui)") || (navigator as { standalone?: boolean }).standalone === true;
}

/** Why install or push is not offered here, in plain words (or null when it is). */
export function unavailableReason(): string | null {
  if (typeof window === "undefined") return "Not in a browser.";
  if (isDemo() || import.meta.env.VITE_ROUTER === "memory") return "The demo can't be installed and sends no notifications.";
  if (!import.meta.env.PROD) return "Install and notifications work in the built app, not the dev server.";
  if (inFrame()) return "Open Postroom in its own tab to install it.";
  if (!window.isSecureContext) return "Install and notifications need HTTPS. Open Postroom at its https:// address (see docs/MOBILE.md).";
  if (!("serviceWorker" in navigator)) return "This browser can't install web apps.";
  return null;
}

// ------------------------------------------------------------------ store

type State = {
  installEvent: InstallPromptEvent | null;
  installed: boolean;
  updateReady: boolean;
  registration: ServiceWorkerRegistration | null;
};

let state: State = { installEvent: null, installed: false, updateReady: false, registration: null };
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function usePwa(): State {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

// ------------------------------------------------------------------ boot

let started = false;

/** Call once at startup, before React renders, so the install prompt is not missed. */
export function startPwa(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  set({ installed: isStandalone() });
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    set({ installEvent: e as InstallPromptEvent });
  });
  window.addEventListener("appinstalled", () => set({ installEvent: null, installed: true }));
  armImmersive();
  if (!swCapable()) return;
  const go = () => void registerWorker();
  if (document.readyState === "complete") go();
  else window.addEventListener("load", go, { once: true });
}

async function registerWorker(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    set({ registration: reg });
    const markWaiting = () => {
      if (reg.waiting && navigator.serviceWorker.controller) set({ updateReady: true });
    };
    markWaiting();
    reg.addEventListener("updatefound", () => {
      const next = reg.installing;
      next?.addEventListener("statechange", () => {
        if (next.state === "installed") markWaiting();
      });
    });
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading || !state.updateReady) return;
      reloading = true;
      window.location.reload();
    });
    // Look for a new version when the app comes back to the front, and every 30 minutes.
    const check = () => void reg.update().catch(() => undefined);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check();
    });
    window.setInterval(check, 30 * 60_000);
  } catch {
    /* no service worker: the app still works as a normal page */
  }
}

/** "New version ready, tap to reload". */
export function applyUpdate(): void {
  const waiting = state.registration?.waiting;
  if (waiting) waiting.postMessage({ type: "SKIP_WAITING" });
  else window.location.reload();
}

export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const ev = state.installEvent;
  if (!ev) return "unavailable";
  await ev.prompt();
  const choice = await ev.userChoice.catch(() => ({ outcome: "dismissed" as const }));
  set({ installEvent: null, installed: choice.outcome === "accepted" || state.installed });
  return choice.outcome;
}

// ------------------------------------------------------------------ messages from the worker

/** Routes taps on notifications to the right screen and refreshes data when a push arrives. */
export function listenToWorker(handlers: { navigate: (url: string) => void; pushed: (type: string | undefined) => void }): () => void {
  if (!swCapable()) return () => undefined;
  const onMessage = (e: MessageEvent) => {
    const d = (e.data ?? {}) as { type?: string; url?: string; payload?: { type?: string } };
    if (d.type === "NAVIGATE" && typeof d.url === "string" && d.url.startsWith("/")) handlers.navigate(d.url);
    if (d.type === "PUSH") handlers.pushed(d.payload?.type);
  };
  navigator.serviceWorker.addEventListener("message", onMessage);
  return () => navigator.serviceWorker.removeEventListener("message", onMessage);
}

/** Tell the worker to forget saved API answers (after signing out). */
export function clearOfflineData(): void {
  if (!swCapable()) return;
  navigator.serviceWorker.controller?.postMessage({ type: "CLEAR_API_CACHE" });
}

// ------------------------------------------------------------------ badge

let lastBadge = -1;

/** Number on the app icon (installed app only, where the launcher supports it). */
export function setBadge(count: number): void {
  if (count === lastBadge || typeof navigator === "undefined") return;
  lastBadge = count;
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try {
    if (count > 0) void nav.setAppBadge?.(count)?.catch(() => undefined);
    else void nav.clearAppBadge?.()?.catch(() => undefined);
  } catch {
    /* not supported */
  }
}

// ------------------------------------------------------------------ push

export type PushState = "unsupported" | "denied" | "off" | "on";

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function readyRegistration(): Promise<ServiceWorkerRegistration> {
  if (!swCapable()) throw new Error(unavailableReason() ?? "Not available here.");
  return state.registration ?? (await navigator.serviceWorker.ready);
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushCapable()) return null;
  try {
    const reg = await readyRegistration();
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function pushState(): Promise<PushState> {
  if (!pushCapable()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return (await currentSubscription()) ? "on" : "off";
}

/** How to clear a block that Chrome keeps for this address. A page can't ask again once it is blocked. */
export function chromeUnblockSteps(host: string): string {
  return `In Chrome, open the menu (three dots) > Settings > Site settings > Notifications, tap ${host} under Blocked and choose Allow. Then close Postroom and open it again from its icon.`;
}

/**
 * Why notifications are not on, in plain words, for the Android app where the reason is not obvious
 * (null when there is nothing more to say than the switch itself).
 */
export function pushHint(
  state: PushState,
  env: { app: boolean; standalone: boolean; android: boolean | null; host?: string } = {
    app: inAndroidApp(),
    standalone: isStandalone(),
    android: androidNotifyAllowed(),
  },
): string | null {
  if (state === "on" || state === "unsupported" || !env.app) return null;
  const host = env.host ?? (typeof location === "undefined" ? "Postroom's address" : location.host);
  if (env.android === false) return "Android has Postroom's notifications turned off. Turn them on in Android Settings > Apps > Postroom > Notifications, then open Postroom again.";
  if (!env.standalone)
    return "Postroom opened before it could reach your server, so Chrome is treating it like a web page and holds notifications back. Close Postroom, check Tailscale is on, and open it again from its icon.";
  if (state === "denied") {
    const lead =
      env.android === true
        ? "Android allows Postroom's notifications, but Chrome still has them blocked for this address, and the switch can't undo that."
        : "Chrome has notifications blocked for this address, and the switch can't undo that.";
    return `${lead} ${chromeUnblockSteps(host)}`;
  }
  return null;
}

/** What to do when notifications are blocked here, in the app or in a browser tab. */
export function blockedText(): string {
  return (
    pushHint("denied") ??
    `Notifications are blocked for ${typeof location === "undefined" ? "Postroom" : location.host}. Open the site settings (the icon left of the address) > Notifications > Allow, then reload.`
  );
}

/**
 * A browser tab on an Android phone, not the Postroom app. Notifications signed up for here show as Chrome's,
 * labelled with the address (and arrive twice once the app signs up too), so on Android they come through the app only.
 */
export function androidBrowserTab(env: { android: boolean; app: boolean; standalone: boolean } = {
  android: typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent),
  app: launchedFromApp(),
  standalone: isStandalone(),
}): boolean {
  return env.android && !(env.app && env.standalone);
}

export const ANDROID_TAB_PUSH_TEXT = "On this phone, notifications come through the Postroom app, so they show its icon and not Chrome's. Open Postroom from its icon and turn them on there.";

/** Ask for permission (needs a tap), subscribe this browser and register it with the server. */
export async function enablePush(deviceName?: string): Promise<number> {
  if (!pushCapable()) throw new Error(unavailableReason() ?? "This browser can't show notifications.");
  if (androidBrowserTab()) throw new Error(ANDROID_TAB_PUSH_TEXT);
  // Once blocked, asking again returns "denied" without showing anything, so say how to clear it instead.
  if (Notification.permission === "denied") throw new Error(blockedText());
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(permission === "denied" ? blockedText() : "Notifications were not allowed.");
  }
  const reg = await readyRegistration();
  const { publicKey } = await api.pushKey();
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const device = await api.pushSubscribe(sub.toJSON(), deviceName);
  return device.id;
}

const PUSH_OFF_KEY = "postroom-push-off";
export const PUSH_DEVICE_KEY = "postroom-push-device";

function remember(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

/** True when the person turned notifications off on this device, so nothing turns them back on by itself. */
export function pushTurnedOff(): boolean {
  try {
    return localStorage.getItem(PUSH_OFF_KEY) === "1";
  } catch {
    return false;
  }
}

/** Turn notifications on for this device after a tap, and remember the device. */
export async function turnOnPush(deviceName?: string): Promise<number> {
  const id = await enablePush(deviceName ?? (inAndroidApp() && launchedFromApp() ? "Postroom app (Android)" : undefined));
  remember(PUSH_DEVICE_KEY, String(id));
  remember(PUSH_OFF_KEY, null);
  return id;
}

let synced = false;
/**
 * Keep this device registered without a prompt. When Android already allows Postroom's notifications but the
 * browser lost its subscription, or the server lost the device (a new database, a reinstall, a changed key),
 * subscribe again quietly. Never asks for permission: that needs the person's tap.
 */
export async function syncPush(): Promise<"synced" | "skipped"> {
  if (synced || isDemo() || !pushCapable() || pushTurnedOff()) return "skipped";
  // A Chrome tab on the phone never signs itself back up: that is how the Chrome copies came back.
  if (androidBrowserTab()) return "skipped";
  if (Notification.permission !== "granted") return "skipped";
  synced = true;
  try {
    await turnOnPush();
    return "synced";
  } catch {
    synced = false;
    return "skipped";
  }
}

export async function disablePush(): Promise<void> {
  remember(PUSH_OFF_KEY, "1");
  remember(PUSH_DEVICE_KEY, null);
  const sub = await currentSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => undefined);
  await api.pushUnsubscribe(endpoint).catch(() => undefined);
}

// ------------------------------------------------------------------ immersive mode

const IMMERSIVE_KEY = "postroom-immersive";

export function immersivePreferred(): boolean {
  try {
    return localStorage.getItem(IMMERSIVE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The web full screen switch, for the installed web app only. Inside the Android app the shell itself runs
 * full screen (display "fullscreen" in the APK), so asking Chrome for full screen there only makes Chrome
 * show its "swipe to exit full screen" message each time the app comes back.
 */
export function immersiveCapable(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof document.documentElement.requestFullscreen === "function" &&
    !isDemo() &&
    !inAndroidApp()
  );
}

export function setImmersive(on: boolean): void {
  try {
    if (on) localStorage.setItem(IMMERSIVE_KEY, "1");
    else localStorage.removeItem(IMMERSIVE_KEY);
  } catch {
    /* private mode */
  }
  if (on) void enterFullscreen();
  else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
}

async function enterFullscreen(): Promise<void> {
  if (!immersiveCapable() || document.fullscreenElement) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    /* needs a tap; armImmersive retries on the next one */
  }
}

/** Browsers only allow full screen after a tap, so the first tap after opening the app enters it. */
function armImmersive(): void {
  if (typeof document === "undefined") return;
  const arm = () => {
    if (!immersivePreferred() || !isStandalone() || !immersiveCapable()) return;
    window.addEventListener("pointerup", () => void enterFullscreen(), { once: true, capture: true });
  };
  arm();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") arm();
  });
}
