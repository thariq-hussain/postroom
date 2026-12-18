/**
 * Daily article numbers from the website's own analytics (metrics.site, 05:15 local time).
 *
 * Blog publications have no platform API to ask, so their views come from Google Analytics 4 (views, visitors,
 * sessions, engaged time per /articles/<slug>) and their search numbers from Search Console (clicks,
 * impressions, average position). Each run writes one metrics row per article with any numbers: totals since
 * the article went out, so the latest row is the article's running total, as for the social platforms.
 * A source that isn't connected is skipped and noted. Read only on Google; the only write is metrics rows.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getAccount, getSecret } from "../lib/accounts.js";
import { gaAccess, gaPages } from "../lib/analytics.js";
import { recordEvent } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { call, localDate, googleAccessToken, parseServiceAccount } from "../lib/website.js";

/** Search Console keeps about 16 months. */
const GSC_DAYS = 480;
/** The earliest date the Google Analytics Data API accepts. */
const GA_EARLIEST = "2015-08-14";

/** "/articles/some-slug/" or a full URL to the slug; "" when it isn't an article page. */
export function articleSlug(pathOrUrl: string): string {
  let path = pathOrUrl;
  try {
    path = new URL(pathOrUrl).pathname;
  } catch {
    /* already a path */
  }
  return (path.split(/[?#]/)[0]!.replace(/\/+$/, "").match(/\/articles\/([^/]+)$/) ?? [])[1] ?? "";
}

type Ga = { views: number; users: number; sessions: number; engagementSeconds: number };
type Gsc = { clicks: number; impressions: number; position: number };

export type SiteMetricsResult = { articles: number; written: number; ga: string; searchConsole: string };

async function searchConsoleRows(start: string, end: string): Promise<{ page: string; clicks: number; impressions: number; position: number }[]> {
  const sc = await getSecret("search_console");
  if (!sc) throw new Error("not connected");
  const siteUrl = String((await getAccount("search_console"))?.meta?.siteUrl ?? "");
  if (!siteUrl) throw new Error("no site saved on the Search Console account");
  const token = await googleAccessToken(parseServiceAccount(sc.serviceAccountJson));
  const body = { startDate: start, endDate: end, dimensions: ["page"], rowLimit: 25000, dataState: "all", type: "web" };
  const json = (await call(
    `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) },
    [token],
  )) as { rows?: { keys?: string[]; clicks?: number; impressions?: number; position?: number }[] };
  return (json.rows ?? []).map((r) => ({ page: r.keys?.[0] ?? "", clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, position: r.position ?? 0 }));
}

export async function pullSiteMetrics(now: Date = new Date()): Promise<SiteMetricsResult> {
  const db = getDb();
  const pubs = await db
    .select({ id: schema.publications.id, url: schema.publications.url, key: schema.publications.idempotencyKey, publishedAt: schema.publications.publishedAt, slug: schema.posts.slug })
    .from(schema.publications)
    .innerJoin(schema.posts, eq(schema.posts.id, schema.publications.postId))
    .where(and(eq(schema.publications.platform, "blog"), eq(schema.publications.status, "published"), eq(schema.publications.dryRun, false)));
  const bySlug = new Map<string, (typeof pubs)[number]>();
  for (const p of pubs) {
    const slug = articleSlug(p.url ?? "") || p.key.match(/^backfill:blog:(.+)$/)?.[1] || p.slug;
    if (slug) bySlug.set(slug, p);
  }
  const today = localDate(now);
  const result: SiteMetricsResult = { articles: bySlug.size, written: 0, ga: "skipped", searchConsole: "skipped" };
  if (!bySlug.size) return result;

  const earliest = pubs.reduce((min, p) => (p.publishedAt && localDate(p.publishedAt) < min ? localDate(p.publishedAt) : min), today);
  const ga = new Map<string, Ga>();
  const gsc = new Map<string, Gsc>();

  try {
    const { token, propertyId } = await gaAccess();
    const start = earliest > GA_EARLIEST ? earliest : GA_EARLIEST;
    for (const r of await gaPages(token, propertyId, start, today)) {
      const slug = articleSlug(r.path);
      if (!bySlug.has(slug)) continue;
      const prev = ga.get(slug); // the same article under two paths (with and without a trailing slash)
      ga.set(slug, {
        views: (prev?.views ?? 0) + r.views,
        users: (prev?.users ?? 0) + r.users,
        sessions: (prev?.sessions ?? 0) + r.sessions,
        engagementSeconds: (prev?.engagementSeconds ?? 0) + Math.round(r.engagementSeconds),
      });
    }
    result.ga = `${ga.size} articles`;
  } catch (err) {
    result.ga = `skipped: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200);
  }

  try {
    const gscStart = localDate(new Date(now.getTime() - GSC_DAYS * 86_400_000));
    for (const r of await searchConsoleRows(earliest > gscStart ? earliest : gscStart, today)) {
      const slug = articleSlug(r.page);
      if (!bySlug.has(slug)) continue;
      const prev = gsc.get(slug);
      gsc.set(slug, {
        clicks: (prev?.clicks ?? 0) + r.clicks,
        impressions: (prev?.impressions ?? 0) + r.impressions,
        position: Math.round((prev ? Math.min(prev.position, r.position) : r.position) * 10) / 10,
      });
    }
    result.searchConsole = `${gsc.size} articles`;
  } catch (err) {
    result.searchConsole = `skipped: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200);
  }

  const dayStart = new Date(now.getTime() - 20 * 3_600_000); // one row per article per daily run
  for (const [slug, p] of bySlug) {
    const g = ga.get(slug);
    const s = gsc.get(slug);
    if (!g && !s) continue;
    const [dup] = await db
      .select({ id: schema.metrics.id })
      .from(schema.metrics)
      .where(and(eq(schema.metrics.publicationId, p.id), gte(schema.metrics.capturedAt, dayStart), sql`${schema.metrics.raw}->>'source' = 'site-metrics'`))
      .limit(1);
    if (dup) continue;
    await db.insert(schema.metrics).values({
      publicationId: p.id,
      impressions: g?.views ?? null,
      clicks: s?.clicks ?? null,
      raw: { source: "site-metrics", to: today, ...(g ? { ga: g } : {}), ...(s ? { searchConsole: s } : {}) },
    });
    result.written++;
  }

  logger.info(result, "site metrics pulled");
  await recordEvent({ type: "metrics.site", level: result.ga.startsWith("skipped") && result.searchConsole.startsWith("skipped") ? "warn" : "info", data: result });
  return result;
}
