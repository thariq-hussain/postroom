import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { testEnqueued, JOBS } from "../jobs/queue.js";
import { updateSetting, getSettings } from "../lib/settings.js";
import { seedPost } from "../publishers/testkit.js";
import { nextSlot } from "../publishers/util.js";
import { approvePost, contentHashFor, revokeApprovals, setSchedule } from "./approve.js";
import { suggestedTimesFor } from "../schedule/data.js";

const db = () => getDb();

describe("approval hashes", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterAll(closeDb);

  it("is deterministic and changes on any edit of what is sent", async () => {
    const { postId, variantIds, assets } = await seedPost();
    const h1 = await contentHashFor(postId, "linkedin");
    expect(await contentHashFor(postId, "linkedin")).toBe(h1);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);

    await db().update(schema.variants).set({ body: "edited" }).where(eq(schema.variants.id, variantIds.linkedin!));
    const h2 = await contentHashFor(postId, "linkedin");
    expect(h2).not.toBe(h1);

    await db().update(schema.variants).set({ extras: { firstComment: "new comment" } }).where(eq(schema.variants.id, variantIds.linkedin!));
    const h3 = await contentHashFor(postId, "linkedin");
    expect(h3).not.toBe(h2);

    // Key order in extras does not matter.
    await db().update(schema.variants).set({ extras: { hashtags: ["a"], firstComment: "c" } }).where(eq(schema.variants.id, variantIds.linkedin!));
    const h4 = await contentHashFor(postId, "linkedin");
    await db().update(schema.variants).set({ extras: { firstComment: "c", hashtags: ["a"] } }).where(eq(schema.variants.id, variantIds.linkedin!));
    expect(await contentHashFor(postId, "linkedin")).toBe(h4);

    // A new image changes it.
    const li = assets.find((a) => a.kind === "linkedin")!;
    await db().update(schema.assets).set({ sha256: "f".repeat(64) }).where(eq(schema.assets.id, li.id));
    expect(await contentHashFor(postId, "linkedin")).not.toBe(h4);
  });

  it("blog hash covers title and body; social hashes do not depend on the title", async () => {
    const { postId } = await seedPost();
    const blog1 = await contentHashFor(postId, "blog");
    const x1 = await contentHashFor(postId, "x");
    await db().update(schema.posts).set({ title: "A new title" }).where(eq(schema.posts.id, postId));
    expect(await contentHashFor(postId, "blog")).not.toBe(blog1);
    expect(await contentHashFor(postId, "x")).toBe(x1);
    await db().update(schema.posts).set({ slug: "new-slug" }).where(eq(schema.posts.id, postId));
    expect(await contentHashFor(postId, "x")).not.toBe(x1); // the link in the post changes
  });
});

describe("approvePost and scheduling", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterEach(() => vi.useRealTimers());
  afterAll(closeDb);

  it("refuses posts that are not in review", async () => {
    const { postId } = await seedPost({ status: "draft" });
    await expect(approvePost(postId, { via: "web" })).rejects.toThrow(/in review/);
  });

  it("requires the blog when approving socials of an article", async () => {
    const { postId } = await seedPost();
    await expect(approvePost(postId, { via: "web", platforms: ["linkedin"] })).rejects.toThrow(/blog/);
  });

  it("creates approvals and publications, enqueues each with runAt and the idempotency key", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T04:00:00Z")); // 08:00 local (UTC+4)
    const { postId } = await seedPost();
    const { scheduled } = await approvePost(postId, { via: "telegram" });
    const at = Object.fromEntries(scheduled.map((s) => [s.platform, s.runAt.toISOString()]));
    expect(at).toEqual({
      blog: "2026-12-15T05:00:00.000Z", // 09:00 local
      linkedin: "2026-12-15T05:30:00.000Z", // 09:30, at least 15 min after the blog
      x: "2026-12-15T06:00:00.000Z", // 10:00
      threads: "2026-12-15T08:30:00.000Z", // 12:30
      instagram: "2026-12-15T15:00:00.000Z", // 19:00
    });
    const approvals = await db().select().from(schema.approvals).where(eq(schema.approvals.postId, postId));
    expect(approvals).toHaveLength(5);
    const pubs = await db().select().from(schema.publications).where(eq(schema.publications.postId, postId));
    expect(pubs).toHaveLength(5);
    for (const p of pubs) {
      expect(p.status).toBe("pending");
      expect(p.idempotencyKey).toBe(`${postId}:${p.platform}:${p.contentHash}`);
      expect(p.contentHash).toBe(approvals.find((a) => a.platform === p.platform)!.contentHash);
      const job = testEnqueued.find((j) => (j.data as { publicationId: number }).publicationId === p.id)!;
      expect(job.name).toBe(JOBS.publishVariant);
      expect(job.opts?.singletonKey).toBe(p.idempotencyKey);
      expect(job.opts?.startAfter).toEqual(p.runAt);
      expect(job.opts?.retryLimit).toBe(0);
    }
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("scheduled");
  });

  it("is idempotent when the same content is approved twice", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    await approvePost(postId, { via: "web" });
    const pubs = await db().select().from(schema.publications).where(eq(schema.publications.postId, postId));
    expect(pubs).toHaveLength(1);
  });

  it("a newer approval of edited content supersedes the old pending publication", async () => {
    const { postId, variantIds } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    await db().update(schema.variants).set({ body: "edited" }).where(eq(schema.variants.id, variantIds.x!));
    await approvePost(postId, { via: "web" });
    const pubs = await db().select().from(schema.publications).where(eq(schema.publications.postId, postId)).orderBy(schema.publications.id);
    expect(pubs.map((p) => p.status)).toEqual(["failed", "pending"]);
    expect(pubs[0]!.error).toBe("superseded by a newer approval");
  });

  it("uses `at` and marks the post approved when it is now", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["linkedin", "x"] });
    const at = new Date(Date.now() - 1000);
    const { scheduled } = await approvePost(postId, { via: "web", at });
    expect(scheduled.every((s) => s.runAt.getTime() === at.getTime())).toBe(true);
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("approved");
  });

  it("revokeApprovals voids approvals and cancels pending publications", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["linkedin", "x"] });
    await approvePost(postId, { via: "web" });
    await revokeApprovals(postId, "edited in web");
    const approvals = await db().select().from(schema.approvals).where(eq(schema.approvals.postId, postId));
    expect(approvals.every((a) => a.revokedAt)).toBe(true);
    const pubs = await db().select().from(schema.publications).where(eq(schema.publications.postId, postId));
    expect(pubs.every((p) => p.status === "failed" && p.error === "approval revoked")).toBe(true);
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("in_review");
  });

  it("setSchedule moves a pending publication and enqueues a new job", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    testEnqueued.length = 0;
    const when = new Date("2027-01-04T06:00:00Z");
    await setSchedule(postId, "x", when);
    const [pub] = await db().select().from(schema.publications).where(eq(schema.publications.postId, postId));
    expect(pub!.runAt).toEqual(when);
    expect(testEnqueued[0]!.opts?.startAfter).toEqual(when);
    await expect(setSchedule(postId, "linkedin", when)).rejects.toThrow(/no pending/);
  });
});

describe("one post per platform per day", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterEach(() => vi.useRealTimers());
  afterAll(closeDb);

  const times = (scheduled: { platform: string; runAt: Date }[]) =>
    Object.fromEntries(scheduled.map((s) => [s.platform, s.runAt.toISOString()]));

  it("moves a second post approved for today to the next free day, platform by platform", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T04:00:00Z")); // 08:00 local (UTC+4)
    const first = await seedPost({ slug: "first-post" });
    await approvePost(first.postId, { via: "web" });

    const second = await seedPost({ slug: "second-post" });
    expect(times((await approvePost(second.postId, { via: "web" })).scheduled)).toEqual({
      blog: "2026-12-16T05:00:00.000Z",
      linkedin: "2026-12-16T05:30:00.000Z",
      x: "2026-12-16T06:00:00.000Z",
      threads: "2026-12-16T08:30:00.000Z",
      instagram: "2026-12-16T15:00:00.000Z",
    });

    const third = await seedPost({ slug: "third-post" });
    expect(times((await approvePost(third.postId, { via: "web" })).scheduled).blog).toBe("2026-12-17T05:00:00.000Z");
  });

  it("only moves the platforms that are taken that day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T04:00:00Z"));
    const first = await seedPost({ slug: "first-post", kind: "social_only", platforms: ["linkedin"] });
    await approvePost(first.postId, { via: "web" });
    const second = await seedPost({ slug: "second-post", kind: "social_only", platforms: ["linkedin", "x"] });
    expect(times((await approvePost(second.postId, { via: "web" })).scheduled)).toEqual({
      linkedin: "2026-12-16T05:30:00.000Z",
      x: "2026-12-15T06:00:00.000Z",
    });
  });

  it("still goes now when the owner picks Now, and ignores finished dry runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T04:00:00Z"));
    const first = await seedPost({ slug: "first-post", kind: "social_only", platforms: ["linkedin"] });
    await approvePost(first.postId, { via: "web" });
    const now = new Date();
    const second = await seedPost({ slug: "second-post", kind: "social_only", platforms: ["linkedin"] });
    expect((await approvePost(second.postId, { via: "web", at: now })).scheduled[0]!.runAt).toEqual(now);

    // A dry run that already finished posted nothing, so it does not hold the day.
    await resetTestDb();
    const dry = await seedPost({ slug: "dry-post", kind: "social_only", platforms: ["linkedin"] });
    await approvePost(dry.postId, { via: "web" });
    await db().update(schema.publications).set({ status: "published", dryRun: true, publishedAt: new Date() }).where(eq(schema.publications.postId, dry.postId));
    const real = await seedPost({ slug: "real-post", kind: "social_only", platforms: ["linkedin"] });
    expect(times((await approvePost(real.postId, { via: "web" })).scheduled).linkedin).toBe("2026-12-15T05:30:00.000Z");
  });
});

describe("nextSlot (app zone, pinned to UTC+4)", () => {
  it("picks the next slot at or after the earliest time", () => {
    const slots = ["18:00", "10:00"];
    expect(nextSlot(slots, new Date("2026-12-15T05:00:00Z")).toISOString()).toBe("2026-12-15T06:00:00.000Z");
    expect(nextSlot(slots, new Date("2026-12-15T06:00:01Z")).toISOString()).toBe("2026-12-15T14:00:00.000Z");
    // After the last slot of the day, the first slot tomorrow.
    expect(nextSlot(slots, new Date("2026-12-15T14:30:00Z")).toISOString()).toBe("2026-12-16T06:00:00.000Z");
    // Late evening UTC is already tomorrow at UTC+4.
    expect(nextSlot(["09:00"], new Date("2026-12-15T21:00:00Z")).toISOString()).toBe("2026-12-16T05:00:00.000Z");
    expect(nextSlot(["bad"], new Date("2026-12-15T04:00:00Z")).toISOString()).toBe("2026-12-15T05:00:00.000Z");
  });

  it("passes over days that are already taken", () => {
    const at = new Date("2026-12-15T04:00:00Z");
    expect(nextSlot(["10:00"], at, "Etc/GMT-4", new Set(["2026-12-15"])).toISOString()).toBe("2026-12-16T06:00:00.000Z");
    expect(nextSlot(["10:00"], at, "Etc/GMT-4", new Set(["2026-12-15", "2026-12-16"])).toISOString()).toBe("2026-12-17T06:00:00.000Z");
    // Every day in reach taken: the plain next slot.
    const all = new Set(Array.from({ length: 10 }, (_, i) => `2026-12-${String(15 + i).padStart(2, "0")}`));
    expect(nextSlot(["10:00"], at, "Etc/GMT-4", all).toISOString()).toBe("2026-12-15T06:00:00.000Z");
  });

  it("pushes socials to the next day when their slot is too close after the blog", async () => {
    await resetTestDb();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T04:00:00Z"));
    const s = await getSettings();
    await updateSetting("schedule", { ...s.schedule, slots: { blog: ["09:00"], linkedin: ["09:05"] } });
    const { postId } = await seedPost({ platforms: ["blog", "linkedin"] });
    const { scheduled } = await approvePost(postId, { via: "web" });
    expect(scheduled.find((x) => x.platform === "linkedin")!.runAt.toISOString()).toBe("2026-12-16T05:05:00.000Z");
    vi.useRealTimers();
  });
});

/**
 * Post 141, 2026-12-17: approved at 9:13 PM local time with the suggested times, which put the blog at midnight and all
 * four socials at 1:00 AM, so they went out together in the middle of the night. These replay that.
 */
describe("suggested times keep platforms apart and in waking hours (post 141)", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterEach(() => vi.useRealTimers());
  afterAll(closeDb);

  const localHour = (iso: string) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "Etc/GMT-4", hour: "2-digit", hourCycle: "h23" }).format(new Date(iso)));

  it("gives each social its own hour, all between 7 AM and 10 PM local time, for fresh news approved at night", async () => {
    const now = new Date("2026-12-17T17:13:00Z"); // Thu 9:13 PM local
    const [story] = await db().insert(schema.stories).values({ title: "Muse Hub vs Atlas", firstSeenAt: new Date(now.getTime() - 3 * 3_600_000) }).returning();
    const { postId } = await seedPost();
    await db().update(schema.posts).set({ storyId: story!.id }).where(eq(schema.posts.id, postId));
    const out = (await suggestedTimesFor(postId, now))!;
    expect(out.postType).toBe("news");
    const firsts = (["blog", "linkedin", "x", "threads", "instagram"] as const).map((p) => out.platforms[p]![0]!.at);
    for (const at of firsts) {
      expect(localHour(at)).toBeGreaterThanOrEqual(7);
      expect(localHour(at)).toBeLessThanOrEqual(22);
    }
    const socials = firsts.slice(1).map((a) => new Date(a).getTime());
    for (let i = 0; i < socials.length; i++)
      for (let j = i + 1; j < socials.length; j++) expect(Math.abs(socials[i]! - socials[j]!)).toBeGreaterThanOrEqual(3_600_000);
    // Every option shown, not only the first, stays out of the night.
    for (const list of Object.values(out.platforms)) for (const s of list!) expect(localHour(s.at)).toBeGreaterThanOrEqual(7);
  });

  it("approving those suggestions schedules each platform at its own time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date("2026-12-17T17:13:00Z");
    vi.setSystemTime(now);
    const { postId } = await seedPost();
    const out = (await suggestedTimesFor(postId, now))!;
    const times = Object.fromEntries(Object.entries(out.platforms).map(([p, l]) => [p, new Date(l![0]!.at)]));
    const { scheduled } = await approvePost(postId, { via: "web", times });
    const socialTimes = scheduled.filter((s) => s.platform !== "blog").map((s) => s.runAt.getTime());
    expect(new Set(socialTimes).size).toBe(socialTimes.length);
  });

  it("a picked time that has already gone by falls back to that platform's own slot instead of now", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T04:00:00Z")); // Tue 08:00 local
    const { postId } = await seedPost();
    // Suggestions from a page left open since yesterday: every one is in the past.
    const past = new Date("2026-12-14T10:00:00Z");
    const { scheduled } = await approvePost(postId, { via: "web", times: { blog: past, linkedin: past, x: past, threads: past, instagram: past } });
    const times = scheduled.map((s) => s.runAt.getTime());
    expect(new Set(times).size).toBe(times.length);
    expect(Math.min(...times)).toBeGreaterThan(Date.now() + 30 * 60_000);
  });

  it("socials picked before the blog can be live keep their own times instead of all bunching after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T04:00:00Z")); // Tue 08:00 local
    const { postId } = await seedPost();
    const blog = new Date("2026-12-15T10:00:00Z");
    const early = new Date("2026-12-15T06:00:00Z"); // before the blog
    const { scheduled } = await approvePost(postId, { via: "web", times: { blog, linkedin: early, x: early, threads: early, instagram: early } });
    const socials = scheduled.filter((s) => s.platform !== "blog");
    expect(new Set(socials.map((s) => s.runAt.getTime())).size).toBe(socials.length);
    for (const s of socials) expect(s.runAt.getTime()).toBeGreaterThanOrEqual(blog.getTime() + 15 * 60_000);
  });

  it("follows the owner's own LinkedIn results once there are enough of them", async () => {
    const now = new Date("2026-12-14T04:00:00Z"); // Mon 8 AM local
    const { postId, variantIds } = await seedPost();
    // Twelve past LinkedIn posts: the ones at 8 PM local got far more likes and comments than the 3 PM ones.
    for (let i = 0; i < 12; i++) {
      const evening = i % 2 === 0;
      const day = 1 + Math.floor(i / 2) * 2;
      const publishedAt = new Date(`2026-11-${String(day).padStart(2, "0")}T${evening ? "16" : "11"}:00:00Z`);
      const [p] = await db()
        .insert(schema.publications)
        .values({ variantId: variantIds.linkedin!, postId, platform: "linkedin", idempotencyKey: `hist-${i}`, contentHash: `h${i}`, status: "published", publishedAt, dryRun: false })
        .returning();
      await db().insert(schema.metrics).values({ publicationId: p!.id, capturedAt: new Date(publishedAt.getTime() + 24 * 3_600_000), likes: evening ? 40 : 5, comments: evening ? 10 : 1 });
    }
    const out = (await suggestedTimesFor(postId, now))!;
    expect(out.ownPosts.linkedin).toBe(12);
    const top = out.platforms.linkedin![0]!;
    expect(localHour(top.at)).toBe(20);
    expect(top.source).not.toBe("research");
    expect(top.reason).toMatch(/more engagement than your average/);
  });
});
