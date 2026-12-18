import { spawn } from "node:child_process";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import type { Platform, PostStatus } from "../db/schema.js";
import { logger } from "../lib/logger.js";
import { recordEvent } from "../lib/events.js";
import { getSettings } from "../lib/settings.js";
import { appTz } from "../lib/tz.js";
import { enqueue, getQueue, JOBS, registerWorker, type JobName } from "./queue.js";
import { ingestAll, ingestSource } from "../pipeline/ingest/index.js";
import { clusterNew } from "../pipeline/cluster.js";
import { scoreNew } from "../pipeline/score.js";
import { alertStrongStories } from "../pipeline/strong-stories.js";
import { highlightShortlisted } from "../pipeline/highlight.js";
import { readSharedPost } from "../pipeline/share/index.js";
import { findStoryImages } from "../pipeline/story-images.js";
import { autoConfirmPick, buildShortlist } from "../pipeline/pick.js";
import { researchPost, setPostFailed } from "../pipeline/research.js";
import { isStorageError, storageMessage } from "../lib/storage.js";
import { draftPost, writeVariants } from "../pipeline/write.js";
import { draftNewsletter } from "../pipeline/newsletter.js";
import { learnFromEdits } from "../pipeline/learn.js";
import { generatePostImages } from "../images/index.js";
import { publishNewsletter, publishVariant, sweepStaleClaims } from "../pipeline/publish.js";
import { checkScheduledDrift } from "../pipeline/approve.js";
import { checkAccounts, pullMetrics } from "../pipeline/metrics.js";
import { pullSiteMetrics } from "../pipeline/site-metrics.js";
import { isPaused } from "../api/runtime.js";
import { notify, sendNewsletterReview, sendPublishReport, sendReview, sendShortlist } from "../telegram/messages.js";
import { PLATFORMS } from "../db/schema.js";
import { stopMessage } from "../pipeline/retry.js";
import { pushAutoPicked, pushPostStopped, pushGeneral, pushNewsletterReview, pushPublishReport, pushReview, pushShortlist } from "../push/notify.js";

const HOUR_MS = 3600_000;

const PostJob = z.object({ postId: z.coerce.number().int().positive() });
const PublicationJob = z.object({ publicationId: z.coerce.number().int().positive() });
const NewsletterJob = z.object({ newsletterId: z.coerce.number().int().positive() });
const SourceJob = z.object({ sourceId: z.coerce.number().int().positive() });
const ManualJob = z.object({ manual: z.boolean().optional() }).passthrough();
const ReviseJob = z.object({ postId: z.coerce.number().int().positive(), platforms: z.array(z.enum(PLATFORMS)).optional() });

/**
 * When paused, scheduled pick and publish jobs put themselves back one hour later.
 * Returns true when the job was held.
 */
export async function holdIfPaused(name: JobName, data: object, manual = false): Promise<boolean> {
  if (manual || !(await isPaused())) return false;
  const target = await heldTarget(name, data);
  if (target === "gone") {
    // Its publication or newsletter was cancelled, sent or deleted: nothing left to wait for, so let the job end.
    logger.info({ job: name }, "paused: job dropped, nothing left to run");
    return true;
  }
  await enqueue(name, data, {
    startAfter: new Date(Date.now() + HOUR_MS),
    retryLimit: name === JOBS.publishVariant || name === JOBS.newsletterSend ? 0 : 3,
    // One waiting copy per publication or newsletter, even if it was approved twice.
    ...(target ? { singletonKey: `held:${name}:${target}` } : {}),
  });
  logger.info({ job: name }, "paused: job moved one hour later");
  await recordEvent({ type: "job.held", data: { job: name } });
  return true;
}

/** For a held publish or newsletter job: its row id while it still waits to run, "gone" when it no longer needs to. */
async function heldTarget(name: JobName, data: object): Promise<string | number | "gone" | null> {
  if (name === JOBS.publishVariant) {
    const { publicationId } = PublicationJob.parse(data);
    const [pub] = await getDb().select({ status: schema.publications.status }).from(schema.publications).where(eq(schema.publications.id, publicationId));
    return pub?.status === "pending" ? publicationId : "gone";
  }
  if (name === JOBS.newsletterSend) {
    const { newsletterId } = NewsletterJob.parse(data);
    const [n] = await getDb().select({ status: schema.newsletters.status }).from(schema.newsletters).where(eq(schema.newsletters.id, newsletterId));
    return n?.status === "approved" ? newsletterId : "gone";
  }
  return null;
}

/** Statuses where a fresh review card makes no sense. */
const NO_REVIEW: PostStatus[] = ["publishing", "published", "partially_published", "skipped"];

/** Handlers by job name. Exported so tests can run them without pg-boss. */

/** Highlighter marks and card pictures for the shortlist. Neither may fail the job that calls it. */
async function enrichShortlisted(): Promise<void> {
  await highlightShortlisted().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "highlights failed"));
  await findStoryImages().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "story images failed"));
}

export const handlers: Record<JobName, (data: unknown) => Promise<void>> = {
  [JOBS.ingestAll]: async () => {
    const res = await ingestAll();
    logger.info(res, "ingest done");
    await enqueue(JOBS.clusterNew, {}, { singletonKey: "cluster.new" });
  },
  [JOBS.ingestSource]: async (data) => {
    const { sourceId } = SourceJob.parse(data);
    await ingestSource(sourceId);
    await enqueue(JOBS.clusterNew, {}, { singletonKey: "cluster.new" });
  },
  [JOBS.clusterNew]: async () => {
    await clusterNew();
    await enqueue(JOBS.scoreNew, {}, { singletonKey: "score.new" });
  },
  [JOBS.scoreNew]: async () => {
    await scoreNew();
    // A failed heads-up must not fail scoring (pg-boss would retry the whole run).
    await alertStrongStories().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "strong story alert failed"));
    // Catches any shortlisted story still without highlighter marks (a failed call, or one added at startup).
    await enrichShortlisted();
  },
  [JOBS.highlightShortlist]: async () => {
    await highlightShortlisted();
    await findStoryImages().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "story images failed"));
  },
  [JOBS.pickDaily]: async (data) => {
    const { manual } = ManualJob.parse(data ?? {});
    if (await holdIfPaused(JOBS.pickDaily, data ?? {}, manual)) return;
    const ids = await buildShortlist();
    // Marks first, so the shortlist already has them when the owner opens it from the notification.
    await enrichShortlisted();
    await sendShortlist(ids);
    await pushShortlist(ids);
    if (ids.length > 0) {
      const s = await getSettings();
      await enqueue(JOBS.pickAutoConfirm, {}, { startAfter: new Date(Date.now() + s.gates.pickAutoConfirmMinutes * 60_000) });
    }
  },
  [JOBS.pickAutoConfirm]: async (data) => {
    if (await holdIfPaused(JOBS.pickAutoConfirm, data ?? {})) return;
    const postId = await autoConfirmPick();
    if (postId) {
      await notify(`No pick came in, so I took the top story. Post #${postId} is being written.`);
      await pushAutoPicked(postId);
    }
  },
  [JOBS.readShared]: async (data) => {
    await readSharedPost(PostJob.parse(data).postId);
  },
  [JOBS.researchStory]: async (data) => {
    await researchPost(PostJob.parse(data).postId);
  },
  [JOBS.draftPost]: async (data) => {
    await draftPost(PostJob.parse(data).postId);
  },
  [JOBS.imagePost]: async (data) => {
    const { postId } = PostJob.parse(data);
    try {
      await generatePostImages(postId);
    } catch (err) {
      // A disk that can't be written won't fix itself on retry: fail the post now, with the reason.
      const msg = stopMessage(err);
      if (msg) {
        await setPostFailed(postId, "images", new Error(msg));
        await pushPostStopped(postId, msg);
        return;
      }
      if (!isStorageError(err)) throw err;
      await setPostFailed(postId, "images", new Error(storageMessage(err)));
    }
  },
  [JOBS.reviewSend]: async (data) => {
    const { postId } = PostJob.parse(data);
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    if (!post || NO_REVIEW.includes(post.status)) return;
    // A post still scheduled under a valid approval (a change that left what it sends the same) stays scheduled;
    // anything that changed it was voided before this ran and moved it back to review already.
    const [waiting] = await getDb()
      .select({ id: schema.publications.id })
      .from(schema.publications)
      .where(and(eq(schema.publications.postId, postId), eq(schema.publications.status, "pending")))
      .limit(1);
    if (!(waiting && (post.status === "approved" || post.status === "scheduled"))) {
      await getDb().update(schema.posts).set({ status: "in_review", updatedAt: new Date() }).where(eq(schema.posts.id, postId));
    }
    await sendReview(postId);
    await pushReview(postId);
  },
  [JOBS.reviseVariants]: async (data) => {
    const { postId, platforms } = ReviseJob.parse(data);
    await writeVariants(postId, platforms as Platform[] | undefined);
  },
  [JOBS.publishVariant]: async (data) => {
    const { publicationId } = PublicationJob.parse(data);
    if (await holdIfPaused(JOBS.publishVariant, { publicationId })) return;
    try {
      await publishVariant(publicationId);
    } finally {
      const [pub] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, publicationId));
      if (pub) {
        await sendPublishReport(pub.postId).catch((err) => logger.warn({ err }, "publish report failed"));
        await pushPublishReport(pub.postId).catch((err) => logger.warn({ err }, "push report failed"));
      }
    }
  },
  [JOBS.metricsPull]: async () => {
    await pullMetrics();
  },
  [JOBS.metricsSite]: async () => {
    await pullSiteMetrics();
  },
  [JOBS.accountsCheck]: async () => {
    await checkAccounts();
  },
  // Hourly: a publication due in the next day whose content no longer matches its approval is voided now with one
  // notice (not at its time), and a send that died part way is marked unknown so nothing waits on it forever.
  [JOBS.approvalsCheck]: async () => {
    const stale = await sweepStaleClaims();
    const drift = await checkScheduledDrift();
    if (stale.length || drift.voided.length) logger.warn({ stale, voidedPosts: drift.voided }, "approvals check found problems");
  },
  [JOBS.newsletterDraft]: async () => {
    const id = await draftNewsletter();
    if (id) {
      await sendNewsletterReview(id);
      await pushNewsletterReview(id);
    } else logger.info("no newsletter this week: nothing published");
  },
  [JOBS.newsletterSend]: async (data) => {
    const { newsletterId } = NewsletterJob.parse(data);
    if (await holdIfPaused(JOBS.newsletterSend, { newsletterId })) return;
    await publishNewsletter(newsletterId);
  },
  [JOBS.learnVoice]: async () => {
    const { rulesAdded } = await learnFromEdits();
    if (rulesAdded > 0) {
      const text = `I learned ${rulesAdded} new writing rule${rulesAdded === 1 ? "" : "s"} from your edits. Review them in Voice settings.`;
      await notify(text);
      await pushGeneral("New writing rules", text, "/settings");
    }
  },
  [JOBS.backupDb]: async () => {
    await backupDatabase();
  },
};

export async function registerAllWorkers(): Promise<void> {
  for (const name of Object.values(JOBS)) {
    await registerWorker<unknown>(name, handlers[name]);
  }
  logger.info({ count: Object.values(JOBS).length }, "job workers registered");
}

/** Recurring jobs. Safe to call again after the schedule settings change (pg-boss upserts). */
export async function registerSchedules(): Promise<void> {
  const boss = getQueue();
  const s = await getSettings();
  const tz = appTz();
  const opts = { tz };
  const plan: [JobName, string][] = [
    [JOBS.ingestAll, s.schedule.ingestCron],
    [JOBS.pickDaily, s.schedule.shortlistCron],
    [JOBS.newsletterDraft, s.schedule.newsletterCron],
    [JOBS.metricsPull, "0 */6 * * *"],
    [JOBS.metricsSite, "15 5 * * *"],
    [JOBS.accountsCheck, "0 5 * * *"],
    [JOBS.approvalsCheck, "7 * * * *"],
    [JOBS.learnVoice, "0 3 * * 0"],
    [JOBS.backupDb, "30 3 * * *"],
  ];
  for (const [name, cron] of plan) {
    if (name === JOBS.newsletterDraft && !s.newsletter.enabled) {
      await boss.unschedule(name).catch(() => undefined);
      continue;
    }
    await boss.schedule(name, cron, {}, opts);
  }
  logger.info({ tz }, "schedules registered");
}

// --- backup ----------------------------------------------------------------------------------

const BACKUP_PREFIX = "postroom-";
const KEEP_DAYS = 14;

function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  return {
    ...process.env,
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    ...(u.password ? { PGPASSWORD: decodeURIComponent(u.password) } : {}),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
}

/** pg_dump (custom format) into BACKUP_DIR, then drop backups older than 14 days. */
export async function backupDatabase(
  run: (cmd: string, args: string[], env: NodeJS.ProcessEnv) => Promise<void> = spawnAndWait,
): Promise<{ file: string | null; removed: number }> {
  const cfg = loadConfig();
  const dir = path.resolve(cfg.BACKUP_DIR);
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `${BACKUP_PREFIX}${stamp}.dump`);
  try {
    await run("pg_dump", ["--format=custom", "--no-owner", `--file=${file}`], pgEnv(cfg.DATABASE_URL));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      logger.warn("backup skipped: pg_dump is not installed");
      await recordEvent({ type: "backup.skipped", level: "warn", data: { reason: "pg_dump missing" } });
      return { file: null, removed: 0 };
    }
    await recordEvent({ type: "backup.failed", level: "error", data: { error: err instanceof Error ? err.message : String(err) } });
    throw err;
  }
  const removed = await pruneBackups(dir);
  await recordEvent({ type: "backup.done", data: { file: path.basename(file), removed } });
  return { file, removed };
}

export async function pruneBackups(dir: string, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const name of await readdir(dir)) {
    if (!name.startsWith(BACKUP_PREFIX) || !name.endsWith(".dump")) continue;
    const full = path.join(dir, name);
    const info = await stat(full);
    if (now - info.mtimeMs > KEEP_DAYS * 24 * HOUR_MS) {
      await unlink(full);
      removed++;
    }
  }
  return removed;
}

function spawnAndWait(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump exited ${code}: ${stderr.trim()}`))));
  });
}
