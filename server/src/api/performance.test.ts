import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { resetTestDb } from "../test/db.js";
import { seedPost } from "../publishers/testkit.js";
import { extrasFrom, postPerformance } from "./performance.js";

beforeEach(resetTestDb);
afterAll(closeDb);

async function pub(postId: number, variantId: number, platform: Platform, extra: Partial<typeof schema.publications.$inferInsert> = {}) {
  const [p] = await getDb()
    .insert(schema.publications)
    .values({ postId, variantId, platform, contentHash: "h", idempotencyKey: `${platform}-${Math.random()}`, status: "published", dryRun: false, publishedAt: new Date("2026-12-10T08:00:00Z"), url: `https://example.com/${platform}`, ...extra })
    .returning();
  return p!;
}

async function metric(publicationId: number, at: string, v: Partial<typeof schema.metrics.$inferInsert>) {
  await getDb().insert(schema.metrics).values({ publicationId, capturedAt: new Date(at), ...v });
}

describe("post performance", () => {
  it("gives each platform its latest numbers, how they grew, and the extras", async () => {
    const s = await seedPost({ platforms: ["blog", "linkedin", "x", "instagram"] });
    const x = await pub(s.postId, s.variantIds.x!, "x");
    const li = await pub(s.postId, s.variantIds.linkedin!, "linkedin");
    const ig = await pub(s.postId, s.variantIds.instagram!, "instagram");
    const blog = await pub(s.postId, s.variantIds.blog!, "blog");
    await metric(x.id, "2026-12-10T10:00:00Z", { impressions: 100, likes: 2, comments: 0, reposts: 0 });
    await metric(x.id, "2026-12-11T08:00:00Z", { impressions: 400, likes: 10, comments: 2, reposts: 3, raw: { retweet_count: 2, quote_count: 1, bookmark_count: 4 } });
    await metric(li.id, "2026-12-11T08:00:00Z", { likes: 30, comments: 5 });
    await metric(ig.id, "2026-12-11T08:00:00Z", {
      impressions: 600,
      likes: 20,
      comments: 1,
      reposts: 2,
      raw: { data: [{ name: "reach", values: [{ value: 450 }] }, { name: "saved", total_value: { value: 7 } }] },
    });
    // blog published but no numbers yet

    const r = await postPerformance(s.postId);
    expect(r.platforms.map((p) => p.platform)).toEqual(["instagram", "x", "linkedin", "blog"]);
    const xp = r.platforms.find((p) => p.platform === "x")!;
    expect(xp.history.map((h) => h.impressions)).toEqual([100, 400]);
    expect(xp.latest?.likes).toBe(10);
    expect(xp.extras).toEqual([
      { label: "Reposts", value: 2 },
      { label: "Quotes", value: 1 },
      { label: "Bookmarks", value: 4 },
    ]);
    expect(r.platforms.find((p) => p.platform === "instagram")!.extras).toEqual([
      { label: "Accounts reached", value: 450 },
      { label: "Saves", value: 7 },
    ]);
    expect(r.platforms.find((p) => p.platform === "linkedin")!.note).toMatch(/doesn't share views/);
    expect(r.platforms.find((p) => p.platform === "blog")!.note).toMatch(/daily read/);
    expect(r.totals).toMatchObject({ impressions: 1000, likes: 60, comments: 8, reposts: 5, engagement: 73 });
    // Rate counts only platforms with views: (10+2+3 + 20+1+2) / 1000
    expect(r.totals.rate).toBeCloseTo(0.038);
    expect(r.lastCapturedAt?.toISOString()).toBe("2026-12-11T08:00:00.000Z");
  });

  it("keeps the live try per platform and leaves test runs out of the totals", async () => {
    const s = await seedPost({ platforms: ["x", "threads"] });
    await pub(s.postId, s.variantIds.x!, "x", { status: "failed", url: null });
    const live = await pub(s.postId, s.variantIds.x!, "x");
    const dry = await pub(s.postId, s.variantIds.threads!, "threads", { dryRun: true });
    await metric(live.id, "2026-12-11T08:00:00Z", { impressions: 50 });
    await metric(dry.id, "2026-12-11T08:00:00Z", { impressions: 999 });
    const r = await postPerformance(s.postId);
    expect(r.platforms).toHaveLength(2);
    expect(r.platforms.find((p) => p.platform === "x")!.publicationId).toBe(live.id);
    expect(r.platforms.find((p) => p.platform === "threads")!.note).toMatch(/test run/);
    expect(r.totals.impressions).toBe(50);
  });

  it("reads website numbers for an article", () => {
    expect(extrasFrom("blog", { source: "site-metrics", ga: { views: 90, users: 60, sessions: 70, engagementSeconds: 4200 }, searchConsole: { clicks: 9, impressions: 300, position: 11.4 } })).toEqual([
      { label: "Readers", value: 60 },
      { label: "Visits", value: 70 },
      { label: "Time per visit", value: 60, format: "seconds" },
      { label: "Shown in Google", value: 300 },
      { label: "Clicks from Google", value: 9 },
      { label: "Average Google position", value: 11.4, format: "position" },
    ]);
    expect(extrasFrom("x", null)).toEqual([]);
  });
});
