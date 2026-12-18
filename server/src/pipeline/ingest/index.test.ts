import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb } from "../../test/db.js";
import { closeDb, getDb, schema } from "../../db/client.js";
import { saveAccount } from "../../lib/accounts.js";
import { ingestAll, ingestSource, MAX_ENRICH_PER_RUN } from "./index.js";
import { routedFetch, rssFixture } from "./testkit.js";
import { seedDefaults, DEFAULT_SOURCES } from "../../db/seed.js";

async function addSource(v: Partial<typeof schema.sources.$inferInsert> & { kind: (typeof schema.sources.$inferInsert)["kind"]; url: string }) {
  const [row] = await getDb().insert(schema.sources).values({ name: v.kind, ...v }).returning();
  return row!;
}

const longSummary = "x".repeat(500);

describe("ingest", () => {
  beforeEach(resetTestDb);
  afterEach(() => vi.unstubAllGlobals());
  afterAll(closeDb);

  it("stores new items, drops old ones and dedupes on the canonical URL across sources", async () => {
    const a = await addSource({ kind: "rss", url: "https://feed-a.test/rss" });
    const b = await addSource({ kind: "rss", url: "https://feed-b.test/rss" });
    const { fetch } = routedFetch([
      {
        match: "https://feed-a.test/rss",
        body: rssFixture([
          { title: "Story one", link: "https://news.test/one?utm_source=a", hoursAgo: 1, description: longSummary },
          { title: "Story one again", link: "https://www.news.test/one/", hoursAgo: 1, description: longSummary },
          { title: "Too old", link: "https://news.test/old", hoursAgo: 24 * 4, description: longSummary },
        ]),
      },
      {
        match: "https://feed-b.test/rss",
        body: rssFixture([
          { title: "Story one (b)", link: "https://news.test/one#comments", hoursAgo: 2, description: longSummary },
          { title: "Story two", link: "https://news.test/two", hoursAgo: 2, description: longSummary },
        ]),
      },
    ]);
    vi.stubGlobal("fetch", fetch);
    expect((await ingestSource(a.id)).newItems).toBe(1);
    expect((await ingestSource(b.id)).newItems).toBe(1);
    const rows = await getDb().select().from(schema.items);
    expect(rows.map((r) => r.canonicalUrl).sort()).toEqual(["https://news.test/one", "https://news.test/two"]);
    const [src] = await getDb().select().from(schema.sources).where(eq(schema.sources.id, a.id));
    expect(src!.lastFetchedAt).toBeInstanceOf(Date);
    expect(src!.consecutiveFailures).toBe(0);
  });

  it("raises sourceScore when a known URL shows up again with engagement", async () => {
    const r = await addSource({ kind: "rss", url: "https://feed-a.test/rss" });
    const red = await addSource({ kind: "reddit", url: "https://www.reddit.com/r/LocalLLaMA/" });
    vi.stubGlobal(
      "fetch",
      routedFetch([
        { match: "https://feed-a.test/rss", body: rssFixture([{ title: "Qwen", link: "https://news.test/qwen", hoursAgo: 1, description: longSummary }]) },
        {
          match: "https://www.reddit.com/r/LocalLLaMA/top.json",
          body: { data: { children: [{ data: { title: "Qwen!", url: "https://news.test/qwen?utm_source=reddit", domain: "news.test", score: 500, created_utc: Date.now() / 1000 } }] } },
        },
      ]).fetch,
    );
    await ingestSource(r.id);
    expect((await ingestSource(red.id)).newItems).toBe(0);
    const [item] = await getDb().select().from(schema.items);
    expect(item!.sourceScore).toBe(500);
  });

  it("tracks failures and warns after 3 in a row, without stopping other sources", async () => {
    const bad = await addSource({ kind: "rss", url: "https://broken.test/rss" });
    await addSource({ kind: "hn", url: "https://news.ycombinator.com/", config: { mode: "front_page" } });
    vi.stubGlobal(
      "fetch",
      routedFetch([
        { match: "https://broken.test/rss", status: 500, body: "oops" },
        { match: "https://hn.algolia.com/api/v1/search?tags=front_page", body: { hits: [{ objectID: "9", title: "HN thing", url: "https://hn-linked.test/x", points: 10, created_at: new Date().toISOString() }] } },
        { match: "https://hn-linked.test/", status: 404, body: "nope" },
      ]).fetch,
    );
    const first = await ingestAll();
    expect(first).toEqual({ sources: 2, newItems: 1 });
    await ingestSource(bad.id);
    let events = await getDb().select().from(schema.events).where(eq(schema.events.type, "source.failing"));
    expect(events).toHaveLength(0);
    const r = await ingestSource(bad.id);
    expect(r.error).toMatch(/HTTP 500/);
    const [src] = await getDb().select().from(schema.sources).where(eq(schema.sources.id, bad.id));
    expect(src!.consecutiveFailures).toBe(3);
    expect(src!.lastError).toMatch(/HTTP 500 from broken.test/);
    events = await getDb().select().from(schema.events).where(eq(schema.events.type, "source.failing"));
    expect(events).toHaveLength(1);
    expect(events[0]!.level).toBe("warn");
  });

  it("skips NewsAPI quietly without a key and uses the key header when present", async () => {
    const src = await addSource({ kind: "newsapi", url: "https://newsapi.org/v2/everything", config: { query: "flowkit" } });
    const routes = routedFetch([
      { match: "https://newsapi.org/v2/everything", body: { status: "ok", articles: [{ title: "flowkit 2.0", url: "https://n.test/a", description: longSummary, publishedAt: new Date().toISOString() }] } },
    ]);
    vi.stubGlobal("fetch", routes.fetch);
    expect(await ingestSource(src.id)).toEqual({ newItems: 0 });
    expect(routes.calls).toHaveLength(0);
    const [row] = await getDb().select().from(schema.sources).where(eq(schema.sources.id, src.id));
    expect(row!.consecutiveFailures).toBe(0);

    await saveAccount("newsapi", { secret: { apiKey: "test-key" } });
    expect((await ingestSource(src.id)).newItems).toBe(1);
    expect(routes.calls[0]).not.toContain("test-key");
  });

  it("parses GitHub search across topics with the token header", async () => {
    const src = await addSource({ kind: "github", url: "https://api.github.com/search/repositories", config: { topics: ["llm", "mcp"], minStars: 10 } });
    await saveAccount("github", { secret: { token: "gh-test" } });
    const seenAuth: string[] = [];
    const base = routedFetch([
      {
        match: "https://api.github.com/search/repositories",
        body: { items: [{ full_name: "a/b", html_url: "https://github.com/a/b", description: "MCP server", stargazers_count: 50, pushed_at: new Date().toISOString() }] },
      },
    ]);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      seenAuth.push(String((init?.headers as Record<string, string>)?.Authorization));
      return base.fetch(url, init);
    });
    expect((await ingestSource(src.id)).newItems).toBe(1);
    expect(base.calls).toHaveLength(2);
    expect(seenAuth.every((h) => h === "Bearer gh-test")).toBe(true);
  });

  it("enriches short summaries with Readability, at most 10 per run, never failing on fetch errors", async () => {
    const src = await addSource({ kind: "rss", url: "https://feed-a.test/rss" });
    const entries = Array.from({ length: 13 }, (_, i) => ({ title: `Item ${i}`, link: `https://site.test/p${i}`, hoursAgo: 1, description: "short" }));
    const para = "This is the real article body about running agents locally with Ollama and flowkit. ".repeat(10);
    const routes = routedFetch([
      { match: "https://feed-a.test/rss", body: rssFixture(entries) },
      { match: "https://site.test/p0", status: 500, body: "down" },
      { match: /^https:\/\/site\.test\/p\d+$/, type: "text/html", body: `<html><head><title>T</title></head><body><article><p>${para}</p><p>${para}</p></article></body></html>` },
    ]);
    vi.stubGlobal("fetch", routes.fetch);
    expect((await ingestSource(src.id)).newItems).toBe(13);
    const pageCalls = routes.calls.filter((u) => u.startsWith("https://site.test/"));
    expect(pageCalls).toHaveLength(MAX_ENRICH_PER_RUN);
    const rows = await getDb().select().from(schema.items);
    const enriched = rows.filter((r) => r.summary.includes("real article body"));
    expect(enriched).toHaveLength(MAX_ENRICH_PER_RUN - 1);
    expect(enriched.every((r) => r.summary.length <= 1500)).toBe(true);
  });

  it("seeds default sources once", async () => {
    await seedDefaults();
    await seedDefaults();
    const rows = await getDb().select().from(schema.sources);
    expect(rows).toHaveLength(DEFAULT_SOURCES.length);
    expect(rows.some((r) => r.kind === "reddit" && r.name === "r/LocalLLaMA")).toBe(true);
  });
});
