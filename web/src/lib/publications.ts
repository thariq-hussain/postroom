import type { PostStatus, PublicationFailReason, PublicationStatus } from "../api/types";

type PubLike = {
  status: PublicationStatus;
  error: string | null;
  dryRun: boolean;
  attempts: number;
  reason?: PublicationFailReason | null;
  cancelled?: boolean;
};

/** Error texts from before the server stored a reason. */
const LEGACY: [RegExp, PublicationFailReason][] = [
  [/^content changed after approval/i, "content_changed"],
  [/^no valid approval/i, "no_approval"],
];

export function failReason(p: PubLike): PublicationFailReason | null {
  if (p.status !== "failed" || p.cancelled) return null;
  if (p.reason) return p.reason;
  for (const [re, r] of LEGACY) if (p.error && re.test(p.error)) return r;
  return null;
}

/** Failed because the post changed after approval (or the approval went): offer "Approve again", never Retry. */
export function needsReapproval(p: PubLike): boolean {
  const r = failReason(p);
  return r === "content_changed" || r === "no_approval";
}

/**
 * Show the DRY RUN tag only for a publication that ran, or is set to run, as a dry run. A row that failed before
 * anything was attempted (or was cancelled) never ran, whatever its flag says.
 */
export function showDryRunTag(p: PubLike): boolean {
  if (!p.dryRun) return false;
  if (p.status === "failed") return !p.cancelled && p.attempts > 0 && !needsReapproval(p);
  return true;
}

/** The post page, opened at its approve panel. */
export function approveAgainHref(postId: number): string {
  return `/posts/${postId}?approve=1`;
}

/**
 * The same rule the server uses: a post in review or approved can be approved; one that has publications can be
 * approved again for the platforms that aren't out, unless one is being sent right now.
 */
export function canApproveAgain(p: { status: PostStatus; publications: { status: PublicationStatus }[] }): boolean {
  if (["in_review", "approved", "scheduled"].includes(p.status)) return true;
  if (!["publishing", "partially_published", "failed"].includes(p.status) || p.publications.length === 0) return false;
  return !p.publications.some((x) => x.status === "publishing");
}
