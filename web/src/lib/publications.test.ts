import { describe, expect, it } from "vitest";
import { approveAgainHref, failReason, needsReapproval, showDryRunTag } from "./publications";

const base = { status: "failed" as const, error: null as string | null, dryRun: true, attempts: 1 };

describe("publication helpers", () => {
  it("reads the reason the server stored, or the wording of older rows", () => {
    expect(failReason({ ...base, reason: "content_changed" })).toBe("content_changed");
    expect(failReason({ ...base, error: "content changed after approval; the approval is void. Approve the new version." })).toBe("content_changed");
    expect(failReason({ ...base, error: "no valid approval for this content (revoked or missing)" })).toBe("no_approval");
    expect(failReason({ ...base, error: "GitHub said 500" })).toBeNull();
    expect(failReason({ ...base, status: "published", reason: "content_changed" })).toBeNull();
    expect(failReason({ ...base, cancelled: true, reason: "content_changed" })).toBeNull();
  });

  it("offers Approve again, not Retry, only when the post changed or the approval went", () => {
    expect(needsReapproval({ ...base, reason: "content_changed" })).toBe(true);
    expect(needsReapproval({ ...base, reason: "no_approval" })).toBe(true);
    expect(needsReapproval({ ...base, reason: "blog_not_out" })).toBe(false);
    expect(needsReapproval({ ...base, error: "X said 503" })).toBe(false);
    expect(approveAgainHref(5)).toBe("/posts/5?approve=1");
  });

  it("shows DRY RUN only for a publication that ran or is set to run as one", () => {
    expect(showDryRunTag({ ...base, status: "published" })).toBe(true);
    expect(showDryRunTag({ ...base, status: "pending", attempts: 0 })).toBe(true);
    expect(showDryRunTag({ ...base, status: "published", dryRun: false })).toBe(false);
    // The incident row: failed before the mode was decided.
    expect(showDryRunTag({ ...base, reason: "content_changed" })).toBe(false);
    expect(showDryRunTag({ ...base, attempts: 0 })).toBe(false);
    expect(showDryRunTag({ ...base, cancelled: true })).toBe(false);
    expect(showDryRunTag({ ...base, error: "validation failed" })).toBe(true);
  });
});
