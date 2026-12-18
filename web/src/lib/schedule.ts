import { appTz, localParts, zonedTimeToUtc } from "./format";

/** Next occurrence of an "HH:MM" slot (in the app's zone) at least `leadMin` minutes after `after`. */
export function nextSlot(slot: string, after: number = Date.now(), leadMin = 5): Date {
  const [h, m] = slot.split(":").map(Number);
  const tz = appTz();
  const today = localParts(after, tz);
  // Step day by day on the calendar (not by 24 h) so a daylight-saving change keeps the wall-clock time.
  for (let k = 0; k < 8; k++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + k));
    const t = zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h ?? 9, m ?? 0, tz);
    if (t >= after + leadMin * 60_000) return new Date(t);
  }
  return new Date(after + leadMin * 60_000);
}

/** Earliest next slot among several. */
export function earliestSlot(slots: string[] | undefined, after: number = Date.now()): Date | null {
  if (!slots || slots.length === 0) return null;
  return slots.map((s) => nextSlot(s, after)).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
}
