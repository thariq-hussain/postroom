import type { Analytics, PostSummary, PubSummary } from "../api/types";
import { localDayKey } from "./format";

export interface Totals {
  views: number;
  /** Likes, comments and reposts. */
  engaged: number;
  clicks: number;
  /** Engaged / views, 0 to 1, or null with no views. */
  rate: number | null;
}

const n = (v: number | null | undefined) =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

/** Totals over the latest metrics of these publications (published and real only). */
export function postTotals(pubs: PubSummary[] | undefined): Totals | null {
  const live = (pubs ?? []).filter(
    (p) => p.status === "published" && p.metrics,
  );
  if (!live.length) return null;
  let views = 0;
  let engaged = 0;
  let clicks = 0;
  for (const p of live) {
    views += n(p.metrics!.impressions);
    engaged +=
      n(p.metrics!.likes) + n(p.metrics!.comments) + n(p.metrics!.reposts);
    clicks += n(p.metrics!.clicks);
  }
  return { views, engaged, clicks, rate: views > 0 ? engaged / views : null };
}

/** "4.2%" for a rate, or "" without one. */
export function fmtRate(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return "";
  const pct = rate * 100;
  return `${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`;
}

/** The earliest upcoming publication of a post, if any. */
export function nextOut(p: PostSummary): PubSummary | null {
  const up = (p.publications ?? []).filter(
    (x) => (x.status === "pending" || x.status === "publishing") && x.runAt,
  );
  up.sort((a, b) => (a.runAt ?? "").localeCompare(b.runAt ?? ""));
  return up[0] ?? null;
}

export interface Period {
  views: number;
  engaged: number;
  posts: number;
  rate: number | null;
}

/**
 * Split an analytics series that covers 2 x `days` into this period and the one before,
 * by date in the app's time zone. Returns the change in views as a fraction (0.12 = 12% more), or null.
 */
export function comparePeriods(
  series: Analytics["series"],
  days: number,
  now: Date = new Date(),
): { current: Period; previous: Period; viewsChange: number | null } {
  const cut = localDayKey(new Date(now.getTime() - days * 86_400_000));
  const empty = (): Period => ({ views: 0, engaged: 0, posts: 0, rate: null });
  const current = empty();
  const previous = empty();
  for (const s of series) {
    const into = s.date > cut ? current : previous;
    into.views += n(s.impressions);
    into.engaged +=
      s.engagement != null
        ? n(s.engagement)
        : n(s.likes) + n(s.comments) + n(s.reposts);
    into.posts += n(s.publications);
  }
  for (const p of [current, previous])
    p.rate = p.views > 0 ? p.engaged / p.views : null;
  const viewsChange =
    previous.views > 0 ? current.views / previous.views - 1 : null;
  return { current, previous, viewsChange };
}

/** "up 12%", "down 8%", "about the same", or "" without a baseline. */
export function fmtChange(change: number | null): string {
  if (change == null || !Number.isFinite(change)) return "";
  const pct = Math.round(change * 100);
  if (Math.abs(pct) < 3) return "about the same";
  return `${pct > 0 ? "up" : "down"} ${Math.abs(pct)}%`;
}
