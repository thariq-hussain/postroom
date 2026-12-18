import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { logger } from "../lib/logger.js";
import { fetchReadable } from "./ingest/readable.js";
import type { FetchFn } from "./ingest/types.js";

/**
 * A picture for each shortlisted story, drawn behind the top of its card.
 *
 * First a picture the source itself gave (feed media, Reddit preview, NewsAPI image, GitHub's social card),
 * else the og:image of the story's first two links. Only https pictures, so the app never loads mixed
 * content. Each story is looked up once (image_checked_at), with or without a result.
 */

let fetchImpl: FetchFn | undefined;
/** Tests inject a fetch. */
export function setStoryImageFetch(f: FetchFn | undefined): void {
  fetchImpl = f;
}

export function usableImage(u: unknown): string | null {
  if (typeof u !== "string") return null;
  const s = u.trim();
  if (!/^https:\/\/[^\s"'<>]+$/i.test(s) || s.length > 2000) return null;
  // Tracking pixels and site icons make poor backgrounds.
  if (/(?:pixel|spacer|favicon|1x1)\.(?:gif|png)(?:\?|$)/i.test(s)) return null;
  return s;
}

export async function findStoryImages(opts: { limit?: number } = {}): Promise<{ checked: number; found: number }> {
  const db = getDb();
  const rows = await db
    .select({ id: schema.stories.id })
    .from(schema.stories)
    .where(and(inArray(schema.stories.status, ["shortlisted", "picked"]), isNull(schema.stories.imageCheckedAt)))
    .orderBy(desc(schema.stories.score))
    .limit(opts.limit ?? 12);
  const fetchFn: FetchFn = fetchImpl ?? ((...a) => fetch(...a));
  let found = 0;
  for (const { id } of rows) {
    let image: string | null = null;
    try {
      const items = await db
        .select({ url: schema.items.url, raw: schema.items.raw })
        .from(schema.items)
        .where(eq(schema.items.storyId, id))
        .orderBy(desc(schema.items.sourceScore), desc(schema.items.publishedAt))
        .limit(6);
      for (const it of items) {
        image = usableImage((it.raw as Record<string, unknown>)?.image);
        if (image) break;
      }
      if (!image) {
        for (const it of items.slice(0, 2)) {
          const page = await fetchReadable(fetchFn, it.url);
          image = usableImage(page?.image);
          if (image) break;
        }
      }
    } catch (err) {
      logger.warn({ storyId: id, err: err instanceof Error ? err.message : String(err) }, "story image lookup failed");
    }
    if (image) found++;
    await db.update(schema.stories).set({ imageUrl: image, imageCheckedAt: new Date() }).where(eq(schema.stories.id, id));
  }
  return { checked: rows.length, found };
}
