import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { saveAccount } from "../lib/accounts.js";
import { setWebsiteFetch } from "../lib/website.js";
import { seedPost } from "../publishers/testkit.js";
import { articleSlug, pullSiteMetrics } from "./site-metrics.js";

beforeEach(resetTestDb);
afterEach(() => setWebsiteFetch());
afterAll(closeDb);

const gaRows = [
  { path: "/articles/agent-prs/", views: 120, users: 90 },
  { path: "/articles/agent-prs", views: 30, users: 20 },
  { path: "/articles/old-import", views: 400, users: 310 },
  { path: "/about", views: 999, users: 900 },
];

function fakeGoogle(seen: string[]) {
  setWebsiteFetch(async (url, init) => {
    seen.push(url);
    if (url.startsWith("https://oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "GA-ACCESS" }));
    if (url.includes(":runReport")) {
      expect(init?.headers?.Authorization).toBe("Bearer GA-ACCESS");
      return new Response(
        JSON.stringify({
          rowCount: gaRows.length,
          rows: gaRows.map((r) => ({ dimensionValues: [{ value: r.path }], metricValues: [{ value: String(r.views) }, { value: String(r.users) }, { value: "1" }, { value: "60" }] })),
        }),
      );
    }
    return new Response("{}", { status: 404 });
  });
}

describe("pullSiteMetrics", () => {
  it("reads the slug from a path, a URL or neither", () => {
    expect(articleSlug("https://example.com/articles/agent-prs/?ref=x")).toBe("agent-prs");
    expect(articleSlug("/articles/agent-prs")).toBe("agent-prs");
    expect(articleSlug("/about")).toBe("");
  });

  it("writes one row per article with Google Analytics views, once a day, and skips Search Console when not connected", async () => {
    await saveAccount("google_analytics", { secret: { refreshToken: "R", clientId: "C", clientSecret: "S" }, meta: { propertyId: "123456" } });
    const a = await seedPost({ kind: "social_only", platforms: ["blog"] });
    const b = await seedPost({ kind: "social_only", platforms: ["blog"] });
    const base = { contentHash: "h", status: "published" as const, platform: "blog" as const, dryRun: false };
    const [live] = await getDb()
      .insert(schema.publications)
      .values({ ...base, postId: a.postId, variantId: a.variantIds.blog!, idempotencyKey: "a", url: "https://example.com/articles/agent-prs", publishedAt: new Date() })
      .returning();
    const [imported] = await getDb()
      .insert(schema.publications)
      .values({ ...base, postId: b.postId, variantId: b.variantIds.blog!, idempotencyKey: "backfill:blog:old-import", publishedAt: new Date("2025-09-01") })
      .returning();

    const seen: string[] = [];
    fakeGoogle(seen);
    const r = await pullSiteMetrics();
    expect(r).toMatchObject({ articles: 2, written: 2, ga: "2 articles" });
    expect(r.searchConsole).toMatch(/^skipped/);
    const rows = await getDb().select().from(schema.metrics);
    const byPub = new Map(rows.map((m) => [m.publicationId, m]));
    expect(byPub.get(live!.id)?.impressions).toBe(150); // both paths of the same article
    expect(byPub.get(imported!.id)?.impressions).toBe(400);
    expect(byPub.get(imported!.id)?.raw).toMatchObject({ source: "site-metrics", ga: { views: 400, users: 310 } });
    expect(seen.some((u) => u.includes("properties/123456:runReport"))).toBe(true);

    // A second run the same day adds nothing.
    expect((await pullSiteMetrics()).written).toBe(0);
    expect(await getDb().select().from(schema.metrics)).toHaveLength(2);
    expect((await getDb().select().from(schema.events)).filter((e) => e.type === "metrics.site")).toHaveLength(2);
  });

  it("writes nothing and says why when no analytics are connected", async () => {
    const a = await seedPost({ kind: "social_only", platforms: ["blog"] });
    await getDb()
      .insert(schema.publications)
      .values({ contentHash: "h", status: "published", platform: "blog", dryRun: false, postId: a.postId, variantId: a.variantIds.blog!, idempotencyKey: "a", url: "/articles/x", publishedAt: new Date() });
    const r = await pullSiteMetrics();
    expect(r).toMatchObject({ articles: 1, written: 0 });
    expect(r.ga).toMatch(/^skipped: Google Analytics is not connected/);
  });
});
