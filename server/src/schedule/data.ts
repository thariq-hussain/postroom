import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { PLATFORMS, type Platform } from "../db/schema.js";
import { getSettings } from "../lib/settings.js";
import { busyDays } from "./busy.js";
import { postTypeOf, suggestTimes, type PostType, type Sample, type Suggestion } from "./suggest.js";

type Capture = {
  capturedAt: Date;
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  reposts: number | null;
  clicks: number | null;
};

/** A post's numbers are read once it has been out at least this long, so posts are compared on the same footing. */
const MIN_AGE_MS = 20 * 3_600_000;
/** ...and no later than this, so a reading still reflects the post's first days and not its age. */
export const MAX_READ_AGE_MS = 7 * 86_400_000;

/**
 * One post's result for timing, from its metrics history: what timing moves most on each platform.
 * - Socials: engagements (likes, comments, reposts and link clicks). LinkedIn gives no views for personal posts,
 *   and on X, Threads and Instagram engagements follow reach, which is what the hour changes.
 * - Blog: views (Google Analytics).
 * Uses the first reading taken 20 hours to 7 days after it went out (about a day in; the website read lands once a
 * day). A post with no reading in that window isn't counted: a reading taken months later (imported articles, whose
 * totals were read on import) says how old the post is and how it ranks in search, not what its hour did. A post
 * under 20 hours old isn't counted yet.
 */
export function sampleValue(platform: Platform, publishedAt: Date, captures: Capture[], now = new Date()): number | null {
  if (now.getTime() - publishedAt.getTime() < MIN_AGE_MS || captures.length === 0) return null;
  const sorted = [...captures].sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
  const at = sorted.find((c) => {
    const age = c.capturedAt.getTime() - publishedAt.getTime();
    return age >= MIN_AGE_MS && age <= MAX_READ_AGE_MS;
  });
  if (!at) return null;
  if (platform === "blog") return at.impressions && at.impressions > 0 ? at.impressions : null;
  const eng = (at.likes ?? 0) + (at.comments ?? 0) + (at.reposts ?? 0) + (at.clicks ?? 0);
  const anyNumber = [at.likes, at.comments, at.reposts, at.clicks, at.impressions].some((v) => v !== null);
  return anyNumber ? eng : null;
}

/** The owner's real (not dry run) published posts from the last year, with their results, per platform. */
export async function loadSamples(now = new Date()): Promise<Record<Platform, Sample[]>> {
  const db = getDb();
  const since = new Date(now.getTime() - 365 * 86_400_000);
  const pubs = await db
    .select({ id: schema.publications.id, platform: schema.publications.platform, publishedAt: schema.publications.publishedAt })
    .from(schema.publications)
    .where(
      and(
        inArray(schema.publications.status, ["published", "deleted"]),
        eq(schema.publications.dryRun, false),
        isNotNull(schema.publications.publishedAt),
        gte(schema.publications.publishedAt, since),
      ),
    );
  const out = Object.fromEntries(PLATFORMS.map((p) => [p, [] as Sample[]])) as Record<Platform, Sample[]>;
  if (!pubs.length) return out;
  const rows = await db
    .select({
      publicationId: schema.metrics.publicationId,
      capturedAt: schema.metrics.capturedAt,
      impressions: schema.metrics.impressions,
      likes: schema.metrics.likes,
      comments: schema.metrics.comments,
      reposts: schema.metrics.reposts,
      clicks: schema.metrics.clicks,
    })
    .from(schema.metrics)
    .where(inArray(schema.metrics.publicationId, pubs.map((p) => p.id)));
  const byPub = new Map<number, Capture[]>();
  for (const r of rows) byPub.set(r.publicationId, [...(byPub.get(r.publicationId) ?? []), r]);
  for (const p of pubs) {
    const v = sampleValue(p.platform, p.publishedAt!, byPub.get(p.id) ?? [], now);
    if (v !== null) out[p.platform].push({ publishedAt: p.publishedAt!, rate: v });
  }
  return out;
}

export type SuggestedTimes = {
  postType: PostType;
  audience: { label: string; weight: number }[];
  audienceConfirmed: boolean;
  ownPosts: Record<Platform, number>;
  platforms: Partial<Record<Platform, Suggestion[]>>;
};

/** Suggested times for each platform of a post. Socials of an article come after the blog's pick. */
export async function suggestedTimesFor(postId: number, now = new Date()): Promise<SuggestedTimes | null> {
  const db = getDb();
  const [post] = await db
    .select({ kind: schema.posts.kind, storyFirstSeenAt: schema.stories.firstSeenAt })
    .from(schema.posts)
    .leftJoin(schema.stories, eq(schema.stories.id, schema.posts.storyId))
    .where(eq(schema.posts.id, postId));
  if (!post) return null;
  const settings = await getSettings();
  const variants = await db.select({ platform: schema.variants.platform, enabled: schema.variants.enabled }).from(schema.variants).where(eq(schema.variants.postId, postId));
  const pubs = await db.select({ platform: schema.publications.platform, status: schema.publications.status, runAt: schema.publications.runAt, publishedAt: schema.publications.publishedAt }).from(schema.publications).where(eq(schema.publications.postId, postId));
  const samples = await loadSamples(now);
  const busy = await busyDays(postId, now);
  const postType = postTypeOf({ kind: post.kind, storyFirstSeenAt: post.storyFirstSeenAt, now });
  const audience = settings.schedule.audience;
  const hours = settings.schedule.postingHours;
  const platforms: Partial<Record<Platform, Suggestion[]>> = {};
  const has = (p: Platform) => variants.some((v) => v.platform === p && v.enabled) && settings.platforms.enabled[p] !== false && !(p === "blog" && post.kind !== "article");
  let blogAt: Date | null = null;
  const blogLive = pubs.find((p) => p.platform === "blog" && p.status === "published");
  if (has("blog") && !blogLive) {
    platforms.blog = suggestTimes({ platform: "blog", now, audience, samples: samples.blog, postType, avoidDays: busy.blog, hours });
    if (platforms.blog[0]) blogAt = new Date(platforms.blog[0].at);
  }
  // Each social's first pick is kept an hour clear of the ones before it, so they don't all go out at once.
  const taken: Date[] = [];
  for (const p of PLATFORMS) {
    if (p === "blog" || !has(p)) continue;
    const notBefore = blogAt && post.kind === "article" ? new Date(blogAt.getTime() + 15 * 60_000) : undefined;
    const out = suggestTimes({ platform: p, now, audience, samples: samples[p], postType, avoidDays: busy[p], avoidNear: taken, hours, ...(notBefore ? { notBefore } : {}) });
    platforms[p] = out;
    if (out[0]) taken.push(new Date(out[0].at));
  }
  return {
    postType,
    audience: audience.map((a) => ({ label: a.label, weight: a.weight })),
    audienceConfirmed: settings.schedule.audienceConfirmed,
    ownPosts: Object.fromEntries(PLATFORMS.map((p) => [p, samples[p].length])) as Record<Platform, number>,
    platforms,
  };
}
