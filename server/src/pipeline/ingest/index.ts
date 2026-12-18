import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { recordEvent } from "../../lib/events.js";
import { logger } from "../../lib/logger.js";
import { canonicalizeUrl } from "./canonical.js";
import { githubAdapter } from "./github.js";
import { hnAdapter } from "./hn.js";
import { manualAdapter } from "./manual.js";
import { newsapiAdapter } from "./newsapi.js";
import { fetchReadable } from "./readable.js";
import { redditAdapter } from "./reddit.js";
import { rssAdapter } from "./rss.js";
import { truncate } from "./text.js";
import { SkipSourceError, type Adapter, type AdapterContext, type FetchFn, type RawItem, type SourceRow } from "./types.js";

export { canonicalizeUrl } from "./canonical.js";
export type { RawItem, SourceRow } from "./types.js";

/** Items older than this are ignored at ingest. */
export const MAX_ITEM_AGE_MS = 3 * 86400_000;
/** Pages fetched for a better summary per run (ingestAll shares one budget across sources). */
export const MAX_ENRICH_PER_RUN = 10;
/** Consecutive failures before a "source.failing" warning. */
export const FAILURE_WARN_AFTER = 3;

const ADAPTERS: Partial<Record<SourceRow["kind"], Adapter>> = {
  rss: rssAdapter,
  reddit: redditAdapter,
  hn: hnAdapter,
  newsapi: newsapiAdapter,
  github: githubAdapter,
  manual: manualAdapter,
};

/** Fetch overridable by tests; defaults to global fetch at call time (so vi.stubGlobal works). */
let fetchOverride: FetchFn | undefined;
export function setIngestFetch(f: FetchFn | undefined): void {
  fetchOverride = f;
}
function ctx(): AdapterContext {
  return { fetch: fetchOverride ?? ((...args) => fetch(...args)), now: new Date() };
}

/**
 * Fetch and normalize a source without saving anything. Used by ingest and by the
 * "test source" button in the API. Drops items older than 3 days and in-batch duplicates.
 */
export async function fetchSourceItems(source: SourceRow, c: AdapterContext = ctx()): Promise<(RawItem & { canonicalUrl: string })[]> {
  const adapter = ADAPTERS[source.kind];
  if (!adapter) throw new SkipSourceError(`no adapter for kind ${source.kind}`);
  const raw = await adapter(source, c);
  const cutoff = c.now.getTime() - MAX_ITEM_AGE_MS;
  const seen = new Set<string>();
  const out: (RawItem & { canonicalUrl: string })[] = [];
  for (const it of raw) {
    if (!it.url || !it.title) continue;
    if (it.publishedAt && it.publishedAt.getTime() < cutoff) continue;
    // Future dates from bad feeds are clamped to now so they don't sort forever on top.
    const publishedAt = it.publishedAt && it.publishedAt.getTime() > c.now.getTime() + 3600_000 ? c.now : it.publishedAt ?? null;
    const canonicalUrl = canonicalizeUrl(it.url);
    if (seen.has(canonicalUrl)) continue;
    seen.add(canonicalUrl);
    out.push({ ...it, publishedAt, canonicalUrl });
  }
  return out;
}

type EnrichBudget = { left: number };

/** Hosts whose pages are discussions or repos, not articles worth running Readability on. */
const NO_ENRICH_HOST = /(^|\.)(reddit\.com|redd\.it|news\.ycombinator\.com|github\.com|x\.com|twitter\.com|youtube\.com|youtu\.be)$/;

function wantsEnrichment(it: { canonicalUrl: string; summary: string }): boolean {
  if (it.summary.length >= 400) return false;
  try {
    return !NO_ENRICH_HOST.test(new URL(it.canonicalUrl).hostname);
  } catch {
    return false;
  }
}

async function enrichNewItems(rows: { id: number; canonicalUrl: string; url: string; summary: string }[], budget: EnrichBudget, c: AdapterContext): Promise<void> {
  for (const row of rows) {
    if (budget.left <= 0) return;
    if (!wantsEnrichment(row)) continue;
    budget.left -= 1;
    const page = await fetchReadable(c.fetch, row.url);
    const text = page?.text || page?.excerpt;
    if (!text || text.length <= row.summary.length) continue;
    try {
      await getDb()
        .update(schema.items)
        .set({ summary: truncate(text, 1500) })
        .where(eq(schema.items.id, row.id));
    } catch (err) {
      logger.warn({ err, itemId: row.id }, "item enrichment update failed");
    }
  }
}

async function markSuccess(sourceId: number): Promise<void> {
  await getDb()
    .update(schema.sources)
    .set({ lastFetchedAt: new Date(), lastError: null, consecutiveFailures: 0 })
    .where(eq(schema.sources.id, sourceId));
}

async function markFailure(source: SourceRow, err: unknown): Promise<void> {
  const message = truncate(err instanceof Error ? err.message : String(err), 500);
  const [row] = await getDb()
    .update(schema.sources)
    .set({ lastError: message, consecutiveFailures: sql`${schema.sources.consecutiveFailures} + 1` })
    .where(eq(schema.sources.id, source.id))
    .returning({ failures: schema.sources.consecutiveFailures });
  const failures = row?.failures ?? source.consecutiveFailures + 1;
  logger.warn({ sourceId: source.id, kind: source.kind, failures, error: message }, "source fetch failed");
  // Warn on the 3rd failure in a row, then about once a day (12 runs at the 2h cadence).
  if (failures >= FAILURE_WARN_AFTER && (failures - FAILURE_WARN_AFTER) % 12 === 0) {
    await recordEvent({
      type: "source.failing",
      level: "warn",
      entity: "source",
      entityId: source.id,
      data: { name: source.name, kind: source.kind, failures, error: message },
    });
  }
}

async function ingestRow(source: SourceRow, budget: EnrichBudget): Promise<{ newItems: number; error?: string; skipped?: boolean }> {
  if (!source.enabled) return { newItems: 0, skipped: true };
  const c = ctx();
  let fetched: (RawItem & { canonicalUrl: string })[];
  try {
    fetched = await fetchSourceItems(source, c);
  } catch (err) {
    if (err instanceof SkipSourceError) {
      logger.info({ sourceId: source.id, reason: err.message }, "source skipped");
      return { newItems: 0, skipped: true };
    }
    await markFailure(source, err);
    return { newItems: 0, error: err instanceof Error ? err.message : String(err) };
  }

  const db = getDb();
  let inserted: { id: number; canonicalUrl: string; url: string; summary: string }[] = [];
  if (fetched.length) {
    inserted = await db
      .insert(schema.items)
      .values(
        fetched.map((it) => ({
          sourceId: source.id,
          url: it.url,
          canonicalUrl: it.canonicalUrl,
          title: it.title,
          summary: it.summary ?? "",
          author: it.author ?? null,
          publishedAt: it.publishedAt ?? null,
          raw: { ...(it.raw ?? {}), sourceKind: source.kind },
          sourceScore: it.sourceScore ?? null,
        })),
      )
      .onConflictDoNothing({ target: schema.items.canonicalUrl })
      .returning({ id: schema.items.id, canonicalUrl: schema.items.canonicalUrl, url: schema.items.url, summary: schema.items.summary });

    // An item we already had may now carry engagement (for example an article later posted to Reddit).
    const insertedUrls = new Set(inserted.map((r) => r.canonicalUrl));
    for (const it of fetched) {
      if (insertedUrls.has(it.canonicalUrl) || it.sourceScore == null) continue;
      await db
        .update(schema.items)
        .set({ sourceScore: it.sourceScore })
        .where(
          and(
            eq(schema.items.canonicalUrl, it.canonicalUrl),
            or(isNull(schema.items.sourceScore), lt(schema.items.sourceScore, it.sourceScore)),
          ),
        );
    }
  }

  await markSuccess(source.id);
  await enrichNewItems(inserted, budget, c);
  return { newItems: inserted.length };
}

/** Fetch one source and store new items. Never throws on a fetch error: the failure is recorded on the source. */
export async function ingestSource(sourceId: number): Promise<{ newItems: number; error?: string }> {
  const [source] = await getDb().select().from(schema.sources).where(eq(schema.sources.id, sourceId));
  if (!source) throw new Error(`source ${sourceId} not found`);
  const res = await ingestRow(source, { left: MAX_ENRICH_PER_RUN });
  return res.error ? { newItems: res.newItems, error: res.error } : { newItems: res.newItems };
}

/** Fetch every enabled source (4 at a time). One source failing never stops the others. */
export async function ingestAll(): Promise<{ sources: number; newItems: number }> {
  const list = await getDb().select().from(schema.sources).where(eq(schema.sources.enabled, true)).orderBy(schema.sources.id);
  const budget: EnrichBudget = { left: MAX_ENRICH_PER_RUN };
  let newItems = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const source = list[next++]!;
      try {
        const r = await ingestRow(source, budget);
        newItems += r.newItems;
        if (r.error) failed += 1;
      } catch (err) {
        failed += 1;
        logger.error({ err, sourceId: source.id }, "ingest crashed for source");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
  await recordEvent({ type: "ingest.done", data: { sources: list.length, newItems, failed } });
  return { sources: list.length, newItems };
}

