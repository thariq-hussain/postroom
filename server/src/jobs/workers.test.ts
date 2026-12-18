import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

vi.mock("../pipeline/ingest/index.js", () => ({ ingestAll: vi.fn(async () => ({ sources: 1, newItems: 2 })), ingestSource: vi.fn() }));
vi.mock("../pipeline/cluster.js", () => ({ clusterNew: vi.fn(async () => ({ stories: 1 })) }));
vi.mock("../pipeline/score.js", () => ({ scoreNew: vi.fn(async () => ({ scored: 1 })) }));
vi.mock("../pipeline/pick.js", () => ({ buildShortlist: vi.fn(async () => [3, 1]), autoConfirmPick: vi.fn(async () => 9) }));
vi.mock("../pipeline/research.js", () => ({ researchPost: vi.fn() }));
vi.mock("../pipeline/write.js", () => ({ draftPost: vi.fn(), writeVariants: vi.fn() }));
vi.mock("../pipeline/newsletter.js", () => ({ draftNewsletter: vi.fn(async () => 4) }));
vi.mock("../pipeline/learn.js", () => ({ learnFromEdits: vi.fn(async () => ({ rulesAdded: 0 })) }));
vi.mock("../images/index.js", () => ({ generatePostImages: vi.fn() }));
vi.mock("../pipeline/publish.js", () => ({ publishVariant: vi.fn(async () => undefined), publishNewsletter: vi.fn(), sweepStaleClaims: vi.fn(async () => []) }));
vi.mock("../pipeline/metrics.js", () => ({ pullMetrics: vi.fn(), checkAccounts: vi.fn() }));
vi.mock("../pipeline/approve.js", () => ({ revokeApprovals: vi.fn(), checkScheduledDrift: vi.fn(async () => ({ checked: 0, voided: [] })) }));
vi.mock("../telegram/messages.js", () => ({
  notify: vi.fn(async () => undefined),
  sendShortlist: vi.fn(async () => undefined),
  sendReview: vi.fn(async () => undefined),
  sendNewsletterReview: vi.fn(async () => undefined),
  sendPublishReport: vi.fn(async () => true),
}));
const schedule = vi.fn(async () => undefined);
const unschedule = vi.fn(async () => undefined);
vi.mock("./queue.js", async (orig) => ({
  ...(await orig<typeof import("./queue.js")>()),
  getQueue: () => ({ schedule, unschedule }),
}));

import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { setConfigForTests } from "../config.js";
import { JOBS, testEnqueued } from "./queue.js";
import { setPaused } from "../api/runtime.js";
import { backupDatabase, handlers, pruneBackups, registerSchedules } from "./workers.js";
import { buildShortlist } from "../pipeline/pick.js";
import { publishVariant } from "../pipeline/publish.js";
import { sendNewsletterReview, sendPublishReport, sendReview, sendShortlist } from "../telegram/messages.js";

describe("job workers", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
    vi.clearAllMocks();
  });
  afterAll(closeDb);

  it("binds every job name", () => {
    for (const name of Object.values(JOBS)) expect(typeof handlers[name], name).toBe("function");
  });

  it("chains ingest to cluster to score", async () => {
    await handlers[JOBS.ingestAll]({});
    expect(testEnqueued.map((j) => j.name)).toEqual(["cluster.new"]);
    await handlers[JOBS.clusterNew]({});
    expect(testEnqueued.map((j) => j.name)).toEqual(["cluster.new", "score.new"]);
  });

  it("sends the shortlist and queues the auto confirm", async () => {
    const before = Date.now();
    await handlers[JOBS.pickDaily]({});
    expect(sendShortlist).toHaveBeenCalledWith([3, 1]);
    const job = testEnqueued.find((j) => j.name === "pick.autoconfirm");
    const at = (job?.opts?.startAfter as Date).getTime();
    expect(at - before).toBeGreaterThanOrEqual(30 * 60_000 - 1000);
    expect(at - before).toBeLessThan(31 * 60_000);
  });

  it("holds scheduled pick and publish jobs for an hour while paused", async () => {
    const db = getDb();
    const [post] = await db.insert(schema.posts).values({ title: "T", status: "scheduled" }).returning();
    const [v] = await db.insert(schema.variants).values({ postId: post!.id, platform: "x", body: "hi" }).returning();
    const [pub] = await db.insert(schema.publications).values({ variantId: v!.id, postId: post!.id, platform: "x", idempotencyKey: "k1", contentHash: "h" }).returning();
    const [nl] = await db.insert(schema.newsletters).values({ weekStart: "2026-12-14", subject: "S", status: "approved" }).returning();
    await setPaused(true, "system");
    await handlers[JOBS.pickDaily]({});
    await handlers[JOBS.publishVariant]({ publicationId: pub!.id });
    await handlers[JOBS.newsletterSend]({ newsletterId: nl!.id });
    expect(buildShortlist).not.toHaveBeenCalled();
    expect(publishVariant).not.toHaveBeenCalled();
    expect(testEnqueued.map((j) => j.name)).toEqual(["pick.daily", "publish.variant", "newsletter.send"]);
    for (const j of testEnqueued) {
      const delay = (j.opts?.startAfter as Date).getTime() - Date.now();
      expect(delay).toBeGreaterThan(59 * 60_000);
    }
    expect(testEnqueued[1]?.opts?.retryLimit).toBe(0);
    expect(testEnqueued[1]?.opts?.singletonKey).toBe(`held:publish.variant:${pub!.id}`);
    // Nothing left to wait for (no row, or no longer pending or approved): the job ends instead of waiting again.
    testEnqueued.length = 0;
    await handlers[JOBS.publishVariant]({ publicationId: 999 });
    await db.update(schema.newsletters).set({ status: "sent" }).where(eq(schema.newsletters.id, nl!.id));
    await handlers[JOBS.newsletterSend]({ newsletterId: nl!.id });
    expect(testEnqueued).toHaveLength(0);
    // A manual run (from the web) is not held.
    await handlers[JOBS.pickDaily]({ manual: true });
    expect(buildShortlist).toHaveBeenCalled();
  });

  it("publishes, then reports", async () => {
    await handlers[JOBS.publishVariant]({ publicationId: 5 });
    expect(publishVariant).toHaveBeenCalledWith(5);
    expect(sendPublishReport).not.toHaveBeenCalled(); // no such publication row
    await expect(handlers[JOBS.publishVariant]({ publicationId: "x" })).rejects.toThrow();
  });

  it("moves a post to review and sends the card", async () => {
    const [post] = await getDb().insert(schema.posts).values({ title: "T", status: "drafting" }).returning();
    await handlers[JOBS.reviewSend]({ postId: post!.id });
    const [row] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, post!.id));
    expect(row?.status).toBe("in_review");
    expect(sendReview).toHaveBeenCalledWith(post!.id);

    vi.clearAllMocks();
    await getDb().update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, post!.id));
    await handlers[JOBS.reviewSend]({ postId: post!.id });
    expect(sendReview).not.toHaveBeenCalled();
  });

  it("drafts the newsletter and sends its card", async () => {
    await handlers[JOBS.newsletterDraft]({});
    expect(sendNewsletterReview).toHaveBeenCalledWith(4);
  });

  it("registers schedules in the app time zone (TZ)", async () => {
    await registerSchedules();
    const calls = schedule.mock.calls as unknown as [string, string, object, { tz: string }][];
    expect(calls.map((c) => [c[0], c[1]])).toEqual([
      ["ingest.all", "0 */2 * * *"],
      ["pick.daily", "30 6 * * 1-5"],
      ["newsletter.draft", "0 9 * * 5"],
      ["metrics.pull", "0 */6 * * *"],
      ["metrics.site", "15 5 * * *"],
      ["accounts.check", "0 5 * * *"],
      ["approvals.check", "7 * * * *"],
      ["learn.voice", "0 3 * * 0"],
      ["backup.db", "30 3 * * *"],
    ]);
    for (const c of calls) expect(c[3]).toEqual({ tz: "Etc/GMT-4" });
  });

  it("skips the backup with a warning when pg_dump is missing", async () => {
    const dir = "/tmp/postroom-test-backups-e";
    setConfigForTests({ DATABASE_URL: "postgres://u:p%40ss@db:5432/postroom", BACKUP_DIR: dir });
    const missing = Object.assign(new Error("spawn pg_dump ENOENT"), { code: "ENOENT" });
    const res = await backupDatabase(async () => {
      throw missing;
    });
    expect(res.file).toBeNull();

    let seenEnv: NodeJS.ProcessEnv = {};
    let seenArgs: string[] = [];
    const ok = await backupDatabase(async (_cmd, args, env) => {
      seenEnv = env;
      seenArgs = args;
    });
    expect(ok.file).toMatch(/postroom-.*\.dump$/);
    expect(seenEnv.PGPASSWORD).toBe("p@ss");
    expect(seenArgs.join(" ")).not.toContain("p@ss");
    // The pool was opened on the test database before the config change, so events land there.
    const events = await getDb().select().from(schema.events);
    expect(events.map((e) => [e.type, e.level])).toEqual([
      ["backup.skipped", "warn"],
      ["backup.done", "info"],
    ]);
    await resetTestDb();
  });

  it("keeps 14 days of backups", async () => {
    const dir = "/tmp/postroom-test-prune-e";
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const old = path.join(dir, "postroom-old.dump");
    await writeFile(old, "x");
    await writeFile(path.join(dir, "postroom-new.dump"), "x");
    await writeFile(path.join(dir, "other.txt"), "x");
    const past = new Date(Date.now() - 15 * 86400_000);
    await utimes(old, past, past);
    expect(await pruneBackups(dir)).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(["other.txt", "postroom-new.dump"]);
  });
});
