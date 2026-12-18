/**
 * Suggested posting times.
 *
 * Each candidate hour in the next week gets a score from two sources:
 *  - research priors: when engagement peaks on each platform, in the audience's own local time
 *    (Buffer 2026, 52M posts; Sprout Social 2026, about 2B engagements). The audience is a mix of
 *    time zones, set in Settings; the default mix is an assumption and is labelled as one.
 *  - the owner's own results: each past post's engagements (views for the blog) about a day after it went out,
 *    by local weekday and hour (app time zone), relative to the owner's average on that platform. They count for
 *    more as they pile up (weight n / (n + 5)), so a handful of posts nudges and dozens decide.
 * The post type then shifts the pick: news is worth more while fresh, so it favours the earliest
 * strong slot; analysis can wait a day or two for a better one; evergreen takes the best of the week.
 */
import type { Platform } from "../db/schema.js";
import { zonedDate } from "../publishers/util.js";
import { fmtTimeIn, fmtWeekdayTime } from "../lib/clock.js";
import { appTz } from "../lib/tz.js";

export type AudienceZone = { tz: string; label: string; weight: number };
export type PostType = "news" | "analysis" | "evergreen";
export type Sample = { publishedAt: Date; rate: number };
export type Source = "yours" | "research" | "blend";

export type Suggestion = {
  at: string;
  score: number;
  source: Source;
  /** One short line on why, for the UI. */
  reason: string;
};

export const DEFAULT_AUDIENCE: AudienceZone[] = [
  { tz: "America/New_York", label: "New York", weight: 0.4 },
  { tz: "Europe/London", label: "London", weight: 0.3 },
  { tz: "Asia/Kolkata", label: "India", weight: 0.3 },
];

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

type Prior = {
  /** Sun..Sat */
  day: number[];
  /** 0..23, local time */
  hour: number[];
  /** Words for the reason line, e.g. "mid-afternoon on weekdays". */
  peak: string;
  cite: string;
};

const h = (pairs: Record<number, number>, base = 0.1): number[] => Array.from({ length: 24 }, (_, i) => pairs[i] ?? base);

/**
 * Buffer: LinkedIn best Wed and Fri 3 to 4 PM, 3 to 6 PM Wed to Sun strong, mornings weaker.
 * Sprout: weekdays 11 AM to 5 PM, weekends worst. Weekends sit between the two.
 */
const PRIORS: Record<Platform, Prior> = {
  linkedin: {
    day: [0.6, 0.75, 0.9, 1, 0.95, 0.85, 0.55],
    hour: h({ 6: 0.2, 7: 0.3, 8: 0.45, 9: 0.55, 10: 0.65, 11: 0.85, 12: 0.9, 13: 0.95, 14: 0.95, 15: 1, 16: 1, 17: 0.85, 18: 0.6, 19: 0.45, 20: 0.35, 21: 0.25, 22: 0.15 }),
    peak: "LinkedIn peaks mid-afternoon, Tuesday to Thursday",
    cite: "Buffer and Sprout Social, 2026",
  },
  // Buffer: weekday 8 to 11 AM, Tue 9 AM best. Sprout: Tue to Thu noon to 6 PM. Weekends worst in both.
  x: {
    day: [0.45, 0.8, 1, 1, 0.9, 0.75, 0.45],
    hour: h({ 6: 0.25, 7: 0.5, 8: 0.8, 9: 1, 10: 1, 11: 0.9, 12: 0.85, 13: 0.85, 14: 0.85, 15: 0.8, 16: 0.75, 17: 0.75, 18: 0.6, 19: 0.45, 20: 0.35, 21: 0.25, 22: 0.15 }),
    peak: "X peaks on weekday mornings, best Tuesday and Wednesday",
    cite: "Buffer and Sprout Social, 2026",
  },
  // Buffer only (Sprout does not cover Threads): weekdays 7 AM to noon, Thu 9 AM best, Wed best day.
  threads: {
    day: [0.5, 0.6, 0.85, 1, 0.95, 0.75, 0.5],
    hour: h({ 6: 0.4, 7: 0.8, 8: 0.9, 9: 1, 10: 0.95, 11: 0.9, 12: 0.8, 13: 0.65, 14: 0.55, 15: 0.5, 16: 0.5, 17: 0.5, 18: 0.5, 19: 0.45, 20: 0.4, 21: 0.3, 22: 0.2 }),
    peak: "Threads peaks on weekday mornings, best Wednesday and Thursday",
    cite: "Buffer, 2026",
  },
  // Buffer: Thu 9 AM best, around 6 PM strong most days, Fri worst. Sprout: weekday afternoons into evening.
  instagram: {
    day: [0.55, 0.8, 0.9, 1, 0.95, 0.6, 0.55],
    hour: h({ 7: 0.35, 8: 0.55, 9: 0.8, 10: 0.65, 11: 0.7, 12: 0.8, 13: 0.85, 14: 0.85, 15: 0.8, 16: 0.8, 17: 0.85, 18: 1, 19: 0.95, 20: 0.85, 21: 0.7, 22: 0.5, 23: 0.3 }),
    peak: "Instagram peaks around 6:00 PM and on midweek mornings",
    cite: "Buffer and Sprout Social, 2026",
  },
  // No large study for personal blogs. Rule of thumb: an early weekday post gets read the same day,
  // gets indexed sooner, and leaves room for the socials that link to it.
  blog: {
    day: [0.7, 0.85, 1, 1, 0.95, 0.75, 0.6],
    hour: h({ 6: 0.5, 7: 0.75, 8: 0.9, 9: 1, 10: 0.95, 11: 0.85, 12: 0.7, 13: 0.6, 14: 0.55, 15: 0.5, 16: 0.45, 17: 0.4, 18: 0.35, 19: 0.3, 20: 0.25 }, 0.15),
    peak: "Early weekday mornings get an article read the same day and leave room for the social posts",
    cite: "rule of thumb",
  },
};

function localParts(date: Date, tz: string): { wd: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const wd = DAY.indexOf((parts.find((p) => p.type === "weekday")?.value ?? "Sun") as (typeof DAY)[number]);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  return { wd: wd < 0 ? 0 : wd, hour };
}

/** Research score of an instant for an audience mix, 0..1. */
export function priorScore(platform: Platform, at: Date, audience: AudienceZone[]): number {
  const prior = PRIORS[platform];
  const zones = audience.length ? audience : DEFAULT_AUDIENCE;
  const total = zones.reduce((s, z) => s + Math.max(0, z.weight), 0) || 1;
  let score = 0;
  for (const z of zones) {
    const { wd, hour } = localParts(at, z.tz);
    score += (Math.max(0, z.weight) / total) * (prior.day[wd] ?? 0.5) * (prior.hour[hour] ?? 0.1);
  }
  return score;
}

/** Hours between two hour-of-week positions, wrapping around the week. */
function weekDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 168;
  return Math.min(d, 168 - d);
}

/**
 * The owner's own results near an instant: a weighted average of engagement relative to their average,
 * with posts at the same weekday and hour counting most. `n` is the effective number of posts.
 */
export function ownScore(at: Date, samples: Sample[], tz = appTz()): { score: number; n: number; lift: number } {
  if (samples.length === 0) return { score: 0, n: 0, lift: 1 };
  const mean = samples.reduce((sum, x) => sum + x.rate, 0) / samples.length || 1e-9;
  const here = localParts(at, tz);
  const pos = here.wd * 24 + here.hour;
  let wSum = 0;
  let acc = 0;
  for (const s of samples) {
    const p = localParts(s.publishedAt, tz);
    const sameDay = p.wd === here.wd;
    const hourGap = Math.min(Math.abs(p.hour - here.hour), 24 - Math.abs(p.hour - here.hour));
    // Same weekday and hour counts fully; same hour on another day counts a third; it fades over about 2 hours.
    const near = Math.exp(-(hourGap * hourGap) / (2 * 1.5 * 1.5));
    const w = near * (sameDay ? 1 : weekDistance(p.wd * 24 + p.hour, pos) <= 24 ? 0.45 : 0.3);
    if (w < 0.02) continue;
    wSum += w;
    acc += w * (s.rate / mean);
  }
  if (wSum === 0) return { score: 0, n: 0, lift: 1 };
  const lift = acc / wSum;
  // lift 1 (the usual) maps to 0.5, double maps to about 0.8.
  return { score: Math.min(1, lift / (lift + 1)), n: wSum, lift };
}

/** How long a post of this type keeps its value. Score is multiplied by this. */
function freshness(type: PostType, hoursAhead: number): number {
  if (type === "news") return Math.exp(-hoursAhead / 20);
  if (type === "analysis") return Math.exp(-hoursAhead / 96);
  return 1;
}

/** e.g. "Tue 9:30 AM" in the app time zone. */
function fmtLocal(date: Date): string {
  return fmtWeekdayTime(date, appTz());
}

function fmtIn(date: Date, tz: string): string {
  // 12-hour with AM/PM, like the rest of the app.
  return fmtTimeIn(date, tz);
}

/** "a LinkedIn", "an Instagram", "an X" (said "ex"). */
export function withArticle(name: string): string {
  return `${/^([AEIOU]|X\b)/i.test(name) ? "an" : "a"} ${name}`;
}

export function platformName(p: Platform): string {
  return { blog: "Blog", linkedin: "LinkedIn", x: "X", threads: "Threads", instagram: "Instagram" }[p];
}

export type SuggestInput = {
  platform: Platform;
  now: Date;
  audience: AudienceZone[];
  samples: Sample[];
  postType: PostType;
  /** Nothing before this (the blog has to be live before the socials that link to it). */
  notBefore?: Date;
  days?: number;
  count?: number;
  /** Local days (YYYY-MM-DD, app time zone) that already have a post on this platform: suggest other days. */
  avoidDays?: ReadonlySet<string>;
  /** Times already taken by this post's other platforms: no pick within an hour of them, so they don't all go at once. */
  avoidNear?: Date[];
  /** Local hours a post may go out, inclusive (default 7 AM to 10 PM): nothing in the middle of the night. */
  hours?: PostingHours;
};

export type PostingHours = { earliest: number; latest: number };
export const DEFAULT_POSTING_HOURS: PostingHours = { earliest: 7, latest: 22 };
/** Gap between two platforms of one post, so they don't go out together. */
export const PLATFORM_GAP_MS = 60 * 60_000;

/** True when an instant's local hour (app time zone) is inside the posting hours (a window may cross midnight). */
export function inPostingHours(at: Date, hours: PostingHours = DEFAULT_POSTING_HOURS): boolean {
  const hr = localParts(at, appTz()).hour;
  return hours.earliest <= hours.latest ? hr >= hours.earliest && hr <= hours.latest : hr >= hours.earliest || hr <= hours.latest;
}

export function suggestTimes(input: SuggestInput): Suggestion[] {
  const { platform, now, audience, samples, postType } = input;
  const days = input.days ?? 7;
  const count = input.count ?? 3;
  const zones = audience.length ? audience : DEFAULT_AUDIENCE;
  const start = Math.max(now.getTime() + 10 * 60_000, input.notBefore?.getTime() ?? 0);
  // Candidates on the hour (the app zone, the audience zones and the studies all work in whole hours).
  let t = Math.ceil(start / 3_600_000) * 3_600_000;
  const end = now.getTime() + days * 86_400_000;
  type Cand = { at: Date; score: number; prior: number; own: ReturnType<typeof ownScore>; w: number };
  const hours = input.hours ?? DEFAULT_POSTING_HOURS;
  const near = input.avoidNear ?? [];
  const every: Omit<Cand, "score" | "w">[] = [];
  for (; t <= end; t += 3_600_000) {
    const at = new Date(t);
    every.push({ at, prior: priorScore(platform, at, zones), own: ownScore(at, samples) });
  }
  // Never in the middle of the night, and never in the same hour as another platform of this post.
  const awake = every.filter((c) => inPostingHours(c.at, hours));
  const apart = awake.filter((c) => near.every((n) => Math.abs(n.getTime() - c.at.getTime()) >= PLATFORM_GAP_MS));
  const all = apart.length ? apart : awake.length ? awake : every;
  // A day that already has a post on this platform is passed over, unless every day in reach has one.
  const avoid = input.avoidDays;
  const free = avoid?.size ? all.filter((c) => !avoid.has(zonedDate(c.at))) : all;
  const raw = free.length ? free : all;
  const todayTaken = Boolean(avoid?.has(zonedDate(now))) && raw !== all;
  // Both sides as "times better than average": research relative to the week's average hour,
  // the owner's results relative to their average post. Then blend by how much of their data is near this hour.
  const priorMean = raw.reduce((sum, c) => sum + c.prior, 0) / (raw.length || 1) || 1;
  const cands: Cand[] = raw.map((c) => {
    const w = c.own.n / (c.own.n + 5);
    // Study medians swing more between hours than one person's posts do, so research counts as at
    // most about 1.6x average at its peak, not the 2.5x the raw curve would give.
    const priorLift = 1 + 0.4 * (c.prior / priorMean - 1);
    const lift = (1 - w) * priorLift + w * c.own.lift;
    return { ...c, w, score: lift * freshness(postType, (c.at.getTime() - now.getTime()) / 3_600_000) };
  });
  cands.sort((a, b) => b.score - a.score);
  // Spread the picks: at least 3 hours apart, so the options are real alternatives.
  const picked: Cand[] = [];
  for (const c of cands) {
    if (picked.every((p) => Math.abs(p.at.getTime() - c.at.getTime()) >= 3 * 3_600_000)) picked.push(c);
    if (picked.length >= count) break;
  }
  const best = picked[0]?.score || 1;
  return picked.map((c) => {
    const source: Source = c.w >= 0.6 ? "yours" : c.w >= 0.2 ? "blend" : "research";
    const reason = reasonFor(platform, c, zones, postType, samples.length);
    return {
      at: c.at.toISOString(),
      score: Math.round((c.score / best) * 100) / 100,
      source,
      reason: todayTaken ? `You already have ${withArticle(platformName(platform))} post today, so this one waits a day. ${reason}` : reason,
    };
  });
}

function reasonFor(
  platform: Platform,
  c: { at: Date; own: { n: number; lift: number }; w: number },
  zones: AudienceZone[],
  type: PostType,
  sampleCount: number,
): string {
  const parts: string[] = [];
  const pct = Math.round((c.own.lift - 1) * 100);
  const posts = `${sampleCount} ${sampleCount === 1 ? "post" : "posts"} so far`;
  // What the owner's own numbers measure on this platform (see loadSamples): views for the blog, engagements elsewhere.
  const what = platform === "blog" ? "views" : "engagement";
  if (c.w >= 0.6) {
    parts.push(
      pct >= 10
        ? `Your ${platformName(platform)} posts around this time got ${pct}% more ${what} than your average (${posts}).`
        : `Your ${platformName(platform)} posts around this time did about as well as your average, and better than other times (${posts}).`,
    );
  } else {
    const prior = PRIORS[platform];
    parts.push(`${prior.peak} (${prior.cite}).`);
    if (c.w >= 0.2) {
      if (pct >= 10) parts.push(`Your own posts near this time also got ${pct}% more ${what} than your average.`);
      else if (pct <= -10) parts.push(`Your own posts near this time did ${-pct}% below your average, which pulls it down a little.`);
      else parts.push("Your own posts near this time did about average.");
    }
  }
  const local = appTz();
  const others = zones.filter((z) => z.tz !== local && z.weight > 0);
  if (others.length > 0) {
    parts.push(`That is ${others.map((z) => `${fmtIn(c.at, z.tz)} in ${z.label}`).join(", ")}.`);
  }
  if (type === "news") parts.push("News is worth more while fresh, so this leans early.");
  return parts.join(" ");
}

/** What kind of post this is, for timing. */
export function postTypeOf(post: { kind: "article" | "social_only"; storyFirstSeenAt?: Date | null; now?: Date }): PostType {
  const now = post.now ?? new Date();
  if (post.storyFirstSeenAt && now.getTime() - post.storyFirstSeenAt.getTime() < 36 * 3_600_000) return "news";
  if (post.kind === "article") return "analysis";
  return post.storyFirstSeenAt ? "analysis" : "evergreen";
}

export const POST_TYPE_WORDS: Record<PostType, string> = {
  news: "Fresh news: earliest strong slot",
  analysis: "Analysis: can wait a day for a better slot",
  evergreen: "Evergreen: best slot of the week",
};

export { fmtLocal };
