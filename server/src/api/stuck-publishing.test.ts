/**
 * Post 5, 2026-12-17: the blog failed because the post changed after approval, Retry claimed it again (post status
 * "publishing") and failed the same way, and with LinkedIn, X and Instagram still pending the post was left at
 * "publishing" with nothing going out. Every change was then refused as "already out", and the approve panel showed
 * the three stale pending platforms as approved and queued. These tests replay that and the rules that replace it:
 * - refreshPostStatus never leaves a post at "publishing" when nothing is out or being sent;
 * - locks come from the publications (postLock), not from posts.status;
 * - GET /posts/:id marks pending publications whose content no longer matches as stale.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";

vi.mock("../pipeline/edit.js", () => ({ editPost: vi.fn(async () => undefined) }));
vi.mock("../pipeline/metrics.js", () => ({ checkAccounts: vi.fn(async () => undefined), pullMetrics: vi.fn(async () => ({ updated: 0 })) }));
vi.mock("../jobs/workers.js", () => ({ registerSchedules: vi.fn(async () => undefined) }));
vi.mock("../telegram/messages.js", () => ({
  notify: vi.fn(async () => undefined),
  sendShortlist: vi.fn(async () => undefined),
  sendReview: vi.fn(async () => undefined),
  sendNewsletterReview: vi.fn(async () => undefined),
  sendPublishReport: vi.fn(async () => true),
  publishNotice: vi.fn(async () => undefined),
}));
vi.mock("../images/index.js", () => ({
  regenerateImages: vi.fn(async () => ({ made: 0, errors: [] as string[] })),
  selectBackground: vi.fn(async () => undefined),
  mediaPath: (rel: string) => `/tmp/postroom-test-media-stuck/${rel}`,
}));

import { setConfigForTests } from "../config.js";
import { closeDb, getDb, schema } from "../db/client.js";
import type { Platform, PublicationStatus } from "../db/schema.js";
import { testEnqueued } from "../jobs/queue.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { seedPost } from "../publishers/testkit.js";
import { approvePost, contentHashFor } from "../pipeline/approve.js";
import { ALREADY_OUT_MESSAGE, MAYBE_OUT_MESSAGE, postLock, postLockMessage, PUBLISHING_NOW_MESSAGE } from "../pipeline/post-lock.js";
import { publishVariant, refreshPostStatus, setNotifier } from "../pipeline/publish.js";
import { editBlocked, setPlatformEnabled, skipPost } from "./actions.js";
import { resetLoginLimiter } from "./auth.js";
import { markStale } from "./routes-posts.js";
import { buildServer } from "./server.js";
import { clearEditRunsForTests, finishEditRun, startEditRun } from "../lib/edit-runs.js";

const PASSWORD = "stuck publishing test password";
const H = { "x-postroom": "1" };
const MEDIA = "/tmp/postroom-test-media-stuck";
const SOCIALS: Platform[] = ["linkedin", "x", "instagram"];

let app: FastifyInstance;
let cookie = "";
const db = () => getDb();

async function call(method: "GET" | "POST" | "PATCH", url: string, body?: unknown) {
  const headers: Record<string, string> = { accept: "application/json", cookie };
  if (method !== "GET") Object.assign(headers, H);
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await app.inject({ method, url: `/api${url}`, headers, ...(body !== undefined ? { payload: JSON.stringify(body) } : {}) });
  return { status: res.statusCode, json: (res.body ? JSON.parse(res.body) : undefined) as Record<string, unknown> };
}

async function pubsOf(postId: number) {
  return db().select().from(schema.publications).where(eq(schema.publications.postId, postId)).orderBy(schema.publications.id);
}
async function postStatus(postId: number) {
  const [p] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, postId));
  return p!.status;
}
async function setPub(postId: number, platform: Platform, values: Partial<typeof schema.publications.$inferInsert>) {
  await db()
    .update(schema.publications)
    .set(values)
    .where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, platform)));
}

/**
 * Post 5 as it was found: five live approvals of old content, the blog failed twice (changed after approval), Threads
 * failed (blog not out), LinkedIn, X and Instagram still pending under the old hashes, and the post left at "publishing".
 */
async function stuckPost() {
  const { postId } = await seedPost();
  const later = new Date(Date.now() + 6 * 3600_000);
  await approvePost(postId, { via: "web", at: later });
  // New images landed after the approval: every platform's content changed.
  await db().update(schema.assets).set({ sha256: "e".repeat(64) }).where(eq(schema.assets.postId, postId));
  await setPub(postId, "blog", {
    status: "failed",
    attempts: 2,
    error: "content changed after approval, so nothing was sent. Approve the post again.",
    response: { claimedAt: new Date().toISOString(), reason: "content_changed" },
  });
  await setPub(postId, "threads", {
    status: "failed",
    attempts: 1,
    error: "the blog publication is failed; social posts wait for the blog",
    response: { reason: "blog_not_out" },
  });
  await db().update(schema.posts).set({ status: "publishing" }).where(eq(schema.posts.id, postId));
  return postId;
}

beforeAll(async () => {
  await resetTestDb();
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA, ADMIN_PASSWORD: PASSWORD });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("network blocked in tests");
    }),
  );
  app = await buildServer({ webDist: null });
});
beforeEach(async () => {
  await resetTestDb();
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA, ADMIN_PASSWORD: PASSWORD });
  setNotifier(vi.fn());
  resetLoginLimiter();
  testEnqueued.length = 0;
  const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  cookie = `postroom_session=${res.cookies.find((c) => c.name === "postroom_session")!.value}`;
});
afterAll(async () => {
  setNotifier(undefined);
  vi.unstubAllGlobals();
  await app.close();
  await closeDb();
});

describe("refreshPostStatus", () => {
  async function withPubs(rows: { platform: Platform; status: PublicationStatus; attempts?: number; runAt?: Date }[]) {
    const { postId, variantIds } = await seedPost();
    await db().update(schema.posts).set({ status: "publishing" }).where(eq(schema.posts.id, postId));
    for (const r of rows) {
      await db()
        .insert(schema.publications)
        .values({
          postId,
          variantId: variantIds[r.platform]!,
          platform: r.platform,
          idempotencyKey: `${postId}:${r.platform}:${r.status}:${Math.random()}`,
          contentHash: "h",
          status: r.status,
          attempts: r.attempts ?? 0,
          runAt: r.runAt ?? null,
        });
    }
    await refreshPostStatus(postId);
    return postStatus(postId);
  }
  const soon = () => new Date(Date.now() + 3600_000);
  const past = () => new Date(Date.now() - 60_000);

  it("pending with a failure, and nothing out or being sent, is scheduled (never left at publishing)", async () => {
    expect(await withPubs([{ platform: "blog", status: "failed", attempts: 2 }, { platform: "linkedin", status: "pending", runAt: soon() }])).toBe("scheduled");
  });

  it("only pending left after a cancelled one: scheduled, or approved when every one is due", async () => {
    expect(await withPubs([{ platform: "blog", status: "failed", attempts: 0 }, { platform: "x", status: "pending", runAt: soon() }])).toBe("scheduled");
    expect(await withPubs([{ platform: "x", status: "pending", runAt: past() }, { platform: "threads", status: "pending", runAt: past() }])).toBe("approved");
    expect(await withPubs([{ platform: "x", status: "pending", runAt: past() }, { platform: "threads", status: "pending", runAt: soon() }])).toBe("scheduled");
  });

  it("keeps publishing while something is being sent or part of it is out, and settles once nothing waits", async () => {
    expect(await withPubs([{ platform: "blog", status: "publishing", attempts: 1 }, { platform: "x", status: "pending", runAt: soon() }])).toBe("publishing");
    expect(await withPubs([{ platform: "blog", status: "published", attempts: 1 }, { platform: "x", status: "pending", runAt: soon() }])).toBe("publishing");
    expect(await withPubs([{ platform: "blog", status: "published", attempts: 1 }, { platform: "x", status: "failed", attempts: 1 }])).toBe("partially_published");
    expect(await withPubs([{ platform: "blog", status: "failed", attempts: 1 }, { platform: "x", status: "failed", attempts: 1 }])).toBe("failed");
    expect(await withPubs([{ platform: "blog", status: "published", attempts: 1 }])).toBe("published");
  });

  it("a blog that fails at publish time while its socials still match leaves the post scheduled, not publishing", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    // Only the article changed: the blog no longer matches, the socials still do.
    await db().update(schema.posts).set({ bodyMd: "# Intro\n\nA different article.\n" }).where(eq(schema.posts.id, postId));
    const blog = (await pubsOf(postId)).find((p) => p.platform === "blog")!;
    await db().update(schema.publications).set({ runAt: new Date(Date.now() - 1000) }).where(eq(schema.publications.id, blog.id));
    await publishVariant(blog.id);
    const rows = await pubsOf(postId);
    expect(rows.find((p) => p.id === blog.id)!.status).toBe("failed");
    expect(rows.filter((p) => p.platform !== "blog").every((p) => p.status === "pending")).toBe(true);
    expect(await postStatus(postId)).toBe("scheduled");
    // And it can be changed and approved again.
    expect(await editBlocked(postId)).toBeNull();
    expect((await call("POST", `/posts/${postId}/approve`, { platforms: ["blog"] })).status).toBe(200);
  });
});

describe("postLock: locks come from the publications", () => {
  async function lockWith(statuses: PublicationStatus[]) {
    const { postId, variantIds } = await seedPost();
    const platforms: Platform[] = ["blog", "linkedin", "x", "threads", "instagram"];
    for (const [i, status] of statuses.entries()) {
      const platform = platforms[i]!;
      await db()
        .insert(schema.publications)
        .values({ postId, variantId: variantIds[platform]!, platform, idempotencyKey: `${postId}:${platform}:${status}`, contentHash: "h", status, attempts: 1 });
    }
    return { postId, edit: await postLock(postId, "edit"), approve: await postLock(postId, "approve") };
  }

  it("edit: out, then being sent, then maybe out; approve: only being sent", async () => {
    expect(await lockWith([])).toMatchObject({ edit: null, approve: null });
    expect(await lockWith(["failed", "pending", "pending"])).toMatchObject({ edit: null, approve: null });
    expect(await lockWith(["published", "failed"])).toMatchObject({ edit: "out", approve: null });
    expect(await lockWith(["deleted"])).toMatchObject({ edit: "out", approve: null });
    expect(await lockWith(["publishing", "pending"])).toMatchObject({ edit: "publishing", approve: "publishing" });
    expect(await lockWith(["unknown", "pending"])).toMatchObject({ edit: "maybe_out", approve: null });
    expect(await lockWith(["published", "publishing"])).toMatchObject({ edit: "out", approve: "publishing" });
  });

  it("messages: already out only when something is out", () => {
    expect(postLockMessage("out")).toBe("This post is already out, so it can't change.");
    expect(postLockMessage("out", "custom")).toBe("custom");
    expect(postLockMessage("publishing", "custom")).toBe(PUBLISHING_NOW_MESSAGE);
    expect(postLockMessage("maybe_out")).toBe(MAYBE_OUT_MESSAGE);
  });

  it("edits, skip and platform toggles say which lock it is; none goes by posts.status", async () => {
    const sending = await lockWith(["publishing"]);
    let r = await call("PATCH", `/posts/${sending.postId}/variants/linkedin`, { body: "new words" });
    expect(r).toMatchObject({ status: 409, json: { error: PUBLISHING_NOW_MESSAGE } });
    expect(await skipPost(sending.postId, "web")).toEqual({ ok: false, code: "conflict", message: PUBLISHING_NOW_MESSAGE });

    const out = await lockWith(["published", "failed"]);
    r = await call("PATCH", `/posts/${out.postId}`, { title: "New title" });
    expect(r).toMatchObject({ status: 409, json: { error: ALREADY_OUT_MESSAGE } });
    expect((await skipPost(out.postId, "web")).ok).toBe(false);
    expect((await setPlatformEnabled(out.postId, "x", false, "web")).result).toEqual({ ok: false, code: "conflict", message: "This post is already out, so its platforms can't change." });

    const maybe = await lockWith(["unknown"]);
    r = await call("POST", `/posts/${maybe.postId}/images/regenerate`, {});
    expect(r).toMatchObject({ status: 409, json: { error: MAYBE_OUT_MESSAGE } });

    // A post marked publishing with nothing out or being sent can change.
    const stuck = await lockWith(["failed", "pending"]);
    await db().update(schema.posts).set({ status: "publishing" }).where(eq(schema.posts.id, stuck.postId));
    r = await call("PATCH", `/posts/${stuck.postId}/variants/linkedin`, { body: "new words" });
    expect(r.status).toBe(200);
  });

  it("a partially published post can approve its failed socials again (the blog stays out)", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    await setPub(postId, "blog", { status: "published", attempts: 1, publishedAt: new Date() });
    for (const p of ["linkedin", "x", "threads", "instagram"] as Platform[]) await setPub(postId, p, { status: "failed", attempts: 1, error: "boom" });
    await refreshPostStatus(postId);
    expect(await postStatus(postId)).toBe("partially_published");
    const r = await call("POST", `/posts/${postId}/approve`, { platforms: ["linkedin"] });
    expect(r.status).toBe(200);
    const li = (await pubsOf(postId)).filter((p) => p.platform === "linkedin");
    expect(li.at(-1)!.status).toBe("pending");
    expect((await pubsOf(postId)).filter((p) => p.platform === "blog").map((p) => p.status)).toEqual(["published"]);
    // Revoking is allowed too (nothing is being sent) and only cancels what waits.
    expect((await call("POST", `/posts/${postId}/revoke`)).status).toBe(200);
    expect((await pubsOf(postId)).find((p) => p.platform === "blog")!.status).toBe("published");
    expect(li.at(-1)!.id).toBe((await pubsOf(postId)).filter((p) => p.platform === "linkedin" && p.error === "approval revoked").at(-1)!.id);
  });
});

describe("the post 5 incident replayed", () => {
  it("GET /posts/:id marks the pending rows that no longer match as stale, and only those", async () => {
    const postId = await stuckPost();
    const { status, json } = await call("GET", `/posts/${postId}`);
    expect(status).toBe(200);
    const pubs = json.publications as { platform: Platform; status: string; stale: boolean }[];
    expect(pubs.map((p) => [p.platform, p.status, p.stale])).toEqual([
      ["blog", "failed", false],
      ["linkedin", "pending", true],
      ["x", "pending", true],
      ["threads", "failed", false],
      ["instagram", "pending", true],
    ]);
    // A pending row that still matches is not stale.
    const { postId: fresh } = await seedPost({ slug: "fresh-one" });
    await approvePost(fresh, { via: "web" });
    const ok = await call("GET", `/posts/${fresh}`);
    expect((ok.json.publications as { stale: boolean }[]).every((p) => p.stale === false)).toBe(true);
    // A row whose hash can't be worked out (no variant for it) counts as stale; rows that aren't pending never are.
    const { postId: small } = await seedPost({ slug: "small-one", platforms: ["blog", "x"] });
    const marked = await markStale(small, [
      { platform: "instagram" as Platform, status: "pending", contentHash: "h" },
      { platform: "x" as Platform, status: "pending", contentHash: await contentHashFor(small, "x") },
      { platform: "blog" as Platform, status: "failed", contentHash: "old" },
    ]);
    expect(marked.map((m) => m.stale)).toEqual([true, false, false]);
  });

  it("approving all five again at now succeeds, supersedes the stale rows, requeues blog and Threads, and settles the post", async () => {
    const postId = await stuckPost();
    expect(await postStatus(postId)).toBe("publishing");
    expect(await db().select().from(schema.approvals).where(eq(schema.approvals.postId, postId))).toHaveLength(5);
    testEnqueued.length = 0;

    const r = await call("POST", `/posts/${postId}/approve`, { platforms: ["blog", "linkedin", "x", "threads", "instagram"], at: new Date().toISOString() });
    expect(r.status).toBe(200);
    expect((r.json.scheduled as { platform: string }[]).map((s) => s.platform)).toEqual(["blog", "linkedin", "x", "threads", "instagram"]);

    const rows = await pubsOf(postId);
    // The three stale pending rows were superseded, never sent.
    for (const p of SOCIALS) {
      const old = rows.filter((x) => x.platform === p)[0]!;
      expect(old).toMatchObject({ status: "failed", error: "superseded by a newer approval", attempts: 0 });
    }
    // One new pending row per platform, under the current content.
    for (const p of ["blog", "linkedin", "x", "threads", "instagram"] as Platform[]) {
      const live = rows.filter((x) => x.platform === p && x.status === "pending");
      expect(live).toHaveLength(1);
      expect(live[0]!.contentHash).toBe(await contentHashFor(postId, p));
    }
    // The failed blog and Threads rows stay as their record.
    expect(rows.filter((x) => x.platform === "blog").map((x) => x.status)).toEqual(["failed", "pending"]);
    expect(rows.filter((x) => x.platform === "threads").map((x) => x.status)).toEqual(["failed", "pending"]);
    expect(testEnqueued.filter((j) => j.name === "publish.variant")).toHaveLength(5);
    expect(await postStatus(postId)).toBe("approved");

    // Nothing reads as stale any more.
    const after = await call("GET", `/posts/${postId}`);
    expect((after.json.publications as { stale: boolean }[]).some((p) => p.stale)).toBe(false);
  });

  it("approving again without a time schedules it", async () => {
    const postId = await stuckPost();
    expect((await call("POST", `/posts/${postId}/approve`, {})).status).toBe(200);
    expect(await postStatus(postId)).toBe("scheduled");
  });

  it("revoke on the stuck post cancels the stale rows, voids the approvals and puts it back in review", async () => {
    const postId = await stuckPost();
    const r = await call("POST", `/posts/${postId}/revoke`);
    expect(r.status).toBe(200);
    const rows = await pubsOf(postId);
    expect(rows.filter((p) => p.status === "pending")).toHaveLength(0);
    expect(rows.filter((p) => SOCIALS.includes(p.platform)).every((p) => p.error === "approval revoked")).toBe(true);
    const approvals = await db().select().from(schema.approvals).where(eq(schema.approvals.postId, postId));
    expect(approvals.every((a) => a.revokedAt)).toBe(true);
    expect(await postStatus(postId)).toBe("in_review");
  });

  it("edits on the stuck post are allowed (nothing is out) and void the approvals", async () => {
    const postId = await stuckPost();
    const r = await call("PATCH", `/posts/${postId}/variants/linkedin`, { body: "Fresh words" });
    expect(r.status).toBe(200);
    expect((await pubsOf(postId)).filter((p) => p.status === "pending")).toHaveLength(0);
    expect(await postStatus(postId)).toBe("in_review");
  });

  it("approve and revoke wait while a publication is being sent", async () => {
    const postId = await stuckPost();
    await setPub(postId, "linkedin", { status: "publishing", attempts: 1, response: { claimedAt: new Date().toISOString() } });
    const a = await call("POST", `/posts/${postId}/approve`, { platforms: ["blog"] });
    expect(a).toMatchObject({ status: 409, json: { error: PUBLISHING_NOW_MESSAGE, code: "publishing_now" } });
    expect((await call("POST", `/posts/${postId}/revoke`)).json).toMatchObject({ error: PUBLISHING_NOW_MESSAGE });
    // approvePost itself refuses too (Telegram and any other caller).
    await expect(approvePost(postId, { via: "telegram", platforms: ["blog"] })).rejects.toThrow(PUBLISHING_NOW_MESSAGE);
  });
});

describe("writer edits in progress", () => {
  it("shows the edit on the post and refuses a second one until it lands", async () => {
    const { postId } = await seedPost();
    clearEditRunsForTests();
    startEditRun(postId, { target: "linkedin", instruction: "Punchier opening", via: "telegram" });
    const g = await call("GET", `/posts/${postId}`);
    expect(g.json.editRun).toMatchObject({ working: true, target: "linkedin", instruction: "Punchier opening", via: "telegram" });
    const r = await call("POST", `/posts/${postId}/edit`, { target: "all", instruction: "Shorter" });
    expect(r).toMatchObject({ status: 409, json: { error: "The writer is still on your last edit. Try again when it lands." } });
    finishEditRun(postId);
    expect((await call("GET", `/posts/${postId}`)).json.editRun).toMatchObject({ working: false });
    expect((await call("POST", `/posts/${postId}/edit`, { target: "all", instruction: "Shorter" })).status).toBe(200);
  });
});

describe("editing a story's angle", () => {
  it("saves the angle, carries it to a draft being written, and leaves finished posts alone", async () => {
    const [story] = await db().insert(schema.stories).values({ title: "A story", angle: "Old angle" }).returning();
    const { postId: drafting } = await seedPost({ slug: "drafting-one", status: "drafting" });
    const { postId: reviewed } = await seedPost({ slug: "reviewed-one" });
    await db().update(schema.posts).set({ storyId: story!.id, angle: "Old angle" }).where(eq(schema.posts.id, drafting));
    await db().update(schema.posts).set({ storyId: story!.id, angle: "Old angle" }).where(eq(schema.posts.id, reviewed));

    const r = await call("PATCH", `/stories/${story!.id}`, { angle: "  New angle from my own build  " });
    expect(r).toMatchObject({ status: 200, json: { angle: "New angle from my own build", draftIds: [drafting] } });
    const [s] = await db().select().from(schema.stories).where(eq(schema.stories.id, story!.id));
    expect(s!.angle).toBe("New angle from my own build");
    const angleOf = async (id: number) => (await db().select({ a: schema.posts.angle }).from(schema.posts).where(eq(schema.posts.id, id)))[0]!.a;
    expect(await angleOf(drafting)).toBe("New angle from my own build");
    expect(await angleOf(reviewed)).toBe("Old angle");

    const cleared = await call("PATCH", `/stories/${story!.id}`, { angle: "   " });
    expect(cleared).toMatchObject({ status: 200, json: { angle: null } });

    expect((await call("PATCH", `/stories/999999`, { angle: "x" })).status).toBe(404);
    expect((await call("PATCH", `/stories/${story!.id}`, { angle: "x".repeat(1001) })).status).toBe(400);
  });
});
