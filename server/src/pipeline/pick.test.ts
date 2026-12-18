import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { updateSetting, getSettings } from "../lib/settings.js";
import { JOBS, testEnqueued } from "../jobs/queue.js";
import { autoConfirmPick, buildShortlist, createManualPost, localDayStart, pickStory, setPickFetch, skipStory, topUpShortlist } from "./pick.js";
import { routedFetch } from "./ingest/testkit.js";

async function story(title: string, score: number | null, opts: { hoursAgo?: number; status?: (typeof schema.stories.$inferInsert)["status"]; angle?: string } = {}) {
  const [s] = await getDb()
    .insert(schema.stories)
    .values({ title, score, status: opts.status ?? "new", angle: opts.angle ?? null, firstSeenAt: new Date(Date.now() - (opts.hoursAgo ?? 1) * 3600_000) })
    .returning();
  return s!.id;
}

const getStory = async (id: number) => (await getDb().select().from(schema.stories).where(eq(schema.stories.id, id)))[0]!;

describe("pick", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterEach(() => setPickFetch(undefined));
  afterAll(closeDb);

  it("shortlists the top N recent new stories above the minimum score", async () => {
    const a = await story("A", 90);
    const b = await story("B", 80);
    const c = await story("C", 70);
    await story("D", 60);
    await story("Low", 40);
    await story("Old", 99, { hoursAgo: 60 });
    await story("Unscored", null);
    await story("Skipped", 95, { status: "skipped" });
    expect(await buildShortlist()).toEqual([a, b, c]);
    expect((await getStory(a)).status).toBe("shortlisted");
    const ev = await getDb().select().from(schema.events).where(eq(schema.events.type, "shortlist.built"));
    expect(ev).toHaveLength(1);

    // A new shortlist releases the old one first.
    const s = await getSettings();
    await updateSetting("schedule", { ...s.schedule, shortlistSize: 1 });
    expect(await buildShortlist()).toEqual([a]);
    expect((await getStory(b)).status).toBe("new");
  });

  it("refills the shortlist after a pick or a skip, keeping what's already on it", async () => {
    const a = await story("A", 90);
    const b = await story("B", 80);
    const c = await story("C", 70);
    const d = await story("D", 65);
    const e = await story("E", 62);
    await story("Low", 40);
    expect(await buildShortlist()).toEqual([a, b, c]);

    await pickStory(a, "web");
    expect((await getStory(d)).status).toBe("shortlisted");
    expect((await getStory(b)).status).toBe("shortlisted");

    await skipStory(b);
    expect((await getStory(e)).status).toBe("shortlisted");
    expect((await getStory(c)).status).toBe("shortlisted");

    // Nothing else scores high enough, so the next skip leaves it short.
    await skipStory(c);
    expect(await topUpShortlist()).toEqual([]);
    const left = await getDb().select().from(schema.stories).where(eq(schema.stories.status, "shortlisted"));
    expect(left.map((x) => x.id).sort()).toEqual([d, e].sort());
  });

  it("top-up fills an empty shortlist", async () => {
    const a = await story("A", 90);
    await story("Yesterday", 95, { hoursAgo: 40 });
    expect((await topUpShortlist()).length).toBe(2);
    expect((await getStory(a)).status).toBe("shortlisted");
    expect(await topUpShortlist()).toEqual([]);
  });

  it("pickStory creates a drafting post with the angle, marks the story and enqueues research", async () => {
    const id = await story("Pick me", 80, { status: "shortlisted", angle: "Tie it to Atlas." });
    const postId = await pickStory(id, "telegram");
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post).toMatchObject({ storyId: id, status: "drafting", angle: "Tie it to Atlas.", title: "Pick me" });
    const st = await getStory(id);
    expect(st.status).toBe("picked");
    expect(st.pickedAt).toBeInstanceOf(Date);
    expect(testEnqueued).toEqual([{ name: JOBS.researchStory, data: { postId }, opts: {} }]);
    // Picking twice is idempotent.
    expect(await pickStory(id, "web")).toBe(postId);
    expect(testEnqueued).toHaveLength(1);
  });

  it("skipStory marks the story skipped", async () => {
    const id = await story("Nope", 70, { status: "shortlisted" });
    await skipStory(id);
    expect((await getStory(id)).status).toBe("skipped");
    await expect(skipStory(9999)).rejects.toThrow(/not found/);
  });

  it("autoConfirmPick respects the gate and picks once per local day", async () => {
    await story("Second", 70, { status: "shortlisted" });
    const top = await story("Top", 85, { status: "shortlisted" });
    const s = await getSettings();

    await updateSetting("gates", { ...s.gates, pick: "manual" });
    expect(await autoConfirmPick()).toBeNull();
    expect(testEnqueued).toHaveLength(0);

    await updateSetting("gates", { ...s.gates, pick: "auto" });
    const postId = await autoConfirmPick();
    expect(postId).not.toBeNull();
    expect((await getStory(top)).status).toBe("picked");
    expect(testEnqueued).toEqual([{ name: JOBS.researchStory, data: { postId }, opts: {} }]);
    expect(await autoConfirmPick()).toBeNull();
  });

  it("autoConfirmPick does nothing when the owner already picked today", async () => {
    await story("Shortlisted", 85, { status: "shortlisted" });
    const mine = await story("Mine", 60, { status: "shortlisted" });
    await pickStory(mine, "telegram");
    expect(await autoConfirmPick()).toBeNull();
  });

  it("localDayStart is local midnight (UTC+4 when TZ is pinned)", () => {
    expect(localDayStart(new Date("2026-12-15T19:30:00Z")).toISOString()).toBe("2026-12-14T20:00:00.000Z");
    expect(localDayStart(new Date("2026-12-15T21:00:00Z")).toISOString()).toBe("2026-12-15T20:00:00.000Z");
    // A zone with daylight saving: midnight moves with the offset.
    expect(localDayStart(new Date("2026-01-15T12:00:00Z"), "America/New_York").toISOString()).toBe("2026-01-15T05:00:00.000Z");
    expect(localDayStart(new Date("2026-07-15T12:00:00Z"), "America/New_York").toISOString()).toBe("2026-07-15T04:00:00.000Z");
  });

  it("createManualPost with an idea stores the seed and enqueues research", async () => {
    const postId = await createManualPost("  How I wired Atlas to flowkit  ");
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post).toMatchObject({ seed: "How I wired Atlas to flowkit", storyId: null, status: "drafting" });
    expect(testEnqueued).toEqual([{ name: JOBS.researchStory, data: { postId }, opts: {} }]);
    await expect(createManualPost("   ")).rejects.toThrow();
  });

  it("createManualPost with a URL makes a story from the page title", async () => {
    const para = "The new release adds tool use to local models in a way builders can try today. ".repeat(8);
    setPickFetch(
      routedFetch([{ match: "https://blog.test/post", type: "text/html", body: `<html><head><title>Local tool use lands</title></head><body><article><p>${para}</p><p>${para}</p></article></body></html>` }]).fetch,
    );
    const postId = await createManualPost("https://blog.test/post?utm_source=x");
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.seed).toBe("https://blog.test/post?utm_source=x");
    expect(post!.title).toBe("Local tool use lands");
    const st = await getStory(post!.storyId!);
    expect(st.status).toBe("picked");
    const [it] = await getDb().select().from(schema.items).where(eq(schema.items.storyId, st.id));
    expect(it!.canonicalUrl).toBe("https://blog.test/post");
  });

  it("createManualPost reuses a known story and survives a failed fetch", async () => {
    const id = await story("Known", 70, { angle: "Known angle" });
    await getDb().insert(schema.items).values({ url: "https://k.test/a", canonicalUrl: "https://k.test/a", title: "Known", storyId: id });
    setPickFetch(routedFetch([{ match: "https://down.test", status: 503, body: "x" }]).fetch);
    const p1 = await createManualPost("https://www.k.test/a/");
    const [post1] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, p1));
    expect(post1).toMatchObject({ storyId: id, angle: "Known angle" });
    const p2 = await createManualPost("https://down.test/page");
    const [post2] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, p2));
    expect(post2).toMatchObject({ storyId: null, seed: "https://down.test/page" });
  });
});
