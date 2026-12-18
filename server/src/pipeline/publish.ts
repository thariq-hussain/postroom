/**
 * Publishing (hard rules 1 to 5).
 * - publishVariant re-checks the approval hash right before sending.
 * - Dry run unless DRY_RUN=false AND settings.platforms.live[platform] === true AND the kill switch is off.
 * - One publication row per (post, platform, content); a row is claimed atomically pending -> publishing.
 * - An ambiguous outcome becomes "unknown" and is never retried automatically.
 * - Social posts of an article wait for the blog to be published and its URL to answer 200.
 */
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { PLATFORMS, type Platform } from "../db/schema.js";
import { recordEvent } from "../lib/events.js";
import { logger, redact } from "../lib/logger.js";
import { getSettings, type Settings } from "../lib/settings.js";
import { enqueue, JOBS } from "../jobs/queue.js";
import { assetsForPlatform } from "../publishers/assets.js";
import { waitForUrl } from "../publishers/http.js";
import { getPublisher } from "../publishers/index.js";
import { listmonk, type NewsletterInput } from "../publishers/listmonk.js";
import { PublishError, type PostRow, type PublicationRow, type PublishInput } from "../publishers/types.js";
import { articleUrl } from "../publishers/util.js";
import { newsletterRenderOptions, renderNewsletterHtml, renderNewsletterText } from "./newsletter.js";
import { blogRequired, contentHashFor, newsletterHash, voidChangedApprovals } from "./approve.js";
import type { FailReason } from "./cancelled.js";
import { listNames, PLATFORM_NAMES, sendNotice } from "./notifier.js";
import { isDryRun } from "../lib/mode.js";
import { addPubStep, withPubProgress } from "./pub-progress.js";

// ---------- notifications and mode (kept in notifier.ts and lib/mode.ts, re-exported here) ----------

export { setNotifier, sendNotice, type Notifier, type NotifyMeta } from "./notifier.js";
export { isDryRun } from "../lib/mode.js";
const notify = sendNotice;
const NAMES = PLATFORM_NAMES;

// ---------- helpers ----------

const db = () => getDb();

async function setPub(id: number, values: Partial<typeof schema.publications.$inferInsert>) {
  await db().update(schema.publications).set(values).where(eq(schema.publications.id, id));
}

type FailOpts = { level?: "warn" | "error"; reason?: FailReason };

/** The mode of the attempt, as recorded with its request: a row that failed before the mode was decided never ran. */
const ranDryRunSql = sql`coalesce((${schema.publications.request}->>'mode') = 'dry_run', false)`;

function failLabel(reason?: FailReason): string {
  if (reason === "content_changed") return "Not sent: the post changed after you approved it";
  if (reason === "no_approval") return "Not sent: the approval was taken back";
  if (reason === "blog_not_out") return "Not sent: the blog article isn't out";
  return "Failed, nothing was sent";
}

async function failPub(pub: PublicationRow, error: string, opts: FailOpts = {}) {
  const level = opts.level ?? "error";
  await setPub(pub.id, {
    status: "failed",
    error,
    dryRun: ranDryRunSql as unknown as boolean,
    ...(opts.reason ? { response: sql`coalesce(${schema.publications.response}, '{}'::jsonb) || ${JSON.stringify({ reason: opts.reason })}::jsonb` as unknown as object } : {}),
  });
  await addPubStep(pub.id, failLabel(opts.reason), "failed", { detail: error });
  const log = { publicationId: pub.id, platform: pub.platform, postId: pub.postId, reason: opts.reason ?? null, error };
  if (level === "warn") logger.warn(log, "publication failed");
  else logger.error(log, "publication failed");
  await recordEvent({
    type: "publication.failed",
    entity: "publication",
    entityId: pub.id,
    level,
    data: { postId: pub.postId, platform: pub.platform, error, ...(opts.reason ? { reason: opts.reason } : {}) },
  });
  await notify(`${NAMES[pub.platform]} not published for post ${pub.postId}: ${error}`, {
    level: "error",
    kind: "failed",
    postId: pub.postId,
    publicationId: pub.id,
    platform: pub.platform,
  });
  await refreshPostStatus(pub.postId);
  if (opts.reason === "content_changed") {
    // The rest of the post most likely changed too: void it now with one notice (and put the post back in review),
    // rather than let each scheduled platform fail at its own time. Platforms that still match stay scheduled.
    await voidChangedApprovals(pub.postId, { cause: `${pub.platform} found changed content at publish time` }).catch((err) =>
      logger.error({ postId: pub.postId, err: err instanceof Error ? err.message : String(err) }, "voiding changed approvals failed"),
    );
  }
  if (pub.platform === "blog") await socialsOnHold(pub, error, "failed", opts.reason);
}

async function unknownPub(pub: PublicationRow, error: string, partial?: { externalId?: string; url?: string }) {
  await setPub(pub.id, {
    status: "unknown",
    error,
    dryRun: ranDryRunSql as unknown as boolean,
    ...(partial?.externalId ? { externalId: partial.externalId } : {}),
    ...(partial?.url ? { url: partial.url } : {}),
  });
  await addPubStep(pub.id, "Result unknown: it may be live, so check before retrying", "unknown", { detail: error });
  logger.error({ publicationId: pub.id, platform: pub.platform, postId: pub.postId, reason: "unknown_result", error }, "publication result unknown");
  await recordEvent({ type: "publication.unknown", entity: "publication", entityId: pub.id, level: "error", data: { postId: pub.postId, platform: pub.platform, error } });
  await notify(
    `${NAMES[pub.platform]} result unknown for post ${pub.postId}: ${error} Postroom will not retry by itself; check ${NAMES[pub.platform]} and tell me whether to retry.`,
    { level: "error", kind: "unknown", postId: pub.postId, publicationId: pub.id, platform: pub.platform, url: partial?.url },
  );
  if (pub.platform === "blog") await socialsOnHold(pub, error, "unknown");
  await refreshPostStatus(pub.postId);
}

/**
 * The blog of an article did not go out while its social posts wait. Each social post would fail at its own
 * time (they never go without the blog), and the per-post report only comes once all of them have, hours later.
 * So say it once, now: one notice per blog publication.
 */
async function socialsOnHold(blog: PublicationRow, error: string, outcome: "failed" | "unknown", reason?: FailReason): Promise<void> {
  try {
    const waiting = await db()
      .select({ platform: schema.publications.platform })
      .from(schema.publications)
      .where(and(eq(schema.publications.postId, blog.postId), ne(schema.publications.platform, "blog"), eq(schema.publications.status, "pending")));
    if (!waiting.length) return;
    const [seen] = await db()
      .select({ id: schema.events.id })
      .from(schema.events)
      .where(and(eq(schema.events.type, "post.socials_on_hold"), eq(schema.events.entityId, blog.postId), sql`(${schema.events.data}->>'blogPublicationId')::int = ${blog.id}`))
      .limit(1);
    if (seen) return;
    const platforms = [...new Set(waiting.map((w) => w.platform))].sort((a, b) => PLATFORMS.indexOf(a) - PLATFORMS.indexOf(b));
    await recordEvent({ type: "post.socials_on_hold", entity: "post", entityId: blog.postId, level: "warn", data: { blogPublicationId: blog.id, platforms } });
    const what = platforms.length === 1 ? "post is" : "posts are";
    const hold = `Its ${listNames(platforms)} ${what} on hold until the blog goes out.`;
    const text =
      outcome === "unknown"
        ? `Blog result unknown for post ${blog.postId}. ${hold} Check the blog, then mark it published or retry it.`
        : reason === "content_changed"
          ? `Blog not published for post ${blog.postId} because the post changed after you approved it. ${hold} Approve the post again.`
          : reason === "no_approval"
            ? `Blog not published for post ${blog.postId} because its approval was taken back. ${hold} Approve the post again.`
            : `Blog not published for post ${blog.postId}: ${error.replace(/\.$/, "")}. ${hold} Retry the blog once it's fixed.`;
    await notify(
      text,
      { level: "warn", kind: "attention", postId: blog.postId, platform: "blog" },
    );
  } catch (err) {
    logger.warn({ postId: blog.postId, err: err instanceof Error ? err.message : String(err) }, "socials on hold notice failed");
  }
}

/**
 * Post status from its publications. Ignored: cancelled rows that never ran, rows the owner cleared from the queue, and a
 * failed or unknown attempt that a newer publication for the same platform replaced (the post was approved again),
 * so a morning's failed try does not leave a post that later went out everywhere reading as partly published.
 */
export async function refreshPostStatus(postId: number): Promise<void> {
  const all = await db().select().from(schema.publications).where(eq(schema.publications.postId, postId));
  const pubs = all.filter(
    (p) =>
      !(p.status === "failed" && p.attempts === 0) &&
      !p.clearedAt &&
      !((p.status === "failed" || p.status === "unknown") && all.some((q) => q.platform === p.platform && q.id > p.id && !q.clearedAt && !(q.status === "failed" && q.attempts === 0))),
  );
  if (!pubs.length) {
    // Every attempt was cleared (or cancelled): a post that read as failed goes back to review, where it can be
    // approved again, rather than staying on the list of failures.
    if (all.some((p) => p.clearedAt)) {
      await db()
        .update(schema.posts)
        .set({ status: "in_review", updatedAt: new Date() })
        .where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "failed")));
    }
    return;
  }
  // A post deleted from a platform after it went out still counts as published for the post's status.
  const n = (s: PublicationRow["status"]) => pubs.filter((p) => p.status === s || (s === "published" && p.status === "deleted")).length;
  const active = n("pending") + n("publishing");
  let status: PostRow["status"] | null = null;
  if (n("published") === pubs.length) status = "published";
  else if (active === 0 && n("published") > 0) status = "partially_published";
  else if (active === 0) status = "failed";
  else if (n("publishing") > 0 || n("published") > 0) status = "publishing";
  else {
    // Nothing is out or being sent, but some still wait (for example after another platform failed): the post is
    // scheduled (approved when every one of them is due), never left at "publishing" with nothing going out.
    const waiting = pubs.filter((p) => p.status === "pending");
    status = waiting.every((p) => !p.runAt || p.runAt.getTime() <= Date.now()) ? "approved" : "scheduled";
  }
  await db()
    .update(schema.posts)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(schema.posts.id, postId), sql`${schema.posts.status} not in ('skipped')`));
}

function staleAfterMs(settings: Settings): number {
  return (settings.blog.waitForLiveMinutes + 30) * 60_000;
}

const STALE_CLAIM = "An earlier attempt started but never finished (process stopped or the answer was lost).";

function claimIsStale(pub: PublicationRow, settings: Settings, now = Date.now()): boolean {
  const claimedAt = (pub.response as { claimedAt?: string } | null)?.claimedAt;
  return Boolean(claimedAt) && now - new Date(claimedAt!).getTime() > staleAfterMs(settings);
}

/**
 * Publications stuck in "publishing" after their attempt died (a restart mid-send) become "unknown", so the owner is told
 * and the blog's social posts stop waiting. Run every hour; nothing is retried.
 */
export async function sweepStaleClaims(now = Date.now()): Promise<number[]> {
  const settings = await getSettings();
  const rows = await db().select().from(schema.publications).where(eq(schema.publications.status, "publishing"));
  const swept: number[] = [];
  for (const pub of rows) {
    if (!claimIsStale(pub, settings, now)) continue;
    // Only the row that is still "publishing" moves; a worker that just finished wins.
    const [still] = await db()
      .select({ id: schema.publications.id })
      .from(schema.publications)
      .where(and(eq(schema.publications.id, pub.id), eq(schema.publications.status, "publishing")));
    if (!still) continue;
    await unknownPub(pub, STALE_CLAIM);
    swept.push(pub.id);
  }
  return swept;
}

type BlogGate =
  | { action: "go"; blog: PublicationRow | null }
  | { action: "defer"; until: Date }
  | { action: "fail"; reason: string };

/** Hard rule 5: decide whether a social publication may go now. */
async function blogGate(pub: PublicationRow, post: PostRow, settings: Settings): Promise<BlogGate> {
  if (post.kind !== "article") return { action: "go", blog: null };
  const blogPubs = await db()
    .select()
    .from(schema.publications)
    .where(and(eq(schema.publications.postId, post.id), eq(schema.publications.platform, "blog")))
    .orderBy(desc(schema.publications.id));
  const published = blogPubs.find((b) => b.status === "published");
  if (published) return { action: "go", blog: published };
  const active = blogPubs.find((b) => b.status === "pending" || b.status === "publishing");
  if (active?.status === "publishing" && claimIsStale(active, settings)) {
    // The blog's attempt died part way (a restart): without this the social post would wait for it forever.
    await unknownPub(active, STALE_CLAIM);
    return { action: "fail", reason: "the blog publication never finished and its result is unknown; social posts wait for the blog" };
  }
  if (active) {
    const due = active.runAt ?? new Date();
    if (active.status === "pending" && Date.now() - due.getTime() > 2 * 3600_000) {
      return { action: "fail", reason: "the blog publication is stuck (pending for over 2 hours); social post not sent" };
    }
    return { action: "defer", until: new Date(Math.max(Date.now(), due.getTime()) + 60_000) };
  }
  const [blogVariant] = await db()
    .select()
    .from(schema.variants)
    .where(and(eq(schema.variants.postId, post.id), eq(schema.variants.platform, "blog")));
  if (!blogRequired(post, settings, Boolean(blogVariant?.enabled))) return { action: "go", blog: null };
  const last = blogPubs[0];
  return {
    action: "fail",
    reason: last
      ? `the blog publication is ${last.status}${last.error ? ` (${last.error})` : ""}; social posts wait for the blog`
      : "the blog article has not been approved; social posts wait for the blog",
  };
}

async function buildInput(pub: PublicationRow, post: PostRow, settings: Settings, dryRun: boolean): Promise<PublishInput | null> {
  const [variant] = await db().select().from(schema.variants).where(eq(schema.variants.id, pub.variantId));
  if (!variant) return null;
  return {
    publicationId: pub.id,
    platform: pub.platform,
    post,
    variant,
    assets: await assetsForPlatform(post.id, pub.platform, variant),
    link: articleUrl(settings, post),
    settings,
    dryRun,
    now: new Date(),
  };
}

// ---------- publishVariant ----------

export async function publishVariant(publicationId: number): Promise<void> {
  let settings = await getSettings();
  const [pub] = await db().select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub) {
    logger.warn({ publicationId }, "publication not found");
    return;
  }

  if (pub.status !== "pending") {
    if (pub.status === "publishing") {
      if (claimIsStale(pub, settings)) {
        await unknownPub(pub, STALE_CLAIM);
      } else {
        logger.info({ publicationId }, "publication already in progress; skipped");
      }
    } else {
      logger.info({ publicationId, status: pub.status }, "publication not pending; skipped");
    }
    return;
  }
  if (pub.runAt && pub.runAt.getTime() > Date.now() + 60_000) {
    logger.info({ publicationId, runAt: pub.runAt }, "job ran before the publication's time (rescheduled); skipped");
    return;
  }

  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, pub.postId));
  if (!post) return;
  if (post.status === "skipped") {
    await failPub(pub, "post was skipped", { level: "warn" });
    return;
  }

  let blogPub: PublicationRow | null = null;
  if (pub.platform !== "blog") {
    const gate = await blogGate(pub, post, settings);
    if (gate.action === "fail") {
      await failPub(pub, gate.reason, { reason: "blog_not_out" });
      return;
    }
    if (gate.action === "defer") {
      await enqueue(JOBS.publishVariant, { publicationId }, { startAfter: gate.until, singletonKey: `${pub.idempotencyKey}:wait:${gate.until.getTime()}`, retryLimit: 0 });
      await addPubStep(publicationId, "Waiting for the blog to go out first", "wait", { detail: "Checks again every minute. Social posts link to the article, so they go after it." });
      logger.info({ publicationId, until: gate.until }, "waiting for the blog to publish first");
      return;
    }
    blogPub = gate.blog;
  }

  // Claim: only one worker can move pending -> publishing.
  const [claimed] = await db()
    .update(schema.publications)
    .set({ status: "publishing", attempts: sql`${schema.publications.attempts} + 1`, response: { claimedAt: new Date().toISOString() } })
    .where(and(eq(schema.publications.id, publicationId), eq(schema.publications.status, "pending")))
    .returning();
  if (!claimed) {
    logger.info({ publicationId }, "publication claimed by another worker; skipped");
    return;
  }
  await refreshPostStatus(post.id);
  const attempt = claimed.attempts;
  await addPubStep(claimed.id, attempt > 1 ? `Started (attempt ${attempt})` : "Started", "step", { attempt });
  const step = (label: string, kind: "step" | "wait" | "done" | "info" = "step", detail?: string) =>
    addPubStep(claimed.id, label, kind, { attempt, ...(detail ? { detail } : {}) });

  let networkStarted = false;
  try {
    const variant = (await db().select().from(schema.variants).where(eq(schema.variants.id, claimed.variantId)))[0];
    if (!variant || !variant.enabled) return void (await failPub(claimed, `the ${claimed.platform} variant is missing or turned off`));
    if (settings.platforms.enabled[claimed.platform] === false) return void (await failPub(claimed, `${NAMES[claimed.platform]} is turned off in settings`));

    // Rule 5: wait until the article is live (live mode only).
    if (blogPub && !isDryRun(settings, claimed.platform)) {
      if (blogPub.dryRun) return void (await failPub(claimed, "the blog was only published as a dry run, so the article link does not exist"));
      const link = articleUrl(settings, post);
      if (link) {
        const deadline = (blogPub.publishedAt ?? new Date()).getTime() + settings.blog.waitForLiveMinutes * 60_000;
        await step("Waiting for the article to open online", "wait", `${link} (up to ${settings.blog.waitForLiveMinutes} minutes after the blog commit)`);
        const live = await waitForUrl(link, deadline);
        if (!live) {
          return void (await failPub(claimed, `the article ${link} did not answer HTTP 200 within ${settings.blog.waitForLiveMinutes} minutes of the blog commit`));
        }
      }
      settings = await getSettings(); // the kill switch may have changed while waiting
      if (link) await step("The article is live");
    }

    // Rule 1: the approval must match exactly what is about to be sent.
    const hash = await contentHashFor(post.id, claimed.platform, settings);
    if (hash !== claimed.contentHash) {
      return void (await failPub(claimed, "content changed after approval, so nothing was sent. Approve the post again.", { reason: "content_changed" }));
    }
    const [approval] = await db()
      .select()
      .from(schema.approvals)
      .where(
        and(
          eq(schema.approvals.postId, post.id),
          eq(schema.approvals.contentHash, hash),
          sql`${schema.approvals.revokedAt} is null`,
          sql`(${schema.approvals.platform} = ${claimed.platform} or ${schema.approvals.platform} is null)`,
        ),
      )
      .limit(1);
    if (!approval) return void (await failPub(claimed, "no valid approval for this content (revoked or missing). Approve the post again.", { reason: "no_approval" }));
    await step("Checked it matches what you approved");

    // Rule 2.
    const dryRun = isDryRun(settings, claimed.platform);
    const freshPost = (await db().select().from(schema.posts).where(eq(schema.posts.id, post.id)))[0] ?? post;
    const input = await buildInput(claimed, freshPost, settings, dryRun);
    if (!input) return void (await failPub(claimed, "variant missing"));
    const publisher = getPublisher(claimed.platform);
    const problems = await publisher.validate(input, { live: !dryRun });
    if (problems.length) return void (await failPub(claimed, problems.join("; ")));
    if (!dryRun) await step(`Checked the ${NAMES[claimed.platform]} account and the post`);

    const plan = await publisher.plan(input);
    await setPub(claimed.id, { request: redact({ mode: dryRun ? "dry_run" : "live", approvalId: approval.id, ...plan }), dryRun });

    if (dryRun) {
      const url = `dry-run://${claimed.platform}/${claimed.id}`;
      await setPub(claimed.id, {
        status: "published",
        externalId: `dry-run-${claimed.id}`,
        url,
        response: { dryRun: true },
        error: null,
        publishedAt: new Date(),
      });
      await step("Dry run finished: nothing was sent", "done");
      await recordEvent({ type: "publication.dry_run", entity: "publication", entityId: claimed.id, data: { postId: post.id, platform: claimed.platform } });
      await notify(`[dry run] ${NAMES[claimed.platform]} for post ${post.id} is ready. Nothing was sent.`, {
        level: "info",
        kind: "dry_run",
        postId: post.id,
        publicationId: claimed.id,
        platform: claimed.platform,
        url,
      });
      await refreshPostStatus(post.id);
      return;
    }

    networkStarted = true;
    await step(`Sending to ${NAMES[claimed.platform]}`);
    const result = await withPubProgress(claimed.id, attempt, () => publisher.publish(input));
    await setPub(claimed.id, {
      status: "published",
      externalId: result.externalId,
      url: result.url,
      response: redact({ raw: result.raw, warnings: result.warnings ?? [] }),
      error: result.warnings?.length ? result.warnings.join("; ") : null,
      publishedAt: new Date(),
      dryRun: false,
    });
    await step("Published", "done", result.url);
    for (const w of result.warnings ?? []) await step("Live, with a warning", "info", w);
    await recordEvent({
      type: "publication.published",
      entity: "publication",
      entityId: claimed.id,
      data: { postId: post.id, platform: claimed.platform, url: result.url, externalId: result.externalId },
    });
    await notify(`${NAMES[claimed.platform]} published: ${result.url}`, {
      level: "info",
      kind: "published",
      postId: post.id,
      publicationId: claimed.id,
      platform: claimed.platform,
      url: result.url,
    });
    for (const w of result.warnings ?? []) {
      await recordEvent({ type: "publication.warning", entity: "publication", entityId: claimed.id, level: "warn", data: { warning: w } });
      await notify(w, { level: "warn", kind: "warning", postId: post.id, publicationId: claimed.id, platform: claimed.platform });
    }
    await refreshPostStatus(post.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ publicationId, platform: claimed.platform, err: message }, "publish error");
    if (err instanceof PublishError) {
      if (err.detail !== undefined) await setPub(claimed.id, { response: redact({ error: err.detail }) });
      if (err.certainty === "definite") await failPub(claimed, message);
      else await unknownPub(claimed, message, err.partial);
    } else if (networkStarted) {
      await unknownPub(claimed, `Unexpected error while publishing: ${message}.`);
    } else {
      await failPub(claimed, `Unexpected error before anything was sent: ${message}`);
    }
  }
}

export const RETRY_CHANGED_MESSAGE = "This post changed after it was approved. Approve it again instead of retrying.";
export const RETRY_NO_APPROVAL_MESSAGE = "The approval for this post was taken back. Approve it again instead of retrying.";
export const RETRY_BLOG_FIRST_MESSAGE = "The blog article isn't out yet, and this post links to it. Retry the blog first, or approve the post again.";

/**
 * Why retrying this publication would only fail again, checked before anything is queued: the content no longer
 * matches its approval, the approval was taken back, or (a social post of an article) the blog isn't out or on its way.
 * Null when a retry can work.
 */
export async function retryBlocker(pub: PublicationRow): Promise<{ reason: FailReason; message: string } | null> {
  const settings = await getSettings();
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, pub.postId));
  if (!post) return null;
  const hash = await contentHashFor(post.id, pub.platform, settings).catch(() => null);
  if (hash !== pub.contentHash) return { reason: "content_changed", message: RETRY_CHANGED_MESSAGE };
  const [approval] = await db()
    .select({ id: schema.approvals.id })
    .from(schema.approvals)
    .where(
      and(
        eq(schema.approvals.postId, post.id),
        eq(schema.approvals.contentHash, hash),
        sql`${schema.approvals.revokedAt} is null`,
        sql`(${schema.approvals.platform} = ${pub.platform} or ${schema.approvals.platform} is null)`,
      ),
    )
    .limit(1);
  if (!approval) return { reason: "no_approval", message: RETRY_NO_APPROVAL_MESSAGE };
  if (pub.platform !== "blog" && post.kind === "article") {
    const blogs = await db()
      .select({ status: schema.publications.status })
      .from(schema.publications)
      .where(and(eq(schema.publications.postId, post.id), eq(schema.publications.platform, "blog")));
    const blogOk = blogs.some((b) => b.status === "published" || b.status === "pending" || b.status === "publishing");
    if (!blogOk) {
      const [blogVariant] = await db()
        .select({ enabled: schema.variants.enabled })
        .from(schema.variants)
        .where(and(eq(schema.variants.postId, post.id), eq(schema.variants.platform, "blog")));
      if (blogRequired(post, settings, Boolean(blogVariant?.enabled))) return { reason: "blog_not_out", message: RETRY_BLOG_FIRST_MESSAGE };
    }
  }
  return null;
}

/** Store why a publication can't simply be retried, so the app offers the right next step. */
export async function markFailReason(publicationId: number, reason: FailReason): Promise<void> {
  await setPub(publicationId, {
    response: sql`coalesce(${schema.publications.response}, '{}'::jsonb) || ${JSON.stringify({ reason })}::jsonb` as unknown as object,
  });
}

/**
 * Put a failed (or, with confirmUnknown, an unknown) publication back in the queue. Refuses up front when the
 * retry could only fail again (see retryBlocker); the approval hash is still checked again when it runs.
 */
export async function retryPublication(publicationId: number, opts: { confirmUnknown?: boolean } = {}): Promise<void> {
  const [pub] = await db().select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub) throw new Error(`publication ${publicationId} not found`);
  if (pub.status === "unknown" && !opts.confirmUnknown) throw new Error("the result is unknown; confirm that it did not post before retrying");
  if (pub.status !== "failed" && pub.status !== "unknown") throw new Error(`publication is ${pub.status}; only failed or unknown can be retried`);
  if (pub.error === "approval revoked" || pub.error === "superseded by a newer approval") throw new Error("this publication was cancelled; approve the post again");
  const blocked = await retryBlocker(pub);
  if (blocked) {
    if (pub.status === "failed") await markFailReason(pub.id, blocked.reason);
    throw new Error(blocked.message);
  }
  const runAt = new Date();
  const settings = await getSettings();
  await setPub(pub.id, {
    status: "pending",
    error: null,
    clearedAt: null,
    runAt,
    dryRun: isDryRun(settings, pub.platform),
    response: sql`${schema.publications.response} - 'reason'` as unknown as object,
  });
  await enqueue(JOBS.publishVariant, { publicationId }, { startAfter: runAt, singletonKey: `${pub.idempotencyKey}:retry:${runAt.getTime()}`, retryLimit: 0 });
  await addPubStep(pub.id, "Retry queued", "scheduled");
  await recordEvent({ type: "publication.retry", entity: "publication", entityId: pub.id, data: { previous: pub.status } });
}

// ---------- newsletter ----------

/** Marks a newsletter whose send has started, so nothing sends it twice. */
export const NEWSLETTER_SENDING = "send in progress";
const SENDING = NEWSLETTER_SENDING;

async function newsletterContent(n: { id: number; weekStart: string; subject: string; preheader: string; bodyMd: string }, settings: Settings): Promise<{ html: string; text: string }> {
  const opts = await newsletterRenderOptions(settings, n);
  return { html: renderNewsletterHtml(n, opts), text: renderNewsletterText(n, opts) };
}

/** The lists an issue goes to: its own pick, or the default lists from settings. */
export function newsletterLists(n: { listIds: number[] | null }, settings: Settings): number[] {
  return n.listIds && n.listIds.length ? n.listIds : settings.newsletter.listIds;
}

async function setNewsletter(id: number, values: Partial<typeof schema.newsletters.$inferInsert>) {
  await db().update(schema.newsletters).set(values).where(eq(schema.newsletters.id, id));
}

export async function publishNewsletter(newsletterId: number): Promise<void> {
  const settings = await getSettings();
  const [n] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, newsletterId));
  if (!n) throw new Error(`newsletter ${newsletterId} not found`);
  if (n.status === "sent") {
    logger.info({ newsletterId }, "newsletter already sent; skipped");
    return;
  }
  if (n.status === "draft" || n.status === "skipped") {
    // Approval was taken back (or the issue changed) after this send was queued.
    logger.info({ newsletterId, status: n.status }, "newsletter no longer approved; send skipped");
    return;
  }
  if (n.status !== "approved") throw new Error(`newsletter ${newsletterId} is "${n.status}"; it must be approved before sending`);
  if (n.sendAt && n.sendAt.getTime() > Date.now() + 60_000) {
    // An earlier queued send; the approval for the later time queued its own.
    logger.info({ newsletterId, sendAt: n.sendAt }, "newsletter send is early for its time; skipped");
    return;
  }
  const hash = newsletterHash(n);
  if (!n.contentHash || n.contentHash !== hash) {
    await setNewsletter(n.id, { status: "draft", error: "content changed after approval; approve it again" });
    await recordEvent({ type: "newsletter.approval_void", entity: "newsletter", entityId: n.id, level: "warn" });
    await notify(`Newsletter "${n.subject}" changed after approval, so it was not sent. Approve it again.`, {
      level: "warn",
      kind: "failed",
      newsletterId: n.id,
      platform: "newsletter",
    });
    return;
  }
  if (n.error === SENDING) {
    await notify(`Newsletter "${n.subject}": an earlier send started and never finished. Check Listmonk; Postroom will not send it again by itself.`, {
      level: "error",
      kind: "unknown",
      newsletterId: n.id,
      platform: "newsletter",
    });
    return;
  }

  const input: NewsletterInput = {
    newsletterId: n.id,
    name: settings.newsletter.name,
    subject: n.subject,
    preheader: n.preheader,
    ...(await newsletterContent(n, settings)),
    listIds: newsletterLists(n, settings),
    fromEmail: settings.newsletter.fromEmail,
    campaignId: n.externalId && !n.externalId.startsWith("dry-run") ? n.externalId : null,
  };
  const dryRun = isDryRun(settings, "newsletter");
  const problems = await listmonk.validate(input, { live: !dryRun });
  if (problems.length) {
    await setNewsletter(n.id, { status: "failed", error: problems.join("; ") });
    await notify(`Newsletter not sent: ${problems.join("; ")}`, { level: "error", kind: "failed", newsletterId: n.id, platform: "newsletter" });
    return;
  }
  const plan = await listmonk.plan(input);

  if (dryRun) {
    await setNewsletter(n.id, { status: "sent", sentAt: new Date(), externalId: `dry-run://newsletter/${n.id}`, error: null });
    await recordEvent({ type: "newsletter.dry_run", entity: "newsletter", entityId: n.id, data: { request: redact(plan) } });
    await notify(`[dry run] Newsletter "${n.subject}" is ready. Nothing was sent.`, { level: "info", kind: "dry_run", newsletterId: n.id, platform: "newsletter" });
    return;
  }

  // Claim so a second job cannot send it again.
  const claimed = await db()
    .update(schema.newsletters)
    .set({ error: SENDING })
    .where(
      and(
        eq(schema.newsletters.id, n.id),
        eq(schema.newsletters.status, "approved"),
        eq(schema.newsletters.contentHash, hash),
        sql`${schema.newsletters.error} is distinct from ${SENDING}`,
      ),
    )
    .returning({ id: schema.newsletters.id });
  if (!claimed.length) return;

  await recordEvent({ type: "newsletter.request", entity: "newsletter", entityId: n.id, data: { request: redact(plan) } });
  try {
    let campaignId = input.campaignId;
    if (!campaignId) {
      campaignId = await listmonk.createCampaign(input);
      await setNewsletter(n.id, { externalId: campaignId });
    }
    const status = await listmonk.campaignStatus(campaignId);
    if (status !== "running" && status !== "finished") await listmonk.startCampaign(campaignId);
    await setNewsletter(n.id, { status: "sent", sentAt: new Date(), error: null });
    await recordEvent({ type: "newsletter.sent", entity: "newsletter", entityId: n.id, data: { campaignId } });
    await notify(`Newsletter "${n.subject}" is sending (Listmonk campaign ${campaignId}).`, { level: "info", kind: "newsletter", newsletterId: n.id, platform: "newsletter" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const ambiguous = !(err instanceof PublishError) || err.certainty === "ambiguous";
    const error = ambiguous ? `Send result unknown: ${message} Check Listmonk before sending again.` : message;
    await setNewsletter(n.id, { status: "failed", error });
    await recordEvent({ type: "newsletter.failed", entity: "newsletter", entityId: n.id, level: "error", data: { error } });
    await notify(`Newsletter "${n.subject}" not sent: ${error}`, { level: "error", kind: ambiguous ? "unknown" : "failed", newsletterId: n.id, platform: "newsletter" });
  }
}

