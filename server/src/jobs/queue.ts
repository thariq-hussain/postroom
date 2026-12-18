import { AsyncLocalStorage } from "node:async_hooks";
import { PgBoss } from "pg-boss";
import { loadConfig } from "../config.js";
import { logger } from "../lib/logger.js";

/** Every job name in the system. Payload types live next to each handler. */
export const JOBS = {
  ingestAll: "ingest.all",
  ingestSource: "ingest.source",
  clusterNew: "cluster.new",
  scoreNew: "score.new",
  pickDaily: "pick.daily",
  pickAutoConfirm: "pick.autoconfirm",
  researchStory: "research.story",
  draftPost: "draft.post",
  imagePost: "image.post",
  reviewSend: "review.send",
  reviseVariants: "revise.variants",
  publishVariant: "publish.variant",
  metricsPull: "metrics.pull",
  metricsSite: "metrics.site",
  accountsCheck: "accounts.check",
  approvalsCheck: "approvals.check",
  newsletterDraft: "newsletter.draft",
  newsletterSend: "newsletter.send",
  learnVoice: "learn.voice",
  backupDb: "backup.db",
  highlightShortlist: "highlight.shortlist",
  readShared: "share.read",
} as const;
export type JobName = (typeof JOBS)[keyof typeof JOBS];

let boss: PgBoss | undefined;

export async function startQueue(): Promise<PgBoss> {
  if (boss) return boss;
  boss = new PgBoss({ connectionString: loadConfig().DATABASE_URL, schema: "pgboss" });
  boss.on("error", (err) => logger.error({ err }, "pg-boss error"));
  await boss.start();
  for (const name of Object.values(JOBS)) {
    await boss.createQueue(name).catch(() => undefined);
  }
  return boss;
}

export function getQueue(): PgBoss {
  if (!boss) throw new Error("queue not started");
  return boss;
}

export async function stopQueue(): Promise<void> {
  await boss?.stop({ graceful: true });
  boss = undefined;
}

export type EnqueueOptions = {
  startAfter?: Date | number;
  singletonKey?: string;
  retryLimit?: number;
  retryDelay?: number;
  retryBackoff?: boolean;
};

/**
 * Enqueue a job. In tests (no queue started) jobs are recorded in `testEnqueued` instead.
 */
export const testEnqueued: { name: JobName; data: object; opts?: EnqueueOptions }[] = [];

export async function enqueue(name: JobName, data: object = {}, opts: EnqueueOptions = {}): Promise<string | null> {
  if (!boss) {
    testEnqueued.push({ name, data, opts });
    return null;
  }
  return boss.send(name, data, {
    retryLimit: opts.retryLimit ?? 3,
    retryDelay: opts.retryDelay ?? 30,
    retryBackoff: opts.retryBackoff ?? true,
    ...(opts.startAfter !== undefined ? { startAfter: opts.startAfter } : {}),
    ...(opts.singletonKey ? { singletonKey: opts.singletonKey } : {}),
  });
}

export type Handler<T> = (data: T) => Promise<void>;

/** Which attempt of the current job is running, so a handler can tell whether pg-boss will try it again. */
const attempt = new AsyncLocalStorage<{ retryCount: number; retryLimit: number }>();

/** True when the running job will be retried automatically if it throws now. False outside a queued job. */
export function willRetry(): boolean {
  const a = attempt.getStore();
  return a !== undefined && a.retryCount < a.retryLimit;
}

/** Run fn as if it were attempt `retryCount` of a job allowed `retryLimit` retries. For tests. */
export function runAsAttempt<T>(retryCount: number, retryLimit: number, fn: () => Promise<T>): Promise<T> {
  return attempt.run({ retryCount, retryLimit }, fn);
}

/** Register a handler that runs once per job. Throwing marks the job failed (and retried per its options). */
export async function registerWorker<T>(name: JobName, handler: Handler<T>): Promise<void> {
  const b = getQueue();
  await b.work<T, void, { includeMetadata: true }>(name, { includeMetadata: true }, async (jobs) => {
    for (const job of jobs) {
      const started = Date.now();
      try {
        await attempt.run({ retryCount: job.retryCount, retryLimit: job.retryLimit }, () => handler(job.data));
        logger.info({ job: name, id: job.id, ms: Date.now() - started }, "job done");
      } catch (err) {
        logger.error({ job: name, id: job.id, err }, "job failed");
        throw err;
      }
    }
  });
}
