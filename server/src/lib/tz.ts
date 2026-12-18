/**
 * The app's time zone: the IANA zone in the TZ environment variable (for example "America/New_York"),
 * or "UTC" when TZ is unset or not a zone this runtime knows. Schedules, "today", posting hours and
 * quiet hours all work in this zone. Read it at use time so a changed TZ (tests) is picked up.
 */

const DEFAULT_TZ = "UTC";

let lastRaw: string | undefined;
let lastZone = DEFAULT_TZ;

/** True when `tz` is an IANA zone (or "UTC") that Intl accepts. */
export function isValidTz(tz: string | undefined | null): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** The configured time zone (process.env.TZ when valid, else "UTC"). */
export function appTz(): string {
  const raw = process.env.TZ?.trim();
  if (raw === lastRaw) return lastZone;
  lastRaw = raw;
  // POSIX-style values like ":/etc/localtime" are not IANA ids: fall back to UTC.
  lastZone = isValidTz(raw) ? raw : DEFAULT_TZ;
  return lastZone;
}
