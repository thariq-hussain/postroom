/**
 * The time zone every date and time in the app is shown in. It starts as the browser's zone and is set to the
 * server's zone (TZ, reported by GET /api/health) when the app boots, so scheduled times match what the server does.
 */
function browserTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** True when `tz` is a time zone this browser knows (an IANA id such as "Europe/London", or "UTC"). */
export function isValidTz(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

let currentTz = browserTz();

/** The zone the app shows times in. */
export function appTz(): string {
  return currentTz;
}

/** Use `tz` for every date and time from now on. Ignores unknown zones. Returns true when the zone changed. */
export function setAppTz(tz: unknown): boolean {
  if (!isValidTz(tz) || tz === currentTz) return false;
  currentTz = tz;
  fmtCache.clear();
  return true;
}

/** A short name for the zone: the city of an IANA id ("America/New_York" -> "New York"), or a UTC offset. */
export function tzLabel(tz: string = currentTz): string {
  if (/^(Etc\/)?(UTC|GMT|UCT|Universal|Zulu|GMT[+-]?0)$/i.test(tz)) return "UTC";
  if (tz.startsWith("Etc/") || !tz.includes("/")) {
    const off = Math.round(tzOffsetMs(Date.now(), tz) / 60_000);
    if (off === 0) return "UTC";
    const h = Math.floor(Math.abs(off) / 60);
    const m = Math.abs(off) % 60;
    return `UTC${off < 0 ? "-" : "+"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
  }
  return (tz.split("/").pop() ?? tz).replace(/_/g, " ");
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();

/** A formatter in the app's zone, kept until the zone changes. */
function zfmt(locale: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...opts, timeZone: currentTz });
    fmtCache.set(key, f);
  }
  return f;
}

/** Offset of `tz` from UTC at instant `t`, in ms (UTC+4 -> 4 * 3_600_000). */
export function tzOffsetMs(t: number, tz: string = currentTz): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(t));
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** The UTC instant of a wall-clock time in `tz` (month is 1-12). Handles daylight saving. */
export function zonedTimeToUtc(year: number, month: number, day: number, hour = 0, minute = 0, tz: string = currentTz): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let t = wall - tzOffsetMs(wall, tz);
  t = wall - tzOffsetMs(t, tz);
  return t;
}

/** Year, month (1-12), day, hour and minute of an instant in `tz`. */
export function localParts(t: number, tz: string = currentTz): { year: number; month: number; day: number; hour: number; minute: number } {
  const d = new Date(t + tzOffsetMs(t, tz));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

function toDate(d: string | Date | null | undefined): Date | null {
  if (!d) return null;
  const x = d instanceof Date ? d : new Date(d);
  return Number.isNaN(x.getTime()) ? null : x;
}

/** Some ICU versions put a narrow no-break space (U+202F) or a no-break space before AM/PM; use a plain space. */
export function plainSpaces(s: string): string {
  return s.replace(/[\u202f\u00a0]/g, " ");
}

/** Time of day in the app's zone, 12-hour, e.g. "9:30 AM". */
function clockOf(x: Date): string {
  return plainSpaces(zfmt("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).format(x));
}

/** A stored "HH:MM" (24-hour) time shown 12-hour, e.g. "09:30" -> "9:30 AM", "00:00" -> "12:00 AM". */
export function fmtClock(hhmm: string | null | undefined): string {
  if (!hhmm) return "";
  const m = /^(\d{1,2}):(\d{1,2})/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return hhmm;
  const ap = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(min).padStart(2, "0")} ${ap}`;
}

/** e.g. "Wed 17 Dec, 4:00 PM" (app's zone). */
export function fmtDateTime(d: string | Date | null | undefined): string {
  const x = toDate(d);
  if (!x) return "";
  return `${zfmt("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(x)}, ${clockOf(x)}`;
}

export function fmtDate(d: string | Date | null | undefined): string {
  const x = toDate(d);
  if (!x) return "";
  return zfmt("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(x);
}

/** Time with seconds, 12-hour, e.g. "1:09:42 PM": for the steps of a publish, which come seconds apart. */
export function fmtTimeSec(d: string | Date | null | undefined): string {
  const x = toDate(d);
  if (!x) return "";
  return plainSpaces(zfmt("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }).format(x));
}

/** A short length of time: "12s", "3 min", "1h 05m". */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function fmtTime(d: string | Date | null | undefined): string {
  const x = toDate(d);
  if (!x) return "";
  return clockOf(x);
}

/** YYYY-MM-DD of a date in the app's zone. */
export function localDayKey(d: string | Date | null | undefined): string {
  const x = toDate(d);
  if (!x) return "";
  return zfmt("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
}

export function fmtDayHeading(dayKey: string): string {
  const today = localDayKey(new Date());
  const tomorrow = localDayKey(new Date(Date.now() + 86400000));
  const yesterday = localDayKey(new Date(Date.now() - 86400000));
  const [y, mo, d] = dayKey.split("-").map(Number);
  const noon = zonedTimeToUtc(y ?? 1970, mo ?? 1, d ?? 1, 12, 0);
  const label = zfmt("en-GB", { weekday: "long", day: "numeric", month: "long" }).format(new Date(noon));
  if (dayKey === today) return `Today, ${label}`;
  if (dayKey === tomorrow) return `Tomorrow, ${label}`;
  if (dayKey === yesterday) return `Yesterday, ${label}`;
  return label;
}

export function fmtRelative(d: string | Date | null | undefined): string {
  const x = toDate(d);
  if (!x) return "never";
  const diff = x.getTime() - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (abs < 60_000) return "just now";
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), "hour");
  return rtf.format(Math.round(diff / 86_400_000), "day");
}

/** Value for <input type="datetime-local"> showing the app's zone. */
export function toLocalInput(d: string | Date | null | undefined): string {
  const x = toDate(d);
  if (!x) return "";
  const parts = zfmt("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(x);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

/** Interpret a datetime-local value as the app's zone; returns ISO (UTC). */
export function fromLocalInput(v: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  const [mo, d, h, mi] = [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const t = zonedTimeToUtc(Number(m[1]), mo, d, h, mi);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function fmtUsd(n: number | null | undefined, digits = 2): string {
  const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
  return `$${v.toFixed(digits)}`;
}

export function fmtNum(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export const PLATFORM_LABEL: Record<string, string> = {
  blog: "Blog",
  linkedin: "LinkedIn",
  x: "X",
  threads: "Threads",
  instagram: "Instagram",
  newsletter: "Newsletter",
};

export function platformLabel(p: string | null | undefined): string {
  if (!p) return "All platforms";
  return PLATFORM_LABEL[p] ?? p;
}

export function humanize(s: string): string {
  const t = s.replace(/[_.]/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}
