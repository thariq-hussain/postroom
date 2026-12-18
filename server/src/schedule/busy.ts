import { and, gte, inArray, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { PLATFORMS, type Platform } from "../db/schema.js";
import { zonedDate } from "../publishers/util.js";

/**
 * Local days (app time zone) that already have a post on each platform: another post's publication that is
 * queued, going out, or out for real. A new approval's default time skips these days, so a second post
 * approved for today goes out at the next free day's best time (the owner can still pick Now or a time).
 */
export async function busyDays(excludePostId: number, now = new Date()): Promise<Record<Platform, Set<string>>> {
  const since = new Date(now.getTime() - 36 * 3_600_000);
  const rows = await getDb()
    .select({
      platform: schema.publications.platform,
      status: schema.publications.status,
      dryRun: schema.publications.dryRun,
      runAt: schema.publications.runAt,
      publishedAt: schema.publications.publishedAt,
    })
    .from(schema.publications)
    .where(
      and(
        ne(schema.publications.postId, excludePostId),
        inArray(schema.publications.status, ["pending", "publishing", "published", "unknown"]),
        or(gte(schema.publications.runAt, since), gte(schema.publications.publishedAt, since)),
      ),
    )
    .orderBy(sql`${schema.publications.id}`);
  const out = Object.fromEntries(PLATFORMS.map((p) => [p, new Set<string>()])) as Record<Platform, Set<string>>;
  for (const r of rows) {
    // A finished dry run posted nothing, so it holds no day. Queued rows count whatever their flag says,
    // because the flag is only settled when they go out.
    if ((r.status === "published" || r.status === "unknown") && r.dryRun) continue;
    const at = r.status === "published" || r.status === "unknown" ? (r.publishedAt ?? r.runAt) : r.runAt;
    if (at) out[r.platform].add(zonedDate(at));
  }
  return out;
}
