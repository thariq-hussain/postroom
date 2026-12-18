/**
 * The Android app is a thin shell around this site, so the screens update on their own whenever the server
 * runs a new version. The shell itself (icon, name, full screen setup) only changes now and then. When it
 * does, CI builds a new APK into the image and this module offers it: the app opens with
 * `?source=twa&shell=<versionCode>`, and /app/version.json says which shell the server has.
 *
 * Android only lets an app be replaced after the person taps Install, so this is a one-tap update, not a
 * silent one.
 */
const TWA_KEY = "postroom-twa";
const SHELL_KEY = "postroom-shell";
const SKIP_KEY = "postroom-shell-skip";
const NOTIFY_KEY = "postroom-android-notify";
/** Set for this tab only, when the Android app opened it (unlike TWA_KEY, which a browser tab on the same address also sees). */
const LAUNCH_KEY = "postroom-app-launch";

export type ShellVersion = { versionCode: number; versionName: string };

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: nothing to remember */
  }
}

/** Remember that this page runs inside the Android app, and which shell version, from the start address. */
export function noteShellFromUrl(search: string = typeof window === "undefined" ? "" : window.location.search): void {
  const q = new URLSearchParams(search);
  const source = q.get("source");
  const shell = q.get("shell");
  if (source === "twa" || (source === "shortcut" && shell) || (typeof document !== "undefined" && document.referrer.startsWith("android-app://"))) {
    write(TWA_KEY, "1");
    try {
      sessionStorage.setItem(LAUNCH_KEY, "1");
    } catch {
      /* private mode */
    }
  }
  if (shell && /^\d{1,6}$/.test(shell)) write(SHELL_KEY, shell);
  // From shell 104: whether Android lets the app show notifications, as the app saw it at launch.
  const notif = q.get("notif");
  if (notif === "on" || notif === "off") write(NOTIFY_KEY, notif);
}

/** Whether Android allows the Postroom app's notifications (true/false), or null when the app didn't say. */
export function androidNotifyAllowed(): boolean | null {
  const v = read(NOTIFY_KEY);
  return v === "on" ? true : v === "off" ? false : null;
}

/** This tab was opened by the Postroom Android app, not by Chrome. */
export function launchedFromApp(): boolean {
  try {
    if (sessionStorage.getItem(LAUNCH_KEY) === "1") return true;
  } catch {
    /* private mode */
  }
  return typeof document !== "undefined" && document.referrer.startsWith("android-app://");
}

export function inAndroidApp(): boolean {
  return read(TWA_KEY) === "1";
}

/** The installed shell version; the first builds did not report one, so they count as 0. */
export function installedShell(): number {
  const v = Number(read(SHELL_KEY));
  return Number.isFinite(v) ? v : 0;
}

/** The newer shell the server offers, or null when there is none, it was skipped, or this is not the app. */
export function pickUpdate(latest: unknown, installed: number, skipped: number): ShellVersion | null {
  if (!latest || typeof latest !== "object") return null;
  const l = latest as Partial<ShellVersion>;
  if (typeof l.versionCode !== "number" || !Number.isFinite(l.versionCode)) return null;
  if (l.versionCode <= installed || l.versionCode <= skipped) return null;
  return { versionCode: l.versionCode, versionName: typeof l.versionName === "string" ? l.versionName : String(l.versionCode) };
}

export async function checkShellUpdate(fetchFn: typeof fetch = fetch): Promise<ShellVersion | null> {
  if (!inAndroidApp()) return null;
  try {
    const res = await fetchFn("/app/version.json", { cache: "no-store" });
    if (!res.ok) return null;
    return pickUpdate(await res.json(), installedShell(), Number(read(SKIP_KEY)) || 0);
  } catch {
    return null;
  }
}

export function skipShell(versionCode: number): void {
  write(SKIP_KEY, String(versionCode));
}

export const APK_URL = "/app/postroom.apk";
