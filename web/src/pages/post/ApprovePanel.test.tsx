import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ApprovePanel, describeApproval, type ApprovePanelProps } from "./ApprovePanel";
import { CharCounter } from "./bits";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ToastProvider } from "../../components/toast";

const withQuery = (ui: React.ReactElement) => (
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>{ui}</ToastProvider>
  </QueryClientProvider>
);

const allOn = { blog: true, linkedin: true, x: true, threads: true, instagram: true };
const allOff = { blog: false, linkedin: false, x: false, threads: false, instagram: false };

function props(over: Partial<ApprovePanelProps> = {}): ApprovePanelProps {
  return {
    variants: [
      { platform: "blog", enabled: true },
      { platform: "linkedin", enabled: true },
      { platform: "x", enabled: true },
      { platform: "instagram", enabled: false },
    ],
    approvals: [],
    publications: [],
    postStatus: "in_review",
    dryRun: true,
    killSwitch: false,
    live: allOff,
    platformEnabled: allOn,
    slots: { blog: ["09:00"], linkedin: ["09:30"], x: ["10:00", "18:00"] },
    onApprove: vi.fn(),
    ...over,
  };
}

describe("ApprovePanel copy", () => {
  it("says plainly that nothing will be posted in dry run", () => {
    render(<ApprovePanel {...props()} />);
    const summary = screen.getByTestId("approve-summary");
    expect(summary).toHaveTextContent("Test mode: nothing will be posted.");
    expect(summary).toHaveTextContent("Blog, LinkedIn and X");
    expect(screen.getByRole("button", { name: /Approve test run/ })).toBeEnabled();
  });

  it("warns that it publishes for real when the server is live", () => {
    render(<ApprovePanel {...props({ dryRun: false, live: allOn })} />);
    expect(screen.getByTestId("approve-summary")).toHaveTextContent("This will publish for real to Blog, LinkedIn and X");
    expect(screen.getByRole("button", { name: /Approve and publish to 3 platforms/ })).toBeInTheDocument();
  });

  it("names platforms that stay dry when only some are live", () => {
    const d = describeApproval({ platforms: ["blog", "x"], mode: "now", customIso: null, dryRun: false, killSwitch: false, live: { blog: true, x: false }, slots: {} });
    expect(d.headline).toBe("This will publish for real to Blog right away.");
    expect(d.lines).toContain("X is not live yet and will only be a dry run.");
  });

  it("sends the selected platforms and no time for next slot", () => {
    const onApprove = vi.fn();
    render(<ApprovePanel {...props({ onApprove })} />);
    fireEvent.click(screen.getByRole("button", { name: /X/, pressed: true }));
    fireEvent.click(screen.getByRole("button", { name: /Approve test run/ }));
    expect(onApprove).toHaveBeenCalledWith({ platforms: ["blog", "linkedin"], at: undefined });
  });

  it("approves from the keyboard with Enter on the slider", () => {
    const onApprove = vi.fn();
    render(<ApprovePanel {...props({ onApprove })} />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Approve test run/ }), { key: "Enter" });
    expect(onApprove).toHaveBeenCalledWith({ platforms: ["blog", "linkedin", "x"], at: undefined });
  });

  it("does not approve on a plain mouse click of the slider thumb", () => {
    const onApprove = vi.fn();
    render(<ApprovePanel {...props({ onApprove })} />);
    fireEvent.click(screen.getByRole("button", { name: /Approve test run/ }), { detail: 1 });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("shows that approval was revoked after an edit", () => {
    render(
      <ApprovePanel
        {...props({
          approvals: [{ id: 1, postId: 1, platform: null, contentHash: "h", approvedVia: "web", approvedAt: "2026-12-15T05:00:00Z", revokedAt: "2026-12-15T06:00:00Z" }],
        })}
      />,
    );
    expect(screen.getByText("Approval revoked")).toBeInTheDocument();
  });

  const approved = [{ id: 2, postId: 1, platform: null, contentHash: "h", approvedVia: "web" as const, approvedAt: "2026-12-16T02:50:00Z", revokedAt: null }];
  const pub = (id: number, platform: "blog" | "linkedin" | "x", status: "pending" | "published" | "failed") => ({
    id,
    variantId: id,
    postId: 1,
    platform,
    status,
    runAt: "2026-12-16T05:00:00Z",
    externalId: null,
    url: null,
    error: null,
    dryRun: true,
    attempts: 0,
    publishedAt: null,
    createdAt: "2026-12-16T02:50:00Z",
    postTitle: "Test",
  });

  it("hides the slider once every platform is approved", () => {
    render(withQuery(
      <ApprovePanel
        {...props({
          approvals: approved,
          postStatus: "approved",
          publications: [pub(1, "blog", "published"), pub(2, "linkedin", "pending"), pub(3, "x", "pending")],
        })}
      />),
    );
    expect(screen.queryByRole("button", { name: /Approve test run/ })).not.toBeInTheDocument();
    expect(screen.getByTestId("approve-settled")).toHaveTextContent(/Nothing is left to approve/);
  });

  it("offers only the platforms still open after an approval", () => {
    const onApprove = vi.fn();
    render(withQuery(
      <ApprovePanel
        {...props({
          approvals: approved,
          postStatus: "partially_published",
          publications: [pub(1, "blog", "published"), pub(2, "linkedin", "pending"), pub(3, "x", "failed")],
          onApprove,
        })}
      />),
    );
    fireEvent.keyDown(screen.getByRole("button", { name: /Approve test run \(1 more\)/ }), { key: "Enter" });
    expect(onApprove).toHaveBeenCalledWith(expect.objectContaining({ platforms: ["x"] }));
  });

  it("cannot approve while drafting", () => {
    render(<ApprovePanel {...props({ postStatus: "drafting" })} />);
    expect(screen.getByRole("button", { name: /Approve test run/ })).toBeDisabled();
  });

  it("contains no em dashes in any copy", () => {
    const { container } = render(<ApprovePanel {...props({ dryRun: false, live: { ...allOff, blog: true }, killSwitch: true })} />);
    expect(container.textContent).not.toMatch(/\u2014/);
  });
});

describe("CharCounter", () => {
  it("shows the count against the platform limit and marks overflow", () => {
    render(<CharCounter platform="x" text={"a".repeat(285)} />);
    const el = screen.getByTestId("char-counter");
    expect(el).toHaveTextContent("285 / 280 (5 over)");
    expect(el).toHaveAttribute("data-level", "over");
  });
});

describe("ApprovePanel while images are made and after a content change", () => {
  const pub = (over: Record<string, unknown>) =>
    ({
      id: 1,
      postId: 5,
      variantId: 1,
      postTitle: "Post",
      platform: "blog",
      status: "failed",
      runAt: null,
      externalId: null,
      url: null,
      error: null,
      dryRun: true,
      attempts: 1,
      publishedAt: null,
      createdAt: "2026-12-16T16:19:10.956Z",
      ...over,
    }) as ApprovePanelProps["publications"][number];

  it("says images are still being made and keeps Approve off", () => {
    render(<ApprovePanel {...props({ imagesWorking: true })} />);
    expect(screen.getByText(/Images are still being made for this post\. Approve once they.re done\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Approve test run/ })).toBeDisabled();
  });

  it("asks to approve again, with no DRY RUN tag, when a publication failed because the post changed", () => {
    render(
      <ApprovePanel
        {...props({
          postStatus: "in_review",
          publications: [pub({ reason: "content_changed", error: "content changed after approval, so nothing was sent. Approve the post again." })],
        })}
      />,
    );
    expect(screen.getByText(/Blog was not sent because the post changed after you approved it/)).toBeInTheDocument();
    expect(screen.queryByText(/dry run/i, { selector: "span" })).toBeNull();
  });
});

describe("ApprovePanel after the post changed under a live approval (post 5)", () => {
  const PLATS = ["blog", "linkedin", "x", "threads", "instagram"] as const;
  const variants = PLATS.map((platform) => ({ platform, enabled: true }));
  const approvals = PLATS.map((platform, i) => ({
    id: i + 1,
    postId: 5,
    platform,
    contentHash: `old-${platform}`,
    approvedVia: "web" as const,
    approvedAt: "2026-12-16T16:19:00Z",
    revokedAt: null,
  }));
  const pub = (id: number, platform: (typeof PLATS)[number], over: Record<string, unknown>) =>
    ({
      id,
      postId: 5,
      variantId: id,
      postTitle: "Post",
      platform,
      status: "pending",
      runAt: "2026-12-17T09:00:00Z",
      externalId: null,
      url: null,
      error: null,
      dryRun: true,
      attempts: 0,
      publishedAt: null,
      createdAt: "2026-12-16T16:19:10Z",
      ...over,
    }) as ApprovePanelProps["publications"][number];
  const stuck = [
    pub(1, "blog", { status: "failed", attempts: 2, reason: "content_changed", error: "content changed after approval, so nothing was sent. Approve the post again." }),
    pub(2, "linkedin", { stale: true }),
    pub(3, "x", { stale: true }),
    pub(4, "threads", { status: "failed", attempts: 1, reason: "blog_not_out", error: "the blog publication is failed" }),
    pub(5, "instagram", { stale: true }),
  ];

  it("offers the stale queued platforms again, selected, and says the approval no longer matches", () => {
    const onApprove = vi.fn();
    render(
      withQuery(
        <ApprovePanel {...props({ variants, approvals, publications: stuck, postStatus: "publishing", platformEnabled: allOn, onApprove })} />,
      ),
    );
    for (const name of ["Blog", "LinkedIn", "X", "Threads", "Instagram"]) {
      const b = screen.getByRole("button", { name: new RegExp(`^${name}`), pressed: true });
      expect(b).toBeEnabled();
      expect(b).not.toHaveAttribute("title", "approved and queued");
    }
    expect(screen.getByText("This post changed after it was approved. Approve it again.")).toBeInTheDocument();
    expect(screen.queryByText("Approved", { selector: "*" })).toBeNull();
    expect(screen.queryByText(/^Approved .* via/)).toBeNull();
    const slider = screen.getByRole("button", { name: /^Approve test run$/ });
    fireEvent.keyDown(slider, { key: "Enter" });
    expect(onApprove).toHaveBeenCalledWith(expect.objectContaining({ platforms: ["blog", "linkedin", "x", "threads", "instagram"] }));
  });

  it("a pending row that still matches stays queued, and the banner names every approved platform", () => {
    const fresh = stuck.map((p) => (p.status === "pending" ? { ...p, stale: false } : p));
    render(withQuery(<ApprovePanel {...props({ variants, approvals, publications: fresh, postStatus: "scheduled", platformEnabled: allOn })} />));
    expect(screen.getByRole("button", { name: /^LinkedIn/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^LinkedIn/ })).toHaveAttribute("title", "approved and queued");
    expect(screen.getByRole("button", { name: /^Blog/ })).toBeEnabled();
    expect(screen.queryByText("This post changed after it was approved. Approve it again.")).toBeNull();
    expect(screen.getByText(/via the web for Blog, LinkedIn, X, Threads and Instagram\. Editing anything now revokes it\./)).toBeInTheDocument();
    expect(screen.getByText(/Wed 16 Dec, 8:19\sPM/)).toBeInTheDocument();
  });

  it("waits while a platform is being sent: Approve off, Revoke hidden, and says why", () => {
    const sending = stuck.map((p) => (p.platform === "linkedin" ? { ...p, status: "publishing" as const, stale: false } : p));
    render(withQuery(<ApprovePanel {...props({ variants, approvals, publications: sending, postStatus: "publishing", platformEnabled: allOn, onRevoke: vi.fn() })} />));
    expect(screen.getByText(/This post is publishing right now\. Approve or revoke once it finishes\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Approve test run/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Revoke/ })).toBeNull();
  });
});

describe("canApproveAgain", () => {
  it("goes by the publications, not only the status", async () => {
    const { canApproveAgain } = await import("../../lib/publications");
    expect(canApproveAgain({ status: "in_review", publications: [] })).toBe(true);
    expect(canApproveAgain({ status: "publishing", publications: [{ status: "failed" }, { status: "pending" }] })).toBe(true);
    expect(canApproveAgain({ status: "publishing", publications: [{ status: "publishing" }] })).toBe(false);
    expect(canApproveAgain({ status: "partially_published", publications: [{ status: "published" }, { status: "failed" }] })).toBe(true);
    expect(canApproveAgain({ status: "failed", publications: [] })).toBe(false);
    expect(canApproveAgain({ status: "drafting", publications: [] })).toBe(false);
    expect(canApproveAgain({ status: "published", publications: [{ status: "published" }] })).toBe(false);
  });
});
