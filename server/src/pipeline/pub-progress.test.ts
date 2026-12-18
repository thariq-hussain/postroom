/**
 * 2026-12-17: the owner asked to see where each publication is while it goes out (all platforms), and for a way to clear
 * failed publications from the queue. Post 5 also read as partly published after it went out everywhere, because
 * the morning's failed blog and Threads attempts still counted.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { setConfigForTests } from "../config.js";
import { closeDb, getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { testEnqueued } from "../jobs/queue.js";
import { saveAccount } from "../lib/accounts.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { timing } from "../publishers/http.js";
import { json, mockFetch, seedPost } from "../publishers/testkit.js";
import { approvePost } from "./approve.js";
import { publishVariant, refreshPostStatus, retryPublication, setNotifier } from "./publish.js";
import { addPubStep, friendlyStep, MAX_PUB_STEPS, pubSteps } from "./pub-progress.js";
import { clearFailedPublications, clearPublication } from "../api/actions.js";
import { recentPublications } from "../api/queries.js";

const db = () => getDb();

async function goLive(platforms: Platform[]) {
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media", DRY_RUN: "false" });
  const s = await getSettings();
  const live = { ...s.platforms.live };
  for (const p of platforms) live[p] = true;
  await updateSetting("platforms", { ...s.platforms, live, killSwitch: false });
}

async function pubFor(postId: number, platform: Platform) {
  const rows = await db()
    .select()
    .from(schema.publications)
    .where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, platform)))
    .orderBy(schema.publications.id);
  return rows[rows.length - 1]!;
}
async function postStatus(postId: number) {
  const [p] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, postId));
  return p!.status;
}
const labels = async (id: number) => (await pubSteps(id)).map((s) => s.label);

beforeEach(async () => {
  await resetTestDb();
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media" });
  testEnqueued.length = 0;
  setNotifier(vi.fn());
  vi.spyOn(timing, "sleep").mockResolvedValue(undefined);
  const future = new Date(Date.now() + 30 * 86_400_000);
  await saveAccount("x", { secret: { accessToken: "X-TOKEN", refreshToken: "X-REFRESH", clientId: "cid" }, meta: { username: "alex" }, expiresAt: future });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(async () => {
  setNotifier(undefined);
  await closeDb();
});

describe("progress lines", () => {
  it("a dry run records scheduled, started, checked and finished", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    const id = (await pubFor(postId, "x")).id;
    await publishVariant(id);
    const steps = await pubSteps(id);
    expect(steps.map((s) => s.label)).toEqual(["Approved and scheduled", "Started", "Checked it matches what you approved", "Dry run finished: nothing was sent"]);
    expect(steps.map((s) => s.kind)).toEqual(["scheduled", "step", "step", "done"]);
    expect(steps[1]!.attempt).toBe(1);
  });

  it("a live X thread records each step the publisher takes, in plain words, then Published with the link", async () => {
    await goLive(["x"]);
    let n = 0;
    const m = mockFetch([
      { method: "POST", match: "api.x.com/2/media/upload", reply: () => json({ data: { id: "media1" } }) },
      { method: "POST", match: "api.x.com/2/tweets", reply: () => json({ data: { id: `t${++n}` } }, 201) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"], bodies: { x: "first" }, extras: { x: { thread: ["second", "third"] } } });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    const id = (await pubFor(postId, "x")).id;
    await publishVariant(id);
    expect(await labels(id)).toEqual([
      "Approved and scheduled",
      "Started",
      "Checked it matches what you approved",
      "Checked the X account and the post",
      "Sending to X",
      "Getting the X sign-in ready",
      "Uploading the image to X",
      "Posting to X",
      "Posting reply 1 of 2 to the X thread",
      "Posting reply 2 of 2 to the X thread",
      "Published",
    ]);
    const last = (await pubSteps(id)).at(-1)!;
    expect(last.kind).toBe("done");
    expect(last.detail).toBe("https://x.com/alex/status/t1");
    // Nothing secret ends up in the lines.
    expect(JSON.stringify(await pubSteps(id))).not.toContain("X-TOKEN");
  });

  it("a failure says what happened and keeps the error", async () => {
    await goLive(["x"]);
    vi.stubGlobal(
      "fetch",
      mockFetch([
        { method: "POST", match: "api.x.com/2/media/upload", reply: () => json({ title: "Forbidden" }, 403) },
      ]).fn,
    );
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    const id = (await pubFor(postId, "x")).id;
    await publishVariant(id);
    const last = (await pubSteps(id)).at(-1)!;
    expect(last.kind).toBe("failed");
    expect(last.label).toBe("Failed, nothing was sent");
    expect(last.detail).toMatch(/X media upload failed/);
  });

  it("a post that changed after approval says so in plain words", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    await db().update(schema.assets).set({ sha256: "e".repeat(64) }).where(eq(schema.assets.postId, postId));
    const id = (await pubFor(postId, "x")).id;
    await publishVariant(id);
    expect((await pubSteps(id)).find((s) => s.kind === "failed")!.label).toBe("Not sent: the post changed after you approved it");
  });

  it("a social post waiting for the blog shows one waiting line, however often it checks", async () => {
    const { postId } = await seedPost({ platforms: ["blog", "x"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    const x = (await pubFor(postId, "x")).id;
    await publishVariant(x);
    await publishVariant(x);
    await publishVariant(x);
    const waits = (await pubSteps(x)).filter((s) => s.kind === "wait");
    expect(waits).toHaveLength(1);
    expect(waits[0]!.label).toBe("Waiting for the blog to go out first");
    expect(waits[0]!.since).toBeTruthy();
  });

  it("a retry is a new attempt, numbered", async () => {
    await goLive(["x"]);
    vi.stubGlobal("fetch", mockFetch([{ method: "POST", match: "api.x.com/2/media/upload", reply: () => json({ title: "Forbidden" }, 403) }]).fn);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    const id = (await pubFor(postId, "x")).id;
    await publishVariant(id);
    await retryPublication(id);
    await publishVariant(id);
    const ls = await labels(id);
    expect(ls).toContain("Retry queued");
    expect(ls).toContain("Started (attempt 2)");
  });

  it("keeps at most the newest lines, and plain words for known steps", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() + 3600_000) });
    const id = (await pubFor(postId, "x")).id;
    for (let i = 0; i < MAX_PUB_STEPS + 5; i++) await addPubStep(id, `line ${i}`);
    const steps = await pubSteps(id);
    expect(steps).toHaveLength(MAX_PUB_STEPS);
    expect(steps.at(-1)!.label).toBe(`line ${MAX_PUB_STEPS + 4}`);
    expect(friendlyStep("Instagram carousel item processing")).toBe("Waiting for Instagram to process the slide");
    expect(friendlyStep("upload public/static/a.png")).toBe("Uploading public/static/a.png");
    expect(friendlyStep("something new")).toBe("something new");
  });
});

describe("clearing failed publications", () => {
  async function failedX() {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x", "threads"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    for (const p of ["x", "threads"] as Platform[]) {
      await db()
        .update(schema.publications)
        .set({ status: "failed", attempts: 1, error: "boom" })
        .where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, p)));
    }
    await refreshPostStatus(postId);
    return postId;
  }

  it("clears a failed one from the queue, keeps it on record, and leaves nothing queued", async () => {
    const postId = await failedX();
    const x = await pubFor(postId, "x");
    const before = testEnqueued.length;
    const r = await clearPublication(x.id, { via: "web" });
    expect(r.ok).toBe(true);
    expect((await pubFor(postId, "x")).clearedAt).toBeTruthy();
    expect((await pubFor(postId, "x")).status).toBe("failed");
    expect(testEnqueued.length).toBe(before);
    const recent = await recentPublications(14, 100);
    expect(recent.some((p) => p.id === x.id)).toBe(false);
    expect(recent.some((p) => p.platform === "threads")).toBe(true);
    expect((await pubSteps(x.id)).at(-1)!.label).toBe("Cleared from the queue");
    const [ev] = await db().select().from(schema.events).where(eq(schema.events.type, "publication.cleared"));
    expect(ev).toBeTruthy();
  });

  it("a post whose every failed attempt was cleared goes back to review", async () => {
    const postId = await failedX();
    expect(await postStatus(postId)).toBe("failed");
    const r = await clearFailedPublications([(await pubFor(postId, "x")).id, (await pubFor(postId, "threads")).id], "web");
    expect(r).toEqual({ cleared: 2, skipped: 0 });
    expect(await postStatus(postId)).toBe("in_review");
  });

  it("an unknown one needs confirming, and bulk clear leaves it alone", async () => {
    const postId = await failedX();
    const x = await pubFor(postId, "x");
    await db().update(schema.publications).set({ status: "unknown" }).where(eq(schema.publications.id, x.id));
    expect(await clearFailedPublications([x.id], "web")).toEqual({ cleared: 0, skipped: 1 });
    const r = await clearPublication(x.id, { via: "web" });
    expect(r).toMatchObject({ ok: false, code: "needs_confirm" });
    expect((await clearPublication(x.id, { via: "web", confirm: true })).ok).toBe(true);
  });

  it("refuses scheduled, sending and published ones", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x", "threads", "linkedin"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() + 3600_000) });
    await db().update(schema.publications).set({ status: "publishing" }).where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, "threads")));
    await db().update(schema.publications).set({ status: "published" }).where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, "linkedin")));
    for (const p of ["x", "threads", "linkedin"] as Platform[]) {
      const r = await clearPublication((await pubFor(postId, p)).id, { via: "web" });
      expect(r.ok).toBe(false);
    }
  });

  it("retrying a cleared one brings it back", async () => {
    const postId = await failedX();
    const x = await pubFor(postId, "x");
    await clearPublication(x.id, { via: "web" });
    await retryPublication(x.id);
    const after = await pubFor(postId, "x");
    expect(after.status).toBe("pending");
    expect(after.clearedAt).toBeNull();
  });
});

describe("post status after a failed try is replaced", () => {
  it("a failed attempt that a newer approval sent again does not leave the post partly published", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x", "threads"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() - 1000) });
    // The morning: X failed after a real attempt.
    await db().update(schema.publications).set({ status: "failed", attempts: 2, error: "content changed" }).where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, "x")));
    // Approved again with new content: new rows that both went out.
    await db().update(schema.variants).set({ body: "new words" }).where(and(eq(schema.variants.postId, postId), eq(schema.variants.platform, "x")));
    await db().update(schema.publications).set({ status: "published", attempts: 1 }).where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, "threads")));
    const [variant] = await db().select().from(schema.variants).where(and(eq(schema.variants.postId, postId), eq(schema.variants.platform, "x")));
    await db().insert(schema.publications).values({ postId, variantId: variant!.id, platform: "x", idempotencyKey: `${postId}:x:new`, contentHash: "new", status: "published", attempts: 1 });
    await refreshPostStatus(postId);
    expect(await postStatus(postId)).toBe("published");
  });
});
