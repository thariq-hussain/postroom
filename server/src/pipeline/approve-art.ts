import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { recordEvent } from "../lib/events.js";
import { finishImagesRun, startImagesRun } from "../lib/image-runs.js";
import { logger } from "../lib/logger.js";
import { getSettings } from "../lib/settings.js";
import { approvePost } from "./approve.js";

type ApproveOpts = { via: "telegram" | "web"; platforms?: Platform[]; at?: Date; times?: Partial<Record<Platform, Date>> };
export type ApproveResult = { scheduled: { platform: Platform; runAt: Date }[]; artFirst: boolean };

/**
 * Background art costs money, so with settings.writing.art "approve" it is made only when the owner approves a post that
 * has none yet (and has never been sent). Making it takes a minute or two, longer than a request should wait, so:
 * check the approval would go through, start the art, and approve once the art is in. The approval then covers
 * the cards with the new art. If the art can't be made, the cards keep the plain design and the approval still goes
 * ahead. A restart in the middle loses the approval: the post stays in review, and the notice says to approve again.
 */
export async function approveWithArt(postId: number, opts: ApproveOpts): Promise<ApproveResult> {
  if (!(await artNeededFirst(postId))) return { ...(await approvePost(postId, opts)), artFirst: false };

  // Fails now, before any money is spent, for anything approvePost would refuse.
  await approvePost(postId, { ...opts, checkOnly: true });
  startImagesRun(postId);
  void (async () => {
    let made = 0;
    try {
      const images = await import("../images/index.js");
      const bg = await images.makeArtForApproval(postId);
      made = Object.values(bg.outcome).filter((o) => o === "new").length;
      finishImagesRun(postId, { made, ...(made === 0 ? { error: bg.errors[0] ?? "No new art was made." } : {}) });
    } catch (err) {
      finishImagesRun(postId, { made: 0, error: err instanceof Error ? err.message : String(err) });
      logger.warn({ postId, err: err instanceof Error ? err.message : String(err) }, "art for approval failed; approving with the plain design");
    }
    try {
      const res = await approvePost(postId, opts);
      await recordEvent({ type: "post.approved_after_art", entity: "post", entityId: postId, data: { made, platforms: res.scheduled.map((s) => s.platform) } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ postId, err: msg }, "approval after art failed");
      await recordEvent({ type: "post.approve_failed", entity: "post", entityId: postId, level: "warn", data: { error: msg.slice(0, 300) } });
      const { pushPostStopped } = await import("../push/notify.js");
      await pushPostStopped(postId, `The art is made, but the approval didn't go through: ${msg}. Open the post and approve it again.`).catch(() => undefined);
    }
  })();
  return { scheduled: [], artFirst: true };
}

/** Art is due before this approval: the setting says so, the post was never sent, and no art was made yet. */
export async function artNeededFirst(postId: number): Promise<boolean> {
  const settings = await getSettings();
  if (settings.writing.art !== "approve") return false;
  const [post] = await getDb().select({ bodyMd: schema.posts.bodyMd }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post?.bodyMd.trim()) return false;
  const [pub] = await getDb().select({ id: schema.publications.id }).from(schema.publications).where(eq(schema.publications.postId, postId)).limit(1);
  if (pub) return false;
  const { hasArt } = await import("../images/index.js");
  return !(await hasArt(postId));
}
