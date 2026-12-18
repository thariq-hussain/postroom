import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, max, or, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getQueue, JOBS } from "../jobs/queue.js";
import { getSettings } from "../lib/settings.js";
import { fmtDayTime } from "../lib/clock.js";
import { isDryRun } from "../lib/mode.js";
import type { FailReason } from "../pipeline/cancelled.js";
import { PLATFORMS, type Platform, type PublicationStatus } from "../db/schema.js";
import { appTz } from "../lib/tz.js";

/** Milliseconds to add to a UTC instant to get wall-clock time in `tz`. */
export function tzOffsetMs(date: Date, tz: string = appTz()): number {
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
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - (date.getTime() - date.getMilliseconds());
}

/**
 * A wall-clock time (as if it were UTC ms) back to a real UTC instant. `off` is the offset at a nearby instant;
 * it is checked again at the result so a daylight-saving change between the two is accounted for.
 */
function localToUtc(localMs: number, off: number, tz: string): Date {
  const off2 = tzOffsetMs(new Date(localMs - off), tz);
  return new Date(localMs - off2);
}

/** Midnight today in `tz`, as a UTC instant. */
export function startOfDay(now: Date = new Date(), tz: string = appTz()): Date {
  const off = tzOffsetMs(now, tz);
  const local = new Date(now.getTime() + off);
  const midnightLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return localToUtc(midnightLocal, off, tz);
}

/** First day of this month in `tz`, as a UTC instant. */
export function startOfMonth(now: Date = new Date(), tz: string = appTz()): Date {
  const off = tzOffsetMs(now, tz);
  const local = new Date(now.getTime() + off);
  return localToUtc(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1), off, tz);
}

/** A wall-clock time (hour:minute) on the day `daysAhead` from today in `tz`. */
export function atLocalTime(hour: number, minute: number, daysAhead: number, now: Date = new Date(), tz: string = appTz()): Date {
  const off = tzOffsetMs(now, tz);
  const local = new Date(now.getTime() + off);
  const target = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + daysAhead, hour, minute);
  return localToUtc(target, off, tz);
}

/** Short local time for messages, e.g. "Tue 16 Dec, 9:30 AM". */
export function formatLocal(date: Date | null | undefined, tz: string = appTz()): string {
  if (!date) return "not set";
  return fmtDayTime(date, tz);
}

async function spentSince(since: Date): Promise<number> {
  const [row] = await getDb()
    .select({ total: sql<string>`coalesce(sum(${schema.usage.costUsd}), 0)` })
    .from(schema.usage)
    .where(gte(schema.usage.at, since));
  return Math.round(Number(row?.total ?? 0) * 10000) / 10000;
}

export async function spendSummary(now: Date = new Date()) {
  const s = await getSettings();
  const [day, month] = await Promise.all([spentSince(startOfDay(now)), spentSince(startOfMonth(now))]);
  return { day, month, dailyBudget: s.budgets.dailyUsd, monthlyBudget: s.budgets.monthlyUsd };
}

export type QueueHealth =
  | { state: "running"; ready: number; active: number; deferred: number; failed: number }
  | { state: "off" }
  | { state: "error"; detail: string };

export async function queueHealth(): Promise<QueueHealth> {
  let boss;
  try {
    boss = getQueue();
  } catch {
    return { state: "off" };
  }
  try {
    const queues = await boss.getQueues(Object.values(JOBS));
    const sum = (k: "readyCount" | "activeCount" | "deferredCount" | "failedCount") => queues.reduce((a, q) => a + (q[k] ?? 0), 0);
    return { state: "running", ready: sum("readyCount"), active: sum("activeCount"), deferred: sum("deferredCount"), failed: sum("failedCount") };
  } catch (err) {
    return { state: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}

export async function lastIngestAt(): Promise<Date | null> {
  const [row] = await getDb().select({ at: max(schema.sources.lastFetchedAt) }).from(schema.sources);
  return row?.at ?? null;
}

/** A post row for lists: everything but the article body and Telegram bookkeeping. */
export function postSummary(p: typeof schema.posts.$inferSelect) {
  return {
    id: p.id,
    storyId: p.storyId,
    kind: p.kind,
    seed: p.seed,
    angle: p.angle,
    title: p.title,
    slug: p.slug,
    seoDescription: p.seoDescription,
    tags: p.tags,
    status: p.status,
    quality: p.quality ?? null,
    version: p.version,
    error: p.error,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}
export type PostSummary = ReturnType<typeof postSummary>;

/**
 * The dry run flag as the app should show it: a failed or unknown row only counts when its attempt really ran as a
 * dry run (recorded with its request), so a row that failed before its mode was decided shows no DRY RUN tag.
 * Queued rows are settled against the current settings by settleQueuedMode.
 */
export const publicationDryRunSql = sql<boolean>`case when ${schema.publications.status} in ('failed', 'unknown')
  then (${schema.publications.dryRun} and coalesce((${schema.publications.request}->>'mode') = 'dry_run', false))
  else ${schema.publications.dryRun} end`;

/** Why a publication failed, for the app (see FailReason): stored with it, or read from the wording of older rows. */
export const publicationReasonSql = sql<FailReason | null>`case when ${schema.publications.status} = 'failed' then coalesce(
  ${schema.publications.response}->>'reason',
  case when ${schema.publications.error} ilike 'content changed after approval%' then 'content_changed'
       when ${schema.publications.error} ilike 'no valid approval%' then 'no_approval' end) end`;

/** Queued rows run in whatever mode the settings say when they go, so show that, not the mode at approval. */
export async function settleQueuedMode<T extends { status: string; platform: Platform; dryRun: boolean }>(rows: T[]): Promise<T[]> {
  if (!rows.some((r) => r.status === "pending" || r.status === "publishing")) return rows;
  const settings = await getSettings();
  return rows.map((r) => (r.status === "pending" || r.status === "publishing" ? { ...r, dryRun: isDryRun(settings, r.platform) } : r));
}

const pubSummaryFields = {
  id: schema.publications.id,
  postId: schema.publications.postId,
  variantId: schema.publications.variantId,
  postTitle: schema.posts.title,
  platform: schema.publications.platform,
  status: schema.publications.status,
  runAt: schema.publications.runAt,
  externalId: schema.publications.externalId,
  url: schema.publications.url,
  error: schema.publications.error,
  dryRun: publicationDryRunSql,
  reason: publicationReasonSql,
  attempts: schema.publications.attempts,
  publishedAt: schema.publications.publishedAt,
  editedAt: schema.publications.editedAt,
  deletedAt: schema.publications.deletedAt,
  progress: schema.publications.progress,
  clearedAt: schema.publications.clearedAt,
  createdAt: schema.publications.createdAt,
};

export type MetricSnapshot = {
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  reposts: number | null;
  clicks: number | null;
  capturedAt: Date;
};

/** Latest metrics row for each of these publications. */
export async function latestMetrics(publicationIds: number[]): Promise<Map<number, MetricSnapshot>> {
  const out = new Map<number, MetricSnapshot>();
  if (!publicationIds.length) return out;
  const rows = await getDb()
    .selectDistinctOn([schema.metrics.publicationId], {
      publicationId: schema.metrics.publicationId,
      impressions: schema.metrics.impressions,
      likes: schema.metrics.likes,
      comments: schema.metrics.comments,
      reposts: schema.metrics.reposts,
      clicks: schema.metrics.clicks,
      capturedAt: schema.metrics.capturedAt,
    })
    .from(schema.metrics)
    .where(inArray(schema.metrics.publicationId, publicationIds))
    .orderBy(schema.metrics.publicationId, desc(schema.metrics.capturedAt));
  for (const { publicationId, ...m } of rows) out.set(publicationId, m);
  return out;
}

/** Add `metrics` (latest snapshot or null) to publication rows. */
export async function withMetrics<T extends { id: number }>(pubs: T[]): Promise<(T & { metrics: MetricSnapshot | null })[]> {
  const m = await latestMetrics(pubs.map((p) => p.id));
  return pubs.map((p) => ({ ...p, metrics: m.get(p.id) ?? null }));
}

export type PubSummary = Awaited<ReturnType<typeof upcomingPublications>>[number] & { metrics?: MetricSnapshot | null };

/**
 * Post rows for the web lists, with the enabled platforms and (optionally) every publication with
 * its latest metrics. Two extra queries for the whole page, not one per post.
 */
export async function summarizePosts(rows: (typeof schema.posts.$inferSelect)[], opts: { publications?: boolean } = {}) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return [];
  const db = getDb();
  const drafting = rows.filter((r) => r.status === "drafting").map((r) => r.id);
  const [variants, pubs, steps] = await Promise.all([
    db
      .select({ postId: schema.variants.postId, platform: schema.variants.platform })
      .from(schema.variants)
      .where(and(inArray(schema.variants.postId, ids), eq(schema.variants.enabled, true))),
    opts.publications
      ? db
          .select(pubSummaryFields)
          .from(schema.publications)
          .innerJoin(schema.posts, eq(schema.posts.id, schema.publications.postId))
          .where(inArray(schema.publications.postId, ids))
          .orderBy(asc(schema.publications.id))
          .then(settleQueuedMode)
          .then(withMetrics)
      : Promise.resolve(null),
    drafting.length
      ? db
          .select({ postId: schema.postSteps.postId, label: schema.postSteps.label, state: schema.postSteps.state, position: schema.postSteps.position })
          .from(schema.postSteps)
          .where(inArray(schema.postSteps.postId, drafting))
          .orderBy(asc(schema.postSteps.position))
      : Promise.resolve([]),
  ]);
  const order = (p: Platform) => PLATFORMS.indexOf(p);
  const progressFor = (postId: number) => {
    const mine = steps.filter((st) => st.postId === postId);
    if (!mine.length) return null;
    const finished = mine.filter((st) => st.state === "done" || st.state === "skipped").length;
    const current = mine.find((st) => st.state === "active")?.label ?? null;
    return { done: finished, total: mine.length, current };
  };
  return rows.map((r) => ({
    ...postSummary(r),
    platforms: variants
      .filter((v) => v.postId === r.id)
      .map((v) => v.platform)
      .sort((a, b) => order(a) - order(b)),
    ...(pubs ? { publications: pubs.filter((p) => p.postId === r.id) } : {}),
    progress: r.status === "drafting" ? progressFor(r.id) : null,
  }));
}

/** Upcoming (pending or publishing) publications, soonest first. */
export async function upcomingPublications(limit = 50) {
  return getDb()
    .select(pubSummaryFields)
    .from(schema.publications)
    .innerJoin(schema.posts, eq(schema.posts.id, schema.publications.postId))
    .where(inArray(schema.publications.status, ["pending", "publishing"] satisfies PublicationStatus[]))
    .orderBy(asc(schema.publications.runAt))
    .limit(limit)
    .then(settleQueuedMode);
}

/** Finished publications (published, failed, unknown) from the last `days`, newest first. */
export async function recentPublications(days = 14, limit = 50) {
  const since = new Date(Date.now() - days * 86400_000);
  return getDb()
    .select(pubSummaryFields)
    .from(schema.publications)
    .innerJoin(schema.posts, eq(schema.posts.id, schema.publications.postId))
    .where(
      and(
        inArray(schema.publications.status, ["published", "failed", "unknown", "deleted"] satisfies PublicationStatus[]),
        gte(schema.publications.createdAt, since),
        // The owner cleared it from the queue: it stays on the post's page, not here.
        isNull(schema.publications.clearedAt),
      ),
    )
    .orderBy(desc(schema.publications.createdAt))
    .limit(limit);
}

/** Stories first seen today in the app time zone. */
export async function storiesSeenToday(now: Date = new Date()): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.stories)
    .where(gte(schema.stories.firstSeenAt, startOfDay(now)));
  return row?.n ?? 0;
}

export async function shortlistedStories() {
  return getDb()
    .select()
    .from(schema.stories)
    .where(eq(schema.stories.status, "shortlisted"))
    .orderBy(desc(schema.stories.score));
}

export async function postsInReview() {
  const rows = await getDb()
    .select()
    .from(schema.posts)
    .where(eq(schema.posts.status, "in_review"))
    .orderBy(desc(schema.posts.updatedAt));
  return rows.map(postSummary);
}

/** Everything on the desk for the web: posts in review first, then ones still being drafted. */
export async function deskPosts() {
  const rows = await getDb()
    .select()
    .from(schema.posts)
    .where(
      or(
        inArray(schema.posts.status, ["in_review", "draft", "drafting"]),
        // A post that stopped stays on the desk for three days, with its reason and Try again.
        and(eq(schema.posts.status, "failed"), gte(schema.posts.updatedAt, new Date(Date.now() - 3 * 86400_000))),
      ),
    )
    .orderBy(desc(schema.posts.updatedAt))
    .limit(30);
  const rank = (s: string) => (s === "failed" ? 0 : s === "in_review" ? 1 : s === "draft" ? 2 : 3);
  rows.sort((a, b) => rank(a.status) - rank(b.status));
  return summarizePosts(rows);
}

/** Posts currently being prepared (drafting or draft), newest first. */
export async function postsInProgress() {
  const rows = await getDb()
    .select()
    .from(schema.posts)
    .where(inArray(schema.posts.status, ["drafting", "draft"]))
    .orderBy(desc(schema.posts.createdAt))
    .limit(10);
  return rows.map(postSummary);
}

export async function sourcesWithErrors() {
  return getDb()
    .select({ id: schema.sources.id, name: schema.sources.name, lastError: schema.sources.lastError })
    .from(schema.sources)
    .where(and(eq(schema.sources.enabled, true), isNotNull(schema.sources.lastError)));
}

/**
 * The Today card's numbers: posts with at least one real publication out in the last 7 days, and the views on
 * real publications from the last 30 days (latest metrics snapshot each, so a re-pull never counts twice).
 */
export async function deskStats(now: Date = new Date()): Promise<{ outThisWeek: number; views30d: number }> {
  const week = new Date(now.getTime() - 7 * 86_400_000);
  const month = new Date(now.getTime() - 30 * 86_400_000);
  const r = await getDb().execute(sql`
    select
      (select count(distinct post_id)::int from publications
        where status = 'published' and dry_run = false and published_at >= ${week}) as "outThisWeek",
      (select coalesce(sum(m.impressions), 0)::int from publications p
        join (select distinct on (publication_id) publication_id, impressions from metrics order by publication_id, captured_at desc) m
          on m.publication_id = p.id
        where p.status = 'published' and p.dry_run = false and p.published_at >= ${month}) as "views30d"`);
  const row = (r.rows[0] ?? {}) as { outThisWeek?: number; views30d?: number };
  return { outThisWeek: row.outThisWeek ?? 0, views30d: row.views30d ?? 0 };
}
