/**
 * Whether a post can change, read from its publications. posts.status is worked out from the publications and can lag
 * behind them (a post left at "publishing" with nothing going out), so locks never go by it.
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";

export const PUBLISHING_NOW_MESSAGE = "This post is publishing right now. Try again in a minute.";
export const ALREADY_OUT_MESSAGE = "This post is already out, so it can't change.";
export const MAYBE_OUT_MESSAGE = "This post may already be out, so it can't change. Check the platform, then mark it published or retry it.";

/**
 * Why a post can't change right now, read from its publications (never from posts.status, which can lag behind):
 * - "out": a platform published it (or published and later deleted it).
 * - "publishing": a publication is being sent right now.
 * - "maybe_out": a result is unknown, so it may be live.
 */
export type PostLock = "out" | "publishing" | "maybe_out";

/**
 * The one lock check for a post. purpose "approve" (approve and revoke): only a publication being sent right now
 * blocks, since approvePost leaves out the platforms that are out. purpose "edit" (any change of what is sent, skip,
 * platform toggles): anything out, maybe out or being sent blocks.
 */
export async function postLock(postId: number, purpose: "approve" | "edit"): Promise<PostLock | null> {
  const rows = await getDb()
    .select({ status: schema.publications.status })
    .from(schema.publications)
    .where(eq(schema.publications.postId, postId));
  const has = (...st: string[]) => rows.some((r) => st.includes(r.status));
  if (purpose === "approve") return has("publishing") ? "publishing" : null;
  if (has("published", "deleted")) return "out";
  if (has("publishing")) return "publishing";
  if (has("unknown")) return "maybe_out";
  return null;
}

/** The plain message for a lock. `out` replaces the "already out" sentence where the action needs other words. */
export function postLockMessage(lock: PostLock, out: string = ALREADY_OUT_MESSAGE): string {
  return lock === "out" ? out : lock === "publishing" ? PUBLISHING_NOW_MESSAGE : MAYBE_OUT_MESSAGE;
}
