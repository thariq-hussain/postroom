/**
 * Approval and scheduling (hard rule 1: nothing publishes without an approval of the exact content).
 */
import { addPubStep } from "./pub-progress.js";
import { and, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { PLATFORMS, type Platform } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import { recordEvent } from "../lib/events.js";
import { IMAGE_WORK_MAX_MS, imageWorkActive } from "../lib/image-runs.js";
import { logger } from "../lib/logger.js";
import { isDryRun } from "../lib/mode.js";
import { getSettings, type Settings } from "../lib/settings.js";
import { sendNotice } from "./notifier.js";
import { enqueue, JOBS } from "../jobs/queue.js";
import { assetsForPlatform } from "../publishers/assets.js";
import type { NewsletterRow, PostRow } from "../publishers/types.js";
import { articleUrl, nextSlot, stableStringify } from "../publishers/util.js";
import { appTz } from "../lib/tz.js";
import { busyDays } from "../schedule/busy.js";
import { postLock, PUBLISHING_NOW_MESSAGE } from "./post-lock.js";

export { ALREADY_OUT_MESSAGE, MAYBE_OUT_MESSAGE, postLock, postLockMessage, PUBLISHING_NOW_MESSAGE, type PostLock } from "./post-lock.js";

const MIN_LEAD_MS = 2 * 60_000;
const SOCIAL_AFTER_BLOG_MS = 15 * 60_000;
/** A picked time this recently gone by still counts (sent as soon as it can be); an older one is dropped. */
const PICK_GRACE_MS = 10 * 60_000;
/**
 * Post statuses that can be approved. "publishing" and "partially_published" can still have platforms left to
 * approve (a failed social after the blog went out, or a post whose blog failed while its socials wait); approvePost
 * skips the platforms that are out, may be out or are being sent. A "failed" post needs publications (see below).
 */
const APPROVABLE: PostRow["status"][] = ["in_review", "approved", "scheduled", "publishing", "partially_published"];

/** An approval refused for a reason the owner can act on. The message is safe to show as is. */
export class ApprovalBlockedError extends Error {
  constructor(
    public readonly code: "images_running" | "changed_during_approval" | "publishing_now",
    message: string,
  ) {
    super(message);
    this.name = "ApprovalBlockedError";
  }
}

export const IMAGES_RUNNING_MESSAGE = "Images are still being made for this post. Approve once they're done.";
export const CHANGED_DURING_APPROVAL_MESSAGE = "This post changed while it was being approved. Look it over and approve it again.";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/**
 * Serialises approving a post with voiding its approvals, so an approval and a change of content can never
 * both miss each other. Held until the transaction ends.
 */
async function lockPost(tx: Tx, postId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(7301, ${postId}::int)`);
}

const IMAGE_STEP_KEYS = ["images", "cards"];

/**
 * True while images for this post are being made: image work in this process (web, Telegram or a job), or a
 * drafting run whose image step is still active in post_steps (seen from any process).
 */
export async function imagesInProgress(postId: number, now = new Date()): Promise<boolean> {
  if (imageWorkActive(postId, now)) return true;
  const since = new Date(now.getTime() - IMAGE_WORK_MAX_MS);
  const [row] = await getDb()
    .select({ id: schema.postSteps.id })
    .from(schema.postSteps)
    .where(
      and(
        eq(schema.postSteps.postId, postId),
        inArray(schema.postSteps.key, IMAGE_STEP_KEYS),
        eq(schema.postSteps.state, "active"),
        gte(schema.postSteps.startedAt, since),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function hasPublications(postId: number): Promise<boolean> {
  const [row] = await getDb().select({ id: schema.publications.id }).from(schema.publications).where(eq(schema.publications.postId, postId)).limit(1);
  return Boolean(row);
}

async function loadPost(postId: number): Promise<PostRow> {
  const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new Error(`post ${postId} not found`);
  return post;
}

/**
 * Deterministic hash of exactly what will be sent to a platform: variant body and extras, the selected
 * assets' sha256 in send order, the article link, and for the blog the title, slug, description, tags,
 * article body and target repo. Any edit changes it, which voids earlier approvals.
 * The blog frontmatter date (publish day) is not part of it.
 */
export async function contentHashFor(postId: number, platform: Platform, settingsArg?: Settings): Promise<string> {
  const settings = settingsArg ?? (await getSettings());
  const post = await loadPost(postId);
  const [variant] = await getDb()
    .select()
    .from(schema.variants)
    .where(and(eq(schema.variants.postId, postId), eq(schema.variants.platform, platform)));
  if (!variant) throw new Error(`post ${postId} has no ${platform} variant`);
  const assets = await assetsForPlatform(postId, platform, variant);
  const payload: Record<string, unknown> = {
    v: 1,
    platform,
    body: variant.body,
    extras: variant.extras,
    assets: assets.map((a) => ({ kind: a.kind, position: a.position, sha256: a.sha256, mime: a.mime })),
    link: articleUrl(settings, post),
  };
  if (platform === "blog") {
    payload.blog = {
      title: post.title,
      slug: post.slug,
      description: post.seoDescription,
      tags: post.tags,
      bodyMd: post.bodyMd,
      repo: settings.blog.repo,
      branch: settings.blog.branch,
      articlePathTemplate: settings.blog.articlePathTemplate,
      imagePathTemplate: settings.blog.imagePathTemplate,
      frontmatterTemplate: settings.blog.frontmatterTemplate,
    };
  }
  return sha256(stableStringify(payload));
}

export function idempotencyKey(postId: number, platform: Platform, contentHash: string): string {
  return `${postId}:${platform}:${contentHash}`;
}

/** True when social posts of this article must wait for the blog. */
export function blogRequired(post: Pick<PostRow, "kind">, settings: Settings, blogVariantEnabled: boolean): boolean {
  return post.kind === "article" && settings.platforms.enabled.blog !== false && blogVariantEnabled;
}

function enqueuePublish(publicationId: number, runAt: Date, singletonKey: string) {
  // retryLimit 0: publishing is never retried by the queue (hard rule 3).
  return enqueue(JOBS.publishVariant, { publicationId }, { startAfter: runAt, singletonKey, retryLimit: 0 });
}

export async function approvePost(
  postId: number,
  opts: { via: "telegram" | "web"; platforms?: Platform[]; at?: Date; times?: Partial<Record<Platform, Date>>; checkOnly?: boolean },
): Promise<{ scheduled: { platform: Platform; runAt: Date }[] }> {
  const db = getDb();
  const settings = await getSettings();
  const post = await loadPost(postId);
  // An image run writes new images any moment now; approving the old ones would be void at once.
  if (await imagesInProgress(postId)) throw new ApprovalBlockedError("images_running", IMAGES_RUNNING_MESSAGE);
  // A platform being sent right now: wait for its outcome rather than approve around it.
  if ((await postLock(postId, "approve")) === "publishing") throw new ApprovalBlockedError("publishing_now", PUBLISHING_NOW_MESSAGE);
  // A post whose publishing failed (for example it changed after approval) is approved again to publish it.
  if (!APPROVABLE.includes(post.status) && !(post.status === "failed" && (await hasPublications(postId)))) {
    throw new Error(`post ${postId} is "${post.status}"; only a post in review (or approved, for re-approval) can be approved`);
  }
  const variants = await db.select().from(schema.variants).where(eq(schema.variants.postId, postId));
  const eligible = (p: Platform) => {
    const v = variants.find((x) => x.platform === p);
    return Boolean(v?.enabled) && settings.platforms.enabled[p] !== false && !(p === "blog" && post.kind !== "article");
  };
  let chosen: Platform[];
  if (opts.platforms?.length) {
    const bad = opts.platforms.filter((p) => !eligible(p));
    if (bad.length) throw new Error(`cannot approve ${bad.join(", ")}: no enabled variant or the platform is off in settings`);
    chosen = [...new Set(opts.platforms)];
  } else {
    chosen = PLATFORMS.filter(eligible);
  }
  chosen.sort((a, b) => PLATFORMS.indexOf(a) - PLATFORMS.indexOf(b)); // blog first

  const existing = await db.select().from(schema.publications).where(eq(schema.publications.postId, postId)).orderBy(desc(schema.publications.id));
  const done = (p: Platform) => existing.some((e) => e.platform === p && ["published", "publishing", "unknown"].includes(e.status));
  const skipped = chosen.filter(done);
  chosen = chosen.filter((p) => !done(p));
  if (!chosen.length) {
    throw new Error(skipped.length ? `already published or in progress: ${skipped.join(", ")}` : "nothing to approve: no enabled platforms");
  }

  // Hard rule 5: socials of an article link to the blog, so the blog must be approved too.
  const blogVariant = variants.find((v) => v.platform === "blog");
  const needsBlog = blogRequired(post, settings, Boolean(blogVariant?.enabled));
  const blogPublished = existing.find((e) => e.platform === "blog" && e.status === "published");
  const blogPending = existing.find((e) => e.platform === "blog" && e.status === "pending");
  if (needsBlog && chosen.some((p) => p !== "blog") && !chosen.includes("blog") && !blogPublished && !blogPending) {
    throw new Error("approve the blog article too: social posts link to it and go out after it");
  }

  // A check before paid art is made for this approval (approve-art.ts): stop here, having written nothing.
  if (opts.checkOnly) return { scheduled: [] };

  const hashes = new Map<Platform, string>();
  for (const p of chosen) hashes.set(p, await contentHashFor(postId, p, settings));

  // Run times.
  const now = new Date();
  const earliest = new Date(now.getTime() + MIN_LEAD_MS);
  const runAts = new Map<Platform, Date>();
  if (opts.at) {
    for (const p of chosen) runAts.set(p, opts.at);
  } else {
    // A time the owner picked (a suggested one) wins over the fixed slots, but never before now. A pick that has already
    // gone by (a page left open, or art that took a while) falls back to that platform's own slot: pulling every
    // passed pick forward to "now" would send all the platforms out together.
    const picked = (p: Platform): Date | null => {
      const t = opts.times?.[p];
      if (!t || t.getTime() < now.getTime() - PICK_GRACE_MS) return null;
      return new Date(Math.max(t.getTime(), earliest.getTime()));
    };
    // With no time picked, a platform that already has a post that day waits for its next free day.
    const busy = await busyDays(postId, now);
    let blogAt: Date | null = null;
    if (chosen.includes("blog")) blogAt = picked("blog") ?? nextSlot(settings.schedule.slots.blog, earliest, appTz(), busy.blog);
    else if (blogPending?.runAt && !blogPublished) blogAt = blogPending.runAt;
    for (const p of chosen) {
      if (p === "blog") {
        runAts.set(p, blogAt!);
        continue;
      }
      const after = blogAt && needsBlog ? new Date(Math.max(earliest.getTime(), blogAt.getTime() + SOCIAL_AFTER_BLOG_MS)) : earliest;
      // A pick before the blog can be live would be pushed to the same moment as the other socials: use the
      // platform's own slot after the blog instead, so they still go out at their own times.
      const own = picked(p);
      const ownOk = own && own.getTime() >= after.getTime() - 60_000 ? new Date(Math.max(own.getTime(), after.getTime())) : null;
      runAts.set(p, ownOk ?? nextSlot(settings.schedule.slots[p], after, appTz(), busy[p]));
    }
  }

  const toEnqueue: { id: number; runAt: Date; key: string }[] = [];
  await db.transaction(async (tx) => {
    await lockPost(tx, postId);
    // The content must still be what was hashed above: images may have landed or an edit saved meanwhile.
    if (imageWorkActive(postId)) throw new ApprovalBlockedError("images_running", IMAGES_RUNNING_MESSAGE);
    for (const p of chosen) {
      const now = await contentHashFor(postId, p, settings).catch(() => null);
      if (now !== hashes.get(p)) {
        logger.warn({ postId, platform: p }, "content changed while approving; approval refused");
        throw new ApprovalBlockedError("changed_during_approval", CHANGED_DURING_APPROVAL_MESSAGE);
      }
    }
    for (const p of chosen) {
      const hash = hashes.get(p)!;
      const runAt = runAts.get(p)!;
      const variant = variants.find((v) => v.platform === p)!;
      const key = idempotencyKey(postId, p, hash);
      await tx.insert(schema.approvals).values({ postId, platform: p, contentHash: hash, approvedVia: opts.via });
      // An older pending publication with other content is replaced by this one.
      await tx
        .update(schema.publications)
        .set({ status: "failed", error: "superseded by a newer approval", dryRun: false })
        .where(
          and(
            eq(schema.publications.postId, postId),
            eq(schema.publications.platform, p),
            eq(schema.publications.status, "pending"),
            ne(schema.publications.contentHash, hash),
          ),
        );
      const [inserted] = await tx
        .insert(schema.publications)
        // dryRun is the mode it is set to run in now; publishVariant settles it when it runs.
        .values({ variantId: variant.id, postId, platform: p, idempotencyKey: key, contentHash: hash, status: "pending", runAt, dryRun: isDryRun(settings, p) })
        .onConflictDoNothing({ target: schema.publications.idempotencyKey })
        .returning();
      if (inserted) {
        toEnqueue.push({ id: inserted.id, runAt, key });
        continue;
      }
      const [row] = await tx.select().from(schema.publications).where(eq(schema.publications.idempotencyKey, key));
      if (!row) continue;
      // Same content approved again: reschedule if it is waiting or definitely did not go out (a failed row is
      // what Retry would requeue too). Never touch published, publishing or unknown rows: those may be live.
      if (row.status === "pending" || row.status === "failed") {
        await tx
          .update(schema.publications)
          .set({ status: "pending", error: null, clearedAt: null, runAt, dryRun: isDryRun(settings, p), response: sql`${schema.publications.response} - 'reason'` })
          .where(eq(schema.publications.id, row.id));
        toEnqueue.push({ id: row.id, runAt, key: `${key}:${runAt.getTime()}` });
      }
    }
    const allNow = [...runAts.values()].every((d) => d.getTime() <= Date.now());
    await tx
      .update(schema.posts)
      .set({ status: allNow ? "approved" : "scheduled", updatedAt: new Date() })
      .where(eq(schema.posts.id, postId));
  });

  for (const j of toEnqueue) {
    await enqueuePublish(j.id, j.runAt, j.key);
    await addPubStep(j.id, "Approved and scheduled", "scheduled");
  }
  const scheduled = chosen.map((p) => ({ platform: p, runAt: runAts.get(p)! }));
  await recordEvent({
    actor: opts.via,
    type: "post.approved",
    entity: "post",
    entityId: postId,
    data: { scheduled: scheduled.map((s) => ({ platform: s.platform, runAt: s.runAt.toISOString(), hash: hashes.get(s.platform) })), skipped },
  });
  // Belt and braces: anything that changed right after the commit is caught now, not at publish time.
  await voidChangedApprovals(postId, { cause: "changed right after approval", label: "it changed just after you approved it" });
  return { scheduled };
}

/** Void every live approval of a post and cancel its publications that have not started (inside a transaction). */
async function revokeInTx(
  tx: Tx,
  postId: number,
): Promise<{ approvals: number; cancelled: { id: number; platform: Platform }[]; wasPublishing: boolean }> {
  const [post] = await tx.select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, postId));
  const approvals = await tx
    .update(schema.approvals)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.approvals.postId, postId), isNull(schema.approvals.revokedAt)))
    .returning({ id: schema.approvals.id });
  const cancelled = await tx
    .update(schema.publications)
    .set({ status: "failed", error: "approval revoked", dryRun: false })
    .where(and(eq(schema.publications.postId, postId), eq(schema.publications.status, "pending")))
    .returning({ id: schema.publications.id, platform: schema.publications.platform });
  if (post && (post.status === "approved" || post.status === "scheduled")) {
    await tx.update(schema.posts).set({ status: "in_review", updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  }
  return { approvals: approvals.length, cancelled, wasPublishing: post?.status === "publishing" };
}

export type PostChange = {
  /** For the activity log, e.g. "linkedin variant edited in web". */
  cause: string;
  /** Plain words for the notice, e.g. "new images". Leave out when it isn't known what changed. */
  label?: string;
  /**
   * true: an edit. Every live approval is void, as any edit after approval always did.
   * false (default): only when a scheduled publication no longer matches what was approved.
   */
  always?: boolean;
  /** Tell the owner when something scheduled was cancelled (default true). Off for their own revoke or skip. */
  notify?: boolean;
  actor?: "web" | "telegram" | "system";
};

/** The notice the owner gets when a change voided a scheduled post. */
export function changedAfterApprovalText(postId: number, label?: string): string {
  return `Post ${postId} changed after you approved it${label ? ` (${label})` : ""}. Approve it again to keep its schedule.`;
}

/**
 * Something changed what a post sends. Voids the approvals it affects right away (hard rule 1 would only refuse
 * at publish time), cancels the publications that were waiting, moves the post back to review and, when anything
 * scheduled was cancelled, tells the owner once. Safe to call any number of times: once nothing is pending it is quiet.
 */
export async function voidChangedApprovals(
  postId: number,
  change: PostChange,
): Promise<{ voided: boolean; approvals: number; cancelled: { id: number; platform: Platform }[]; drifted: Platform[] }> {
  const settings = await getSettings();
  let voided = false;
  let cancelled: { id: number; platform: Platform }[] = [];
  let approvals = 0;
  let wasPublishing = false;
  const drifted: Platform[] = [];
  await getDb().transaction(async (tx) => {
    await lockPost(tx, postId);
    if (!change.always) {
      const pending = await tx
        .select({ platform: schema.publications.platform, contentHash: schema.publications.contentHash })
        .from(schema.publications)
        .where(and(eq(schema.publications.postId, postId), eq(schema.publications.status, "pending")));
      for (const p of pending) {
        const now = await contentHashFor(postId, p.platform, settings).catch(() => null);
        if (now !== p.contentHash) drifted.push(p.platform);
      }
      if (!drifted.length) return;
    }
    const r = await revokeInTx(tx, postId);
    voided = true;
    cancelled = r.cancelled;
    approvals = r.approvals;
    wasPublishing = r.wasPublishing;
  });
  if (!voided) return { voided, approvals, cancelled, drifted };

  // A post caught mid-publish: when nothing of it is out (or may be out), it goes back to review like any other
  // voided post. A post part way out (blog live, socials cancelled) has its status worked out again.
  if (wasPublishing) {
    const rows = await getDb()
      .select({ status: schema.publications.status })
      .from(schema.publications)
      .where(eq(schema.publications.postId, postId));
    const outOrMaybe = rows.some((r) => r.status === "published" || r.status === "deleted" || r.status === "publishing" || r.status === "unknown");
    if (outOrMaybe) {
      const { refreshPostStatus } = await import("./publish.js");
      await refreshPostStatus(postId);
    } else {
      await getDb()
        .update(schema.posts)
        .set({ status: "in_review", updatedAt: new Date() })
        .where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "publishing")));
    }
  }
  await recordEvent({
    actor: change.actor ?? "system",
    type: "post.approval_revoked",
    entity: "post",
    entityId: postId,
    level: cancelled.length ? "warn" : "info",
    data: { reason: change.cause, approvals, cancelled: cancelled.length, platforms: cancelled.map((c) => c.platform), drifted },
  });
  if (cancelled.length) {
    logger.warn({ postId, cause: change.cause, cancelled: cancelled.map((c) => ({ publicationId: c.id, platform: c.platform })), drifted }, "approval void: content changed after approval");
    if (change.notify !== false) {
      await sendNotice(changedAfterApprovalText(postId, change.label), { level: "warn", kind: "attention", postId });
    }
  }
  return { voided, approvals, cancelled, drifted };
}

/** Void every live approval of a post and cancel publications that have not started. */
export async function revokeApprovals(postId: number, reason: string, opts: { label?: string; notify?: boolean; actor?: PostChange["actor"] } = {}): Promise<void> {
  await voidChangedApprovals(postId, { cause: reason, always: true, notify: opts.notify ?? false, ...(opts.label ? { label: opts.label } : {}), ...(opts.actor ? { actor: opts.actor } : {}) });
}

/** How far ahead the scheduled check looks. */
export const DRIFT_LOOKAHEAD_MS = 24 * 3600_000;

/**
 * Safety net, run every hour: every publication due in the next day (or overdue) still has to match what was
 * approved. One that doesn't is voided now, with one notice, instead of failing at its time.
 */
export async function checkScheduledDrift(now = new Date()): Promise<{ checked: number; voided: number[] }> {
  const rows = await getDb()
    .selectDistinct({ postId: schema.publications.postId })
    .from(schema.publications)
    .where(
      and(
        eq(schema.publications.status, "pending"),
        or(isNull(schema.publications.runAt), lte(schema.publications.runAt, new Date(now.getTime() + DRIFT_LOOKAHEAD_MS))),
      ),
    );
  const voided: number[] = [];
  for (const { postId } of rows) {
    // Images landing right now are checked by the run itself when it finishes.
    if (await imagesInProgress(postId, now)) continue;
    try {
      const r = await voidChangedApprovals(postId, { cause: "scheduled check: content no longer matches the approval" });
      if (r.voided) voided.push(postId);
    } catch (err) {
      logger.error({ postId, err: err instanceof Error ? err.message : String(err) }, "scheduled drift check failed for a post");
    }
  }
  return { checked: rows.length, voided };
}

/** Move one pending publication to a new time. */
export async function setSchedule(postId: number, platform: Platform, runAt: Date): Promise<void> {
  const db = getDb();
  const [pub] = await db
    .select()
    .from(schema.publications)
    .where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, platform), eq(schema.publications.status, "pending")))
    .orderBy(desc(schema.publications.id))
    .limit(1);
  if (!pub) throw new Error(`no pending ${platform} publication for post ${postId}`);
  await db.update(schema.publications).set({ runAt }).where(eq(schema.publications.id, pub.id));
  // The old job may still fire; publishVariant skips it because runAt is now later (or the row is already done).
  await enqueuePublish(pub.id, runAt, `${pub.idempotencyKey}:${runAt.getTime()}`);
  await addPubStep(pub.id, "Moved to a new time", "scheduled");
  await recordEvent({ type: "publication.rescheduled", entity: "publication", entityId: pub.id, data: { postId, platform, runAt: runAt.toISOString() } });
}

/** Hash of what a newsletter sends. */
/**
 * What an approval covers: the words, and the lists when the issue picks its own. Issues that use the default
 * lists keep the original v1 hash, so approvals made before lists could be picked stay valid.
 */
export function newsletterHash(n: Pick<NewsletterRow, "subject" | "preheader" | "bodyMd"> & { listIds?: number[] | null }): string {
  if (n.listIds && n.listIds.length) {
    const lists = [...new Set(n.listIds)].sort((a, b) => a - b);
    return sha256(stableStringify({ v: 2, subject: n.subject, preheader: n.preheader, bodyMd: n.bodyMd, lists }));
  }
  return sha256(stableStringify({ v: 1, subject: n.subject, preheader: n.preheader, bodyMd: n.bodyMd }));
}

/** Gate 4: approve the current content of a newsletter draft. publishNewsletter checks the hash. */
export async function approveNewsletter(newsletterId: number, via: "telegram" | "web"): Promise<void> {
  const db = getDb();
  const [n] = await db.select().from(schema.newsletters).where(eq(schema.newsletters.id, newsletterId));
  if (!n) throw new Error(`newsletter ${newsletterId} not found`);
  if (!["draft", "approved", "failed"].includes(n.status)) throw new Error(`newsletter ${newsletterId} is "${n.status}" and cannot be approved`);
  await db
    .update(schema.newsletters)
    .set({ status: "approved", contentHash: newsletterHash(n), approvedAt: new Date(), error: null })
    .where(eq(schema.newsletters.id, newsletterId));
  await recordEvent({ actor: via, type: "newsletter.approved", entity: "newsletter", entityId: newsletterId });
}

/** Publications of a post that are waiting, for the UI. */
export async function pendingPublications(postId: number) {
  return getDb()
    .select()
    .from(schema.publications)
    .where(and(eq(schema.publications.postId, postId), inArray(schema.publications.status, ["pending", "publishing"])));
}
