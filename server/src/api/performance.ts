import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { insightValues } from "../publishers/threads.js";

/** One metrics capture, as the detail view shows it. */
export type MetricPoint = {
  capturedAt: Date;
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  reposts: number | null;
  clicks: number | null;
};

/** A platform-specific number that doesn't fit the shared columns, like saves or search position. */
export type ExtraStat = { label: string; value: number; format?: "int" | "seconds" | "position" };

export type PlatformPerformance = {
  publicationId: number;
  platform: Platform;
  status: string;
  url: string | null;
  publishedAt: Date | null;
  dryRun: boolean;
  latest: MetricPoint | null;
  /** Oldest first, at most 30 points. */
  history: MetricPoint[];
  extras: ExtraStat[];
  /** Why a number is missing, in plain words, when the platform doesn't give it. */
  note: string | null;
};

export type PostPerformance = {
  postId: number;
  totals: { impressions: number; likes: number; comments: number; reposts: number; clicks: number; engagement: number; rate: number | null };
  platforms: PlatformPerformance[];
  lastCapturedAt: Date | null;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Extra numbers from the raw platform answer kept with each capture. Only well-known fields, nothing else. */
export function extrasFrom(platform: Platform, raw: unknown): ExtraStat[] {
  const out: ExtraStat[] = [];
  const push = (label: string, v: unknown, format?: ExtraStat["format"]) => {
    const n = num(v);
    if (n != null) out.push({ label, value: n, ...(format ? { format } : {}) });
  };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  switch (platform) {
    case "x":
      push("Reposts", r.retweet_count);
      push("Quotes", r.quote_count);
      push("Bookmarks", r.bookmark_count);
      break;
    case "instagram": {
      const v = insightValues(raw);
      push("Accounts reached", v.reach);
      push("Saves", v.saved);
      push("Shares", v.shares);
      break;
    }
    case "threads": {
      const v = insightValues(raw);
      push("Reposts", v.reposts);
      push("Quotes", v.quotes);
      push("Shares", v.shares);
      break;
    }
    case "blog": {
      const ga = r.ga as Record<string, unknown> | undefined;
      const sc = r.searchConsole as Record<string, unknown> | undefined;
      if (ga) {
        push("Readers", ga.users);
        push("Visits", ga.sessions);
        const secs = num(ga.engagementSeconds);
        const visits = num(ga.sessions);
        if (secs != null && visits) push("Time per visit", Math.round(secs / visits), "seconds");
      }
      if (sc) {
        push("Shown in Google", sc.impressions);
        push("Clicks from Google", sc.clicks);
        push("Average Google position", sc.position, "position");
      }
      break;
    }
    default:
      break;
  }
  return out;
}

function noteFor(platform: Platform, latest: MetricPoint | null, status: string, dryRun: boolean): string | null {
  if (dryRun) return "This was a test run, so there are no real numbers.";
  if (status === "deleted") return "This post was deleted, so its numbers stopped updating.";
  if (status !== "published") return null;
  if (!latest) return platform === "blog" ? "Website numbers arrive with the next daily read at 5:15 AM." : "The first numbers arrive about 2 hours after it went out.";
  if (platform === "linkedin" && latest.impressions == null) return "LinkedIn doesn't share views for personal posts, only likes and comments.";
  return null;
}

/** Every platform a post went out on, with its latest numbers, how they grew, and platform extras. */
export async function postPerformance(postId: number): Promise<PostPerformance> {
  const db = getDb();
  const pubs = await db
    .select({
      id: schema.publications.id,
      platform: schema.publications.platform,
      status: schema.publications.status,
      url: schema.publications.url,
      publishedAt: schema.publications.publishedAt,
      dryRun: schema.publications.dryRun,
    })
    .from(schema.publications)
    .where(and(eq(schema.publications.postId, postId), inArray(schema.publications.status, ["published", "deleted"])))
    .orderBy(asc(schema.publications.id));
  const ids = pubs.map((p) => p.id);
  const rows = ids.length
    ? await db.select().from(schema.metrics).where(inArray(schema.metrics.publicationId, ids)).orderBy(asc(schema.metrics.capturedAt), asc(schema.metrics.id))
    : [];

  // A platform can have older tries; keep the newest live one per platform.
  const byPlatform = new Map<Platform, (typeof pubs)[number]>();
  for (const p of pubs) {
    const prev = byPlatform.get(p.platform);
    if (!prev || (prev.status !== "published" && p.status === "published") || (prev.status === p.status && p.id > prev.id)) byPlatform.set(p.platform, p);
  }

  const totals = { impressions: 0, likes: 0, comments: 0, reposts: 0, clicks: 0, engagement: 0, rate: null as number | null };
  let viewsWithReactions = 0;
  let reactionsWithViews = 0;
  let lastCapturedAt: Date | null = null;
  const platforms: PlatformPerformance[] = [];
  for (const p of byPlatform.values()) {
    const mine = rows.filter((m) => m.publicationId === p.id);
    const points: MetricPoint[] = mine.map((m) => ({
      capturedAt: m.capturedAt,
      impressions: m.impressions,
      likes: m.likes,
      comments: m.comments,
      reposts: m.reposts,
      clicks: m.clicks,
    }));
    const latest = points.at(-1) ?? null;
    const latestRow = mine.at(-1);
    if (latest && !p.dryRun) {
      totals.impressions += latest.impressions ?? 0;
      totals.likes += latest.likes ?? 0;
      totals.comments += latest.comments ?? 0;
      totals.reposts += latest.reposts ?? 0;
      totals.clicks += latest.clicks ?? 0;
      const reactions = (latest.likes ?? 0) + (latest.comments ?? 0) + (latest.reposts ?? 0);
      if (latest.impressions) {
        viewsWithReactions += latest.impressions;
        reactionsWithViews += reactions;
      }
      if (!lastCapturedAt || latest.capturedAt > lastCapturedAt) lastCapturedAt = latest.capturedAt;
    }
    platforms.push({
      publicationId: p.id,
      platform: p.platform,
      status: p.status,
      url: p.status === "deleted" ? null : p.url,
      publishedAt: p.publishedAt,
      dryRun: p.dryRun,
      latest,
      history: points.slice(-30),
      extras: latestRow ? extrasFrom(p.platform, latestRow.raw) : [],
      note: noteFor(p.platform, latest, p.status, p.dryRun),
    });
  }
  totals.engagement = totals.likes + totals.comments + totals.reposts;
  // Rate only over platforms that report views, so LinkedIn's likes don't inflate it.
  totals.rate = viewsWithReactions > 0 ? reactionsWithViews / viewsWithReactions : null;
  platforms.sort((a, b) => (b.latest?.impressions ?? -1) - (a.latest?.impressions ?? -1));
  return { postId, totals, platforms, lastCapturedAt };
}
