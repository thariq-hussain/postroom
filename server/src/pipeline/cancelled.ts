/** Publications cancelled by a revoked or newer approval: they never ran and are not failures. */
type PubLike = { id: number; platform: string; status: string; error: string | null };

export function isCancelled(pub: { status: string; error: string | null }): boolean {
  return pub.status === "failed" && (pub.error === "approval revoked" || pub.error === "superseded by a newer approval");
}

/**
 * The publications a report should talk about: a cancelled row is dropped when a newer row for the same
 * platform exists (the post was approved again), so an old cancellation never reads as a failure.
 */
export function currentPublications<T extends PubLike>(pubs: T[]): T[] {
  return pubs.filter((p) => !isCancelled(p) || !pubs.some((q) => q.platform === p.platform && q.id > p.id));
}

/**
 * Why a publication failed, for the app to act on (kept in publications.response.reason):
 * - content_changed: what it would send is no longer what was approved. Retrying can't help; approve again.
 * - no_approval: the approval was taken back. Approve again.
 * - blog_not_out: a social post of an article whose blog did not go out. Retry the blog first.
 */
export type FailReason = "content_changed" | "no_approval" | "blog_not_out";
export const FAIL_REASONS: FailReason[] = ["content_changed", "no_approval", "blog_not_out"];

/** Error texts written before the reason was stored, so older rows read the same way. */
const LEGACY: [RegExp, FailReason][] = [
  [/^content changed after approval/i, "content_changed"],
  [/^no valid approval/i, "no_approval"],
];

export function failReason(pub: { status: string; error: string | null; response?: unknown; reason?: string | null }): FailReason | null {
  if (pub.status !== "failed") return null;
  const stored = pub.reason ?? (pub.response as { reason?: unknown } | null | undefined)?.reason;
  if (typeof stored === "string" && (FAIL_REASONS as string[]).includes(stored)) return stored as FailReason;
  for (const [re, reason] of LEGACY) if (pub.error && re.test(pub.error)) return reason;
  return null;
}

/** A failed publication that only a fresh approval can fix: offer "Approve again", never Retry. */
export function needsReapproval(pub: { status: string; error: string | null; response?: unknown; reason?: string | null }): boolean {
  const r = failReason(pub);
  return r === "content_changed" || r === "no_approval";
}

/**
 * Whether a publication ran (or is set to run) as a dry run, for labels. A row that failed before its mode was
 * decided never ran, so it is no dry run, whatever its flag says (rows approved before the flag was kept right
 * carry true). The mode is decided when the request is recorded.
 */
export function ranAsDryRun(pub: { status: string; dryRun: boolean; request?: unknown }): boolean {
  if (!pub.dryRun) return false;
  if (pub.status === "failed" || pub.status === "unknown") {
    if (pub.request === undefined) return true;
    return (pub.request as { mode?: unknown } | null)?.mode === "dry_run";
  }
  return true;
}
