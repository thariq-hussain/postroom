/**
 * The 2026-12-17 incident and its family: content that changes between approval and publishing.
 * Post 5 was approved while an image remake was running; the new images voided the approval silently, the blog
 * failed at its time, Retry failed the same way, and the socials were set to fail one by one.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { setConfigForTests } from "../config.js";
import { closeDb, getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { JOBS, testEnqueued } from "../jobs/queue.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { beginImageWork, clearImageWorkForTests, clearImagesRunsForTests, endImageWork, startImagesRun } from "../lib/image-runs.js";
import { logger } from "../lib/logger.js";
import { seedPost } from "../publishers/testkit.js";
import { fakeProviders } from "../providers/fake.js";
import { configureProviders } from "../providers/registry.js";
import { svgToPng } from "../images/templates.js";
import { regenerateImages } from "../images/index.js";
import { retryPublication as retryAction } from "../api/actions.js";
import { handlers } from "../jobs/workers.js";
import {
  ApprovalBlockedError,
  approvePost,
  changedAfterApprovalText,
  checkScheduledDrift,
  contentHashFor,
  IMAGES_RUNNING_MESSAGE,
  revokeApprovals,
  voidChangedApprovals,
} from "./approve.js";
import { publishVariant, RETRY_BLOG_FIRST_MESSAGE, RETRY_CHANGED_MESSAGE, setNotifier, sweepStaleClaims } from "./publish.js";
import { failReason, needsReapproval, ranAsDryRun } from "./cancelled.js";
import { publicationDryRunSql, publicationReasonSql, upcomingPublications } from "../api/queries.js";

/** Runs inside approvePost between hashing and its transaction (busyDays is called right there). */
const midApproval = vi.hoisted(() => ({ fn: null as null | (() => Promise<void>) }));
vi.mock("../schedule/busy.js", async (orig) => {
  const real = await orig<typeof import("../schedule/busy.js")>();
  return {
    ...real,
    busyDays: async (...args: Parameters<typeof real.busyDays>) => {
      if (midApproval.fn) await midApproval.fn();
      return real.busyDays(...args);
    },
  };
});

vi.mock("../telegram/messages.js", () => ({
  notify: vi.fn(async () => undefined),
  sendShortlist: vi.fn(async () => undefined),
  sendReview: vi.fn(async () => undefined),
  sendNewsletterReview: vi.fn(async () => undefined),
  sendPublishReport: vi.fn(async () => true),
  publishNotice: vi.fn(async () => undefined),
}));

const db = () => getDb();
const notifier = vi.fn();
const MEDIA = "/tmp/postroom-test-media-safety";

async function pubsOf(postId: number) {
  return db().select().from(schema.publications).where(eq(schema.publications.postId, postId)).orderBy(schema.publications.id);
}
async function pubFor(postId: number, platform: Platform) {
  const rows = await pubsOf(postId);
  return rows.filter((p) => p.platform === platform).at(-1)!;
}
async function postStatus(postId: number) {
  const [p] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, postId));
  return p!.status;
}
/** What a new image does to the hash: the selected linkedin, x and banner art changes. */
async function swapImages(postId: number) {
  await db().update(schema.assets).set({ sha256: "e".repeat(64) }).where(eq(schema.assets.postId, postId));
}
const texts = () => notifier.mock.calls.map((c) => c[0] as string);
const attention = () => notifier.mock.calls.filter((c) => (c[1] as { kind?: string } | undefined)?.kind === "attention").map((c) => c[0] as string);

beforeEach(async () => {
  await resetTestDb();
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA });
  testEnqueued.length = 0;
  notifier.mockReset();
  setNotifier(notifier);
  clearImageWorkForTests();
  clearImagesRunsForTests();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(async () => {
  setNotifier(undefined);
  await closeDb();
});

describe("approving while images are being made (item 1)", () => {
  it("refuses while image work runs in this process, with the plain message, and allows it after", async () => {
    const { postId } = await seedPost();
    beginImageWork(postId);
    const err = await approvePost(postId, { via: "web" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApprovalBlockedError);
    expect((err as ApprovalBlockedError).message).toBe("Images are still being made for this post. Approve once they're done.");
    expect((err as ApprovalBlockedError).code).toBe("images_running");
    expect(await pubsOf(postId)).toHaveLength(0);
    expect(await db().select().from(schema.approvals)).toHaveLength(0);
    endImageWork(postId);
    await approvePost(postId, { via: "web" });
    expect(await pubsOf(postId)).toHaveLength(5);
  });

  it("refuses while a remake started from the web is running", async () => {
    const { postId } = await seedPost();
    startImagesRun(postId);
    await expect(approvePost(postId, { via: "telegram" })).rejects.toThrow(IMAGES_RUNNING_MESSAGE);
  });

  it("refuses while a draft's image step is active in post_steps (seen from any process), not once it is old", async () => {
    const { postId } = await seedPost();
    await db().insert(schema.postSteps).values({ postId, key: "cards", label: "Laying out", position: 0, state: "active", startedAt: new Date() });
    await expect(approvePost(postId, { via: "web" })).rejects.toThrow(IMAGES_RUNNING_MESSAGE);
    // A step left active by a crash an hour ago doesn't block forever.
    await db().update(schema.postSteps).set({ startedAt: new Date(Date.now() - 3600_000) }).where(eq(schema.postSteps.postId, postId));
    await approvePost(postId, { via: "web" });
  });

  it("a real image remake blocks approval while it runs, then voids nothing it didn't need to", async () => {
    const { postId } = await seedPost();
    let seen: unknown = null;
    const fake = fakeProviders((req) => (req.purpose === "image_prompt" ? "A brass key on a dark bench." : "{}"));
    fake.providers.image = {
      gemini: {
        name: "gemini",
        async generate(req: { width: number; height: number }) {
          // The owner presses Approve while the art is being made.
          if (!seen) seen = await approvePost(postId, { via: "web" }).catch((e: unknown) => e);
          const w = Math.round(req.width / 8);
          const h = Math.round(req.height / 8);
          return { data: svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#334"/></svg>`), mime: "image/png" };
        },
      },
    };
    configureProviders(fake.providers);
    await regenerateImages(postId);
    expect(seen).toBeInstanceOf(ApprovalBlockedError);
    expect(await pubsOf(postId)).toHaveLength(0);
    // Once done it approves, and the approval matches the new images.
    await approvePost(postId, { via: "web" });
    const blog = await pubFor(postId, "blog");
    expect(blog.contentHash).toBe(await contentHashFor(postId, "blog"));
  });
});

describe("content that changes after approval is voided right away (item 2)", () => {
  it("new images after approval cancel what was scheduled, put the post back in review and say so once", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    expect(await postStatus(postId)).toBe("scheduled");
    await swapImages(postId);
    const r = await voidChangedApprovals(postId, { cause: "images remade", label: "new images" });
    expect(r.voided).toBe(true);
    expect(r.drifted.sort()).toEqual(["blog", "instagram", "linkedin", "threads", "x"]);
    const pubs = await pubsOf(postId);
    expect(pubs.every((p) => p.status === "failed" && p.error === "approval revoked" && !p.dryRun)).toBe(true);
    expect((await db().select().from(schema.approvals)).every((a) => a.revokedAt)).toBe(true);
    expect(await postStatus(postId)).toBe("in_review");
    expect(attention()).toEqual([`Post ${postId} changed after you approved it (new images). Approve it again to keep its schedule.`]);
    const [ev] = await db().select().from(schema.events).where(eq(schema.events.type, "post.approval_revoked"));
    expect(ev!.data).toMatchObject({ reason: "images remade", cancelled: 5 });
    // A second change has nothing left to cancel: no second notice.
    await voidChangedApprovals(postId, { cause: "images remade", label: "new images" });
    expect(attention()).toHaveLength(1);
  });

  it("leaves a valid approval alone when nothing that is sent changed", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    const r = await voidChangedApprovals(postId, { cause: "images remade", label: "new images" });
    expect(r.voided).toBe(false);
    expect((await pubsOf(postId)).every((p) => p.status === "pending")).toBe(true);
    expect(notifier).not.toHaveBeenCalled();
  });

  it("a real image remake after approval voids it with one notice", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    const fake = fakeProviders((req) => (req.purpose === "image_prompt" ? "A brass key on a dark bench." : "{}"));
    let n = 0;
    fake.providers.image = {
      gemini: {
        name: "gemini",
        async generate(req: { width: number; height: number }) {
          n++;
          const w = Math.round(req.width / 8);
          const h = Math.round(req.height / 8);
          return { data: svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="hsl(${n * 40},40%,30%)"/></svg>`), mime: "image/png" };
        },
      },
    };
    configureProviders(fake.providers);
    await regenerateImages(postId);
    expect((await pubsOf(postId)).every((p) => p.status === "failed" && p.error === "approval revoked")).toBe(true);
    expect(attention()).toEqual([changedAfterApprovalText(postId, "new images")]);
    expect(testEnqueued.some((j) => j.name === JOBS.reviewSend)).toBe(true);
  });

  it("an edit (always) voids and notifies only when something scheduled was cancelled; a revoke the owner asked for stays quiet", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    await revokeApprovals(postId, "revoked in web");
    expect(notifier).not.toHaveBeenCalled();
    await approvePost(postId, { via: "web" });
    await revokeApprovals(postId, "linkedin variant edited in web", { label: "LinkedIn text edited", notify: true });
    expect(attention()).toEqual([`Post ${postId} changed after you approved it (LinkedIn text edited). Approve it again to keep its schedule.`]);
    // Autosave fires again: nothing left, so no second notice.
    await revokeApprovals(postId, "linkedin variant edited in web", { label: "LinkedIn text edited", notify: true });
    expect(attention()).toHaveLength(1);
  });

  it("approvePost refuses when the content changes between hashing and commit", async () => {
    const { postId, variantIds } = await seedPost({ kind: "social_only", platforms: ["x"] });
    midApproval.fn = async () => {
      await db().update(schema.variants).set({ body: "edited mid-approval" }).where(eq(schema.variants.id, variantIds.x!));
    };
    try {
      const err = await approvePost(postId, { via: "web" }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApprovalBlockedError);
      expect((err as ApprovalBlockedError).code).toBe("changed_during_approval");
      expect((err as Error).message).toBe("This post changed while it was being approved. Look it over and approve it again.");
    } finally {
      midApproval.fn = null;
    }
    expect(await pubsOf(postId)).toHaveLength(0);
    expect(await db().select().from(schema.approvals)).toHaveLength(0);
  });

  it("approvePost refuses when images start while it approves", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    midApproval.fn = async () => beginImageWork(postId);
    try {
      await expect(approvePost(postId, { via: "web" })).rejects.toThrow(IMAGES_RUNNING_MESSAGE);
    } finally {
      midApproval.fn = null;
    }
    expect(await pubsOf(postId)).toHaveLength(0);
  });
});

describe("the scheduled drift check (item 3)", () => {
  it("voids a publication due within a day whose content drifted, once, and skips later ones and running images", async () => {
    const soon = await seedPost({ kind: "social_only", platforms: ["x"], slug: "soon" });
    const later = await seedPost({ kind: "social_only", platforms: ["linkedin"], slug: "later" });
    const busy = await seedPost({ kind: "social_only", platforms: ["threads"], slug: "busy" });
    await approvePost(soon.postId, { via: "web", at: new Date(Date.now() + 3 * 3600_000) });
    await approvePost(later.postId, { via: "web", at: new Date(Date.now() + 3 * 86_400_000) });
    await approvePost(busy.postId, { via: "web", at: new Date(Date.now() + 3600_000) });
    for (const p of [soon, later, busy]) await swapImages(p.postId);
    beginImageWork(busy.postId);

    const r = await checkScheduledDrift();
    expect(r.voided).toEqual([soon.postId]);
    expect((await pubFor(soon.postId, "x")).status).toBe("failed");
    expect((await pubFor(later.postId, "linkedin")).status).toBe("pending");
    expect((await pubFor(busy.postId, "threads")).status).toBe("pending");
    expect(attention()).toEqual([changedAfterApprovalText(soon.postId)]);

    endImageWork(busy.postId);
    const again = await checkScheduledDrift();
    expect(again.voided).toEqual([busy.postId]);
    expect(attention()).toHaveLength(2); // one each, never repeated for the same publication
    await checkScheduledDrift();
    expect(attention()).toHaveLength(2);
  });

  it("runs hourly from the approvals.check job, with stale claims swept", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web", at: new Date(Date.now() + 3600_000) });
    await swapImages(postId);
    await handlers[JOBS.approvalsCheck]({});
    expect((await pubFor(postId, "x")).error).toBe("approval revoked");
  });
});

describe("the incident replayed: blog fails because the post changed after approval", () => {
  it("fails with a stored reason and no DRY RUN tag, voids the rest with one notice, and Retry refuses", async () => {
    const { postId } = await seedPost();
    const errSpy = vi.spyOn(logger, "error");
    await approvePost(postId, { via: "web" });
    // The image run that slipped past (before this fix) wrote new images a second later.
    await swapImages(postId);
    const blog = await pubFor(postId, "blog");
    await db().update(schema.publications).set({ runAt: new Date(Date.now() - 1000) }).where(eq(schema.publications.id, blog.id));
    await publishVariant(blog.id);

    const failed = await pubFor(postId, "blog");
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/^content changed after approval/);
    expect((failed.response as { reason?: string }).reason).toBe("content_changed");
    expect(failed.dryRun).toBe(false); // it never got as far as deciding its mode
    expect(needsReapproval(failed)).toBe(true);
    expect(ranAsDryRun(failed)).toBe(false);
    // Logged for docker logs (item 6).
    expect(errSpy.mock.calls.some(([o, m]) => m === "publication failed" && (o as { publicationId: number }).publicationId === blog.id && (o as { reason: string }).reason === "content_changed")).toBe(true);

    // The socials were set to fail one by one; now they are cancelled together with one notice.
    const socials = (await pubsOf(postId)).filter((p) => p.platform !== "blog");
    expect(socials.every((p) => p.status === "failed" && p.error === "approval revoked")).toBe(true);
    expect(attention()).toEqual([changedAfterApprovalText(postId)]);
    expect(await postStatus(postId)).toBe("in_review");

    // Retry would only fail again: refused with the plain message, nothing queued.
    testEnqueued.length = 0;
    const r = await retryAction(blog.id, { via: "web" });
    expect(r).toEqual({ ok: false, code: "conflict", message: "This post changed after it was approved. Approve it again instead of retrying." });
    expect(r.ok ? "" : r.message).toBe(RETRY_CHANGED_MESSAGE);
    expect(testEnqueued).toHaveLength(0);
    expect((await pubFor(postId, "blog")).status).toBe("failed");

    // Approving again works and schedules the new content.
    await approvePost(postId, { via: "web" });
    const fresh = await pubFor(postId, "blog");
    expect(fresh.status).toBe("pending");
    expect(fresh.contentHash).toBe(await contentHashFor(postId, "blog"));
  });

  it("a post left failed by its publications can be approved again", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    await db().update(schema.variants).set({ body: "changed" }).where(eq(schema.variants.postId, postId));
    const x = await pubFor(postId, "x");
    await db().update(schema.publications).set({ runAt: new Date(Date.now() - 1000) }).where(eq(schema.publications.id, x.id));
    await publishVariant(x.id);
    expect(await postStatus(postId)).toBe("failed");
    await approvePost(postId, { via: "web" });
    expect((await pubFor(postId, "x")).status).toBe("pending");
  });

  it("older rows without a stored reason read the same way from their error text", async () => {
    const legacy = { status: "failed", error: "content changed after approval; the approval is void. Approve the new version.", response: { claimedAt: "x" } };
    expect(failReason(legacy)).toBe("content_changed");
    expect(failReason({ status: "failed", error: "no valid approval for this content (revoked or missing)" })).toBe("no_approval");
    expect(failReason({ status: "failed", error: "GitHub said 500" })).toBeNull();
  });
});

describe("blog failures and the socials waiting on it (item 7)", () => {
  it("tells the owner once, naming the socials on hold, when the blog fails for another reason", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    // The blog goes live with GitHub not connected: a definite failure that is not a content change.
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA, DRY_RUN: "false" });
    const settings = await getSettings();
    await updateSetting("platforms", { ...settings.platforms, live: { ...settings.platforms.live, blog: true } });
    const blog = await pubFor(postId, "blog");
    await db().update(schema.publications).set({ runAt: new Date(Date.now() - 1000) }).where(eq(schema.publications.id, blog.id));
    await publishVariant(blog.id);
    expect((await pubFor(postId, "blog")).status).toBe("failed");
    expect(attention()).toHaveLength(1);
    expect(attention()[0]).toMatch(
      new RegExp(`^Blog not published for post ${postId}: .*GitHub.*\\. Its LinkedIn, X, Threads and Instagram posts are on hold until the blog goes out\\. Retry the blog once it's fixed\\.$`),
    );
    // Each social then fails at its own time, never without the blog, and adds no notice of its own.
    for (const p of ["linkedin", "x"] as const) {
      const s = await pubFor(postId, p);
      await db().update(schema.publications).set({ runAt: new Date(Date.now() - 1000) }).where(eq(schema.publications.id, s.id));
      await publishVariant(s.id);
      const after = await pubFor(postId, p);
      expect(after.status).toBe("failed");
      expect((after.response as { reason?: string }).reason).toBe("blog_not_out");
    }
    expect(attention()).toHaveLength(1);
    // Retrying a social before the blog is refused (it would fail at the gate again).
    const r = await retryAction((await pubFor(postId, "x")).id, { via: "web" });
    expect(r).toMatchObject({ ok: false, message: RETRY_BLOG_FIRST_MESSAGE });
  });
});

describe("stale claims (item 8)", () => {
  it("a blog stuck in publishing no longer holds its socials forever, and the sweep marks it unknown", async () => {
    const { postId } = await seedPost();
    await approvePost(postId, { via: "web" });
    const blog = await pubFor(postId, "blog");
    const long = new Date(Date.now() - 6 * 3600_000).toISOString();
    await db().update(schema.publications).set({ status: "publishing", attempts: 1, response: { claimedAt: long } }).where(eq(schema.publications.id, blog.id));
    const li = await pubFor(postId, "linkedin");
    await db().update(schema.publications).set({ runAt: new Date(Date.now() - 1000) }).where(eq(schema.publications.id, li.id));
    await publishVariant(li.id);
    expect((await pubFor(postId, "blog")).status).toBe("unknown");
    expect((await pubFor(postId, "linkedin")).status).toBe("failed");
    expect(testEnqueued.some((j) => (j.data as { publicationId?: number }).publicationId === li.id && String(j.opts?.singletonKey).includes(":wait:"))).toBe(false);
    expect(attention()[0]).toMatch(new RegExp(`^Blog result unknown for post ${postId}\\. Its LinkedIn, X, Threads and Instagram posts are on hold`));
  });

  it("sweepStaleClaims moves only old publishing rows to unknown", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x", "linkedin"] });
    await approvePost(postId, { via: "web" });
    const x = await pubFor(postId, "x");
    const li = await pubFor(postId, "linkedin");
    await db().update(schema.publications).set({ status: "publishing", response: { claimedAt: new Date(Date.now() - 6 * 3600_000).toISOString() } }).where(eq(schema.publications.id, x.id));
    await db().update(schema.publications).set({ status: "publishing", response: { claimedAt: new Date().toISOString() } }).where(eq(schema.publications.id, li.id));
    expect(await sweepStaleClaims()).toEqual([x.id]);
    expect((await pubFor(postId, "x")).status).toBe("unknown");
    expect((await pubFor(postId, "linkedin")).status).toBe("publishing");
  });
});

describe("retry and re-approval (items 4 and 8)", () => {
  it("a retry that can work is queued, in the mode the platform is in now", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    const x = await pubFor(postId, "x");
    await db().update(schema.publications).set({ status: "failed", error: "X said 503", attempts: 1, response: { reason: "content_changed" } }).where(eq(schema.publications.id, x.id));
    testEnqueued.length = 0;
    const r = await retryAction(x.id, { via: "web" });
    expect(r.ok).toBe(true);
    const after = await pubFor(postId, "x");
    expect(after.status).toBe("pending");
    expect(after.dryRun).toBe(true);
    expect((after.response as { reason?: string } | null)?.reason).toBeUndefined(); // an old reason doesn't stick
    expect(testEnqueued.filter((j) => j.name === JOBS.publishVariant)).toHaveLength(1);
  });

  it("refuses a retry whose approval was taken back", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    const x = await pubFor(postId, "x");
    await db().update(schema.publications).set({ status: "failed", error: "X said 503", attempts: 1 }).where(eq(schema.publications.id, x.id));
    await db().update(schema.approvals).set({ revokedAt: new Date() }).where(eq(schema.approvals.postId, postId));
    const r = await retryAction(x.id, { via: "web" });
    expect(r).toMatchObject({ ok: false, message: "The approval for this post was taken back. Approve it again instead of retrying." });
    expect((await pubFor(postId, "x")).response).toMatchObject({ reason: "no_approval" });
  });

  it("approving the same content again requeues a definite failure instead of saying scheduled and doing nothing", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    const x = await pubFor(postId, "x");
    await db().update(schema.publications).set({ status: "failed", error: "X said 503", attempts: 1 }).where(eq(schema.publications.id, x.id));
    await db().update(schema.posts).set({ status: "in_review" }).where(eq(schema.posts.id, postId));
    testEnqueued.length = 0;
    await approvePost(postId, { via: "web" });
    expect((await pubFor(postId, "x")).status).toBe("pending");
    expect(testEnqueued.filter((j) => j.name === JOBS.publishVariant && (j.data as { publicationId: number }).publicationId === x.id)).toHaveLength(1);
  });
});

describe("the DRY RUN tag (item 5)", () => {
  it("is stored as the mode the platform is in at approval, and settled against current settings for queued rows", async () => {
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA, DRY_RUN: "false" });
    const s = await getSettings();
    await updateSetting("platforms", { ...s.platforms, live: { ...s.platforms.live, x: true }, killSwitch: false });
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x", "linkedin"] });
    await approvePost(postId, { via: "web" });
    expect((await pubFor(postId, "x")).dryRun).toBe(false);
    expect((await pubFor(postId, "linkedin")).dryRun).toBe(true);
    // The owner switches X back to test mode: the queue says so, whatever was stored.
    await updateSetting("platforms", { ...s.platforms, live: { ...s.platforms.live, x: false }, killSwitch: false });
    const up = await upcomingPublications();
    expect(up.find((p) => p.platform === "x")!.dryRun).toBe(true);
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA, DRY_RUN: "true" });
  });

  it("a row that failed before its mode was decided reads as no dry run, with its reason", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    const x = await pubFor(postId, "x");
    // An old row: failed before the mode was decided, flag left at true, reason only in the error text.
    await db()
      .update(schema.publications)
      .set({ status: "failed", dryRun: true, attempts: 1, error: "content changed after approval; the approval is void. Approve the new version." })
      .where(eq(schema.publications.id, x.id));
    const [row] = await db()
      .select({ dryRun: publicationDryRunSql, reason: publicationReasonSql })
      .from(schema.publications)
      .where(eq(schema.publications.id, x.id));
    expect(row).toEqual({ dryRun: false, reason: "content_changed" });
    // One that really ran as a dry run keeps its tag.
    await db().update(schema.publications).set({ request: { mode: "dry_run" }, error: "validation failed" }).where(eq(schema.publications.id, x.id));
    const [ran] = await db().select({ dryRun: publicationDryRunSql, reason: publicationReasonSql }).from(schema.publications).where(eq(schema.publications.id, x.id));
    expect(ran).toEqual({ dryRun: true, reason: null });
  });
});

describe("review cards after a change that left the approval valid (item 8)", () => {
  it("review.send keeps a scheduled post scheduled while its publications still wait", async () => {
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approvePost(postId, { via: "web" });
    await handlers[JOBS.reviewSend]({ postId });
    expect(await postStatus(postId)).toBe("scheduled");
    await revokeApprovals(postId, "test");
    await handlers[JOBS.reviewSend]({ postId });
    expect(await postStatus(postId)).toBe("in_review");
    expect(texts()).toEqual([]);
  });
});
