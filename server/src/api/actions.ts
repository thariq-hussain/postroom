import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { enqueue, JOBS } from "../jobs/queue.js";
import { recordEvent } from "../lib/events.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { newsletterHash, revokeApprovals } from "../pipeline/approve.js";
import { postLock, postLockMessage } from "../pipeline/post-lock.js";
import { addPubStep } from "../pipeline/pub-progress.js";
import { PLATFORM_NAMES } from "../pipeline/notifier.js";
import { markFailReason, NEWSLETTER_SENDING, refreshPostStatus, retryBlocker, retryPublication as requeuePublication } from "../pipeline/publish.js";

/** Shared actions used by both the HTTP API and the Telegram bot. Each re-reads state from the DB. */

export type Via = "telegram" | "web";

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; code: "not_found" | "conflict" | "needs_confirm"; message: string };

const ok = (message: string): ActionResult => ({ ok: true, message });
const fail = (code: "not_found" | "conflict" | "needs_confirm", message: string): ActionResult => ({ ok: false, code, message });

/**
 * Whether a post can still change (edits, images, skip, platform toggles), read from its publications: refused while
 * anything is out, may be out or is being sent. Approve and revoke use postLock(postId, "approve") instead.
 * Returns the conflict message, or null when the change may go ahead.
 */
export async function editBlocked(postId: number, out?: string): Promise<string | null> {
  const lock = await postLock(postId, "edit");
  return lock ? postLockMessage(lock, out) : null;
}

export async function getPost(postId: number) {
  const [row] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
  return row;
}

export async function skipPost(postId: number, via: Via): Promise<ActionResult> {
  const post = await getPost(postId);
  if (!post) return fail("not_found", "Post not found.");
  if (post.status === "skipped") return ok("Already skipped.");
  const blocked = await editBlocked(postId, "This post is already out, so it can't be skipped.");
  if (blocked) return fail("conflict", blocked);
  await revokeApprovals(postId, "skipped");
  await getDb().update(schema.posts).set({ status: "skipped", updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  if (post.storyId) {
    await getDb().update(schema.stories).set({ status: "skipped" }).where(eq(schema.stories.id, post.storyId));
  }
  await recordEvent({ actor: via, type: "post.skipped", entity: "post", entityId: postId });
  return ok("Skipped.");
}

/** Turn one platform on or off for a post. Any change voids existing approvals. */
export async function setPlatformEnabled(postId: number, platform: Platform, enabled: boolean | "toggle", via: Via) {
  const post = await getPost(postId);
  if (!post) return { result: fail("not_found", "Post not found."), enabled: undefined };
  const blocked = await editBlocked(postId, "This post is already out, so its platforms can't change.");
  if (blocked) return { result: fail("conflict", blocked), enabled: undefined };
  const [variant] = await getDb()
    .select()
    .from(schema.variants)
    .where(and(eq(schema.variants.postId, postId), eq(schema.variants.platform, platform)));
  if (!variant) return { result: fail("not_found", "No draft for that platform."), enabled: undefined };
  const next = enabled === "toggle" ? !variant.enabled : enabled;
  if (next !== variant.enabled) {
    await getDb().update(schema.variants).set({ enabled: next, updatedAt: new Date() }).where(eq(schema.variants.id, variant.id));
    await revokeApprovals(postId, `platform ${platform} ${next ? "enabled" : "disabled"}`, {
      label: `${PLATFORM_NAMES[platform]} turned ${next ? "on" : "off"}`,
      notify: true,
      actor: via,
    });
    await recordEvent({ actor: via, type: "variant.toggled", entity: "post", entityId: postId, data: { platform, enabled: next } });
  }
  return { result: ok(next ? "On." : "Off."), enabled: next };
}

/** Publications cancelled by a revoked or newer approval: they never ran and must not be retried. */
export { isCancelled } from "../pipeline/cancelled.js";
import { isCancelled } from "../pipeline/cancelled.js";

/**
 * Retry a publication. Only `failed` retries directly. `unknown` may already be live on the platform,
 * so it needs `confirm: true`. Publishing never retries automatically. The re-queue itself is
 * publish.ts's retryPublication, which checks the approval hash again when the job runs.
 */
export async function retryPublication(publicationId: number, opts: { confirm?: boolean; via: Via }): Promise<ActionResult> {
  const [pub] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub) return fail("not_found", "Publication not found.");
  if (pub.status === "published") return fail("conflict", "Already published.");
  if (pub.status === "pending" || pub.status === "publishing") return fail("conflict", "Already queued or running.");
  if (isCancelled(pub)) return fail("conflict", "This one was cancelled when the approval changed. Approve the post again.");
  if (pub.status === "unknown" && !opts.confirm) {
    return fail("needs_confirm", "Check the platform before retrying. It may already be live.");
  }
  // A retry that can only fail again (the post changed, the approval is gone, the blog isn't out) queues nothing.
  const blocked = await retryBlocker(pub);
  if (blocked) {
    if (pub.status === "failed") await markFailReason(pub.id, blocked.reason);
    await recordEvent({
      actor: opts.via,
      type: "publication.retry_refused",
      entity: "publication",
      entityId: publicationId,
      level: "warn",
      data: { reason: blocked.reason },
    });
    return fail("conflict", blocked.message);
  }
  await requeuePublication(publicationId, { confirmUnknown: pub.status === "unknown" && Boolean(opts.confirm) });
  await recordEvent({
    actor: opts.via,
    type: "publication.retry_requested",
    entity: "publication",
    entityId: publicationId,
    data: { from: pub.status, confirmed: Boolean(opts.confirm) },
  });
  return ok("Retrying now.");
}

/**
 * Clear a publication from the queue: a failed one the owner doesn't want to retry, or (with confirm) an unknown one they
 * checked. Only Postroom's record changes; nothing on any platform is touched, and nothing is queued. A later
 * Retry or a new approval of the same content brings it back.
 */
export async function clearPublication(publicationId: number, opts: { confirm?: boolean; via: Via }): Promise<ActionResult> {
  const [pub] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub) return fail("not_found", "Publication not found.");
  if (pub.clearedAt) return ok("Already cleared.");
  if (pub.status === "pending" || pub.status === "publishing") {
    return fail("conflict", "This one is still scheduled or being sent. Unschedule the post to stop it.");
  }
  if (pub.status === "published" || pub.status === "deleted") return fail("conflict", "This one went out, so there is nothing to clear.");
  if (pub.status === "unknown" && !opts.confirm) {
    return fail("needs_confirm", "This one may already be live. Check the platform first: clearing only removes it from Postroom.");
  }
  const [done] = await getDb()
    .update(schema.publications)
    .set({ clearedAt: new Date() })
    .where(and(eq(schema.publications.id, publicationId), sql`${schema.publications.status} in ('failed', 'unknown')`, sql`${schema.publications.clearedAt} is null`))
    .returning({ id: schema.publications.id });
  if (!done) return fail("conflict", "This one changed just now. Refresh and try again.");
  await addPubStep(publicationId, "Cleared from the queue", "info");
  await refreshPostStatus(pub.postId);
  await recordEvent({ actor: opts.via, type: "publication.cleared", entity: "publication", entityId: publicationId, data: { postId: pub.postId, platform: pub.platform, from: pub.status } });
  return ok(`${PLATFORM_NAMES[pub.platform]} cleared from the queue.`);
}

/** Clear several failed publications at once (the banner's Clear failed). Unknown ones are left for the owner to check one by one. */
export async function clearFailedPublications(ids: number[], via: Via): Promise<{ cleared: number; skipped: number }> {
  let cleared = 0;
  for (const id of [...new Set(ids)]) {
    const [pub] = await getDb().select({ status: schema.publications.status, clearedAt: schema.publications.clearedAt }).from(schema.publications).where(eq(schema.publications.id, id));
    if (!pub || pub.status !== "failed" || pub.clearedAt) continue;
    const r = await clearPublication(id, { via });
    if (r.ok) cleared++;
  }
  return { cleared, skipped: ids.length - cleared };
}

/** For an `unknown` (or failed) publication that the owner checked and found live. */
export async function markPublished(publicationId: number, via: Via, url?: string): Promise<ActionResult> {
  const [pub] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub) return fail("not_found", "Publication not found.");
  if (pub.status === "published") return ok("Already marked as published.");
  if (pub.status !== "unknown" && pub.status !== "failed") return fail("conflict", "This one is still queued or running.");
  await getDb()
    .update(schema.publications)
    .set({ status: "published", publishedAt: new Date(), error: null, ...(url ? { url } : {}) })
    .where(eq(schema.publications.id, publicationId));
  await refreshPostStatus(pub.postId);
  await recordEvent({ actor: via, type: "publication.marked_published", entity: "publication", entityId: publicationId });
  return ok("Marked as published.");
}

export async function approveNewsletter(id: number, via: Via): Promise<ActionResult> {
  const [n] = await getDb().select().from(schema.newsletters).where(eq(schema.newsletters.id, id));
  if (!n) return fail("not_found", "Newsletter not found.");
  if (n.status === "sent") return ok("Already sent.");
  if (n.status === "approved") return ok("Already approved.");
  if (n.status === "drafting") return fail("conflict", "Still drafting. Try again in a minute.");
  if (n.status === "skipped") return fail("conflict", "This issue was skipped.");
  if (!n.subject.trim() || !n.bodyMd.trim()) return fail("conflict", "Subject or body is empty.");
  // Approve exactly what was read: an edit saved in between makes this match nothing, instead of approving a hash
  // of the old words that the send would then refuse hours later.
  const approved = await getDb()
    .update(schema.newsletters)
    .set({ status: "approved", approvedAt: new Date(), contentHash: newsletterHash(n), error: null })
    .where(
      and(
        eq(schema.newsletters.id, id),
        eq(schema.newsletters.status, n.status),
        eq(schema.newsletters.subject, n.subject),
        eq(schema.newsletters.preheader, n.preheader),
        eq(schema.newsletters.bodyMd, n.bodyMd),
        sql`array_to_string(${schema.newsletters.listIds}, ',') is not distinct from ${n.listIds ? n.listIds.join(",") : null}`,
      ),
    )
    .returning({ id: schema.newsletters.id });
  if (!approved.length) return fail("conflict", "This issue changed while it was being approved. Look it over and approve it again.");
  const later = n.sendAt && n.sendAt.getTime() > Date.now() + 60_000 ? n.sendAt : null;
  await enqueue(JOBS.newsletterSend, { newsletterId: id }, { retryLimit: 0, ...(later ? { startAfter: later } : {}) });
  await recordEvent({ actor: via, type: "newsletter.approved", entity: "newsletter", entityId: id, data: later ? { sendAt: later.toISOString() } : undefined });
  return ok(later ? "Approved. It sends at the time you picked." : "Approved. Sending now.");
}

/** Takes back an approval before the send starts, so a scheduled issue does not go out. */
export async function cancelNewsletter(id: number, via: Via): Promise<ActionResult> {
  const [n] = await getDb().select().from(schema.newsletters).where(eq(schema.newsletters.id, id));
  if (!n) return fail("not_found", "Newsletter not found.");
  if (n.status !== "approved") return fail("conflict", n.status === "sent" ? "This issue was already sent." : "This issue is not approved.");
  const rows = await getDb()
    .update(schema.newsletters)
    .set({ status: "draft", approvedAt: null, contentHash: null })
    .where(and(eq(schema.newsletters.id, id), eq(schema.newsletters.status, "approved"), sql`${schema.newsletters.error} is distinct from ${NEWSLETTER_SENDING}`))
    .returning({ id: schema.newsletters.id });
  if (!rows.length) return fail("conflict", "The send already started, so it can't be cancelled here. Check Listmonk.");
  await recordEvent({ actor: via, type: "newsletter.cancelled", entity: "newsletter", entityId: id });
  return ok("Cancelled. The issue is a draft again.");
}

export async function setKillSwitch(on: boolean, via: Via): Promise<void> {
  const s = await getSettings();
  await updateSetting("platforms", { ...s.platforms, killSwitch: on });
  await recordEvent({ actor: via, type: on ? "kill_switch.on" : "kill_switch.off", level: on ? "warn" : "info" });
}
