import { countChars } from "../lib/text-rules.js";
import type { Settings } from "../lib/settings.js";
import type { PostRow } from "./types.js";
import { appTz } from "../lib/tz.js";

/** JSON with object keys sorted at every level, undefined dropped. Deterministic input for hashes. */
export function stableStringify(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (v === undefined) return undefined;
    if (v === null || typeof v !== "object") return v;
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : norm(x)));
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const val = norm((v as Record<string, unknown>)[k]);
      if (val !== undefined) out[k] = val;
    }
    return out;
  };
  return JSON.stringify(norm(value));
}

/** Replace {key} placeholders. Unknown keys are left as they are. */
export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k]! : m));
}

/** Placeholders the writers may use for the article link. */
const LINK_PLACEHOLDERS = /\{\{\s*(url|link)\s*\}\}|\{(url|link)\}/gi;

export function fillLink(text: string, link: string | null): string {
  if (!link) return text.replace(LINK_PLACEHOLDERS, "").replace(/[ \t]+\n/g, "\n").trim();
  return text.replace(LINK_PLACEHOLDERS, link);
}

export function articleUrl(settings: Settings, post: Pick<PostRow, "kind" | "slug">): string | null {
  if (post.kind !== "article" || !post.slug) return null;
  return fillTemplate(settings.blog.articleUrlTemplate, {
    siteUrl: settings.blog.siteUrl.replace(/\/+$/, ""),
    slug: post.slug,
  });
}

export function zonedParts(date: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), mi: get("minute"), s: get("second") };
}

export function zonedOffsetMs(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC instant of a wall clock time in a time zone. */
export function zonedTimeToUtc(y: number, m: number, d: number, h: number, mi: number, tz = appTz()): Date {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off = zonedOffsetMs(new Date(guess), tz);
  let t = guess - off;
  const off2 = zonedOffsetMs(new Date(t), tz);
  if (off2 !== off) t = guess - off2;
  return new Date(t);
}

/** YYYY-MM-DD of a moment in a time zone. */
export function zonedDate(date: Date, tz = appTz()): string {
  const p = zonedParts(date, tz);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/**
 * First slot (HH:MM wall clock in tz) at or after `earliest`. Slots are checked for the next 8 days.
 * Invalid slot strings are ignored; with no valid slot, 09:00 is used. Days in `skipDays` (YYYY-MM-DD in tz)
 * are passed over, unless every day in reach is in it.
 */
export function nextSlot(slots: string[] | undefined, earliest: Date, tz = appTz(), skipDays?: ReadonlySet<string>): Date {
  const parsed = (slots ?? [])
    .map((s) => /^(\d{1,2}):(\d{2})$/.exec(s.trim()))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => ({ h: Number(m[1]), mi: Number(m[2]) }))
    .filter((t) => t.h < 24 && t.mi < 60)
    .sort((a, b) => a.h * 60 + a.mi - (b.h * 60 + b.mi));
  const times = parsed.length ? parsed : [{ h: 9, mi: 0 }];
  const base = zonedParts(earliest, tz);
  for (let k = 0; k <= 8; k++) {
    const day = new Date(Date.UTC(base.y, base.m - 1, base.d + k));
    for (const t of times) {
      const at = zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), t.h, t.mi, tz);
      if (skipDays?.has(zonedDate(at, tz))) continue;
      if (at.getTime() >= earliest.getTime()) return at;
    }
  }
  // Every day in reach is taken: fall back to the plain next slot rather than nothing.
  if (skipDays?.size) return nextSlot(slots, earliest, tz);
  return earliest;
}

/** X counts every URL as 23 characters. */
export function xLength(text: string): number {
  const urls = text.match(/https?:\/\/\S+/g) ?? [];
  let stripped = text;
  for (const u of urls) stripped = stripped.replace(u, "");
  return countChars(stripped) + urls.length * 23;
}

/** Threads counts emoji by their UTF-8 byte length. */
export function threadsLength(text: string): number {
  let n = 0;
  for (const ch of text) n += /\p{Extended_Pictographic}/u.test(ch) ? Buffer.byteLength(ch, "utf8") : 1;
  return n;
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/** Header map as stored in plans: auth is never written. */
export const REDACTED_AUTH = { Authorization: "[redacted]" } as const;

/**
 * Meta long-lived tokens (Threads, Instagram Login) last 60 days and can be refreshed once they are at least
 * 24 hours old and not yet expired. Refresh when less than 10 days are left or the token is 50 days old.
 */
export function metaTokenNeedsRefresh(opts: { issuedAt: Date; expiresAt: Date | null; now?: number }): boolean {
  const now = opts.now ?? Date.now();
  const ageMs = now - opts.issuedAt.getTime();
  if (ageMs < 86_400_000) return false;
  if (opts.expiresAt && opts.expiresAt.getTime() <= now) return false;
  if (opts.expiresAt && opts.expiresAt.getTime() - now < 10 * 86_400_000) return true;
  return ageMs >= 50 * 86_400_000;
}

/** Distinct http(s) URLs in a text (Threads allows at most 5 links per post). */
export function distinctLinks(text: string): string[] {
  return [...new Set((text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? []).map((u) => u.replace(/[.,;:!?]+$/, "")))];
}
