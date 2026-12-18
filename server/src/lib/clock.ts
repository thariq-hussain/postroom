/**
 * How times are shown to people: 12-hour with AM/PM, e.g. "9:30 AM". Display only. Stored settings stay
 * "HH:MM" 24-hour, and code that works out hours or minutes keeps using hourCycle "h23".
 */

import { appTz } from "./tz.js";

/** Some ICU versions put a narrow no-break space (U+202F) or a no-break space before AM/PM; use a plain space. */
export function plainSpaces(s: string): string {
  return s.replace(/[\u202f\u00a0]/g, " ");
}

/** A stored "HH:MM" (24-hour) time shown 12-hour: "09:30" -> "9:30 AM", "00:00" -> "12:00 AM", "23:59" -> "11:59 PM". */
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

/** Time of day in `tz`, 12-hour, e.g. "9:30 AM". */
export function fmtTimeIn(date: Date, tz: string = appTz()): string {
  return plainSpaces(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(date));
}

/** Short weekday and time in `tz`, e.g. "Tue 9:30 AM". */
export function fmtWeekdayTime(date: Date, tz: string = appTz()): string {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short" }).format(date);
  return `${day} ${fmtTimeIn(date, tz)}`;
}

/** Day and time in `tz`, e.g. "Tue 16 Dec, 9:30 AM". */
export function fmtDayTime(date: Date, tz: string = appTz()): string {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(date);
  return `${day}, ${fmtTimeIn(date, tz)}`;
}
