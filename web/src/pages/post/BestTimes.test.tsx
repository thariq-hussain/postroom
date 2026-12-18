import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { SuggestedTimes } from "../../api/types";
import { ApprovePanel, describeApproval } from "./ApprovePanel";
import { basisLine, slotLabel } from "./BestTimes";

const NOW = Date.parse("2026-12-15T05:00:00Z"); // Tue 09:00 in the test zone (UTC+4)

const suggested: SuggestedTimes = {
  postType: "analysis",
  audience: [
    { label: "Singapore", weight: 0.5 },
    { label: "London", weight: 0.25 },
    { label: "New York", weight: 0.25 },
  ],
  audienceConfirmed: false,
  ownPosts: { blog: 0, linkedin: 0, x: 0, threads: 0, instagram: 0 },
  platforms: {
    blog: [{ at: "2026-12-16T05:00:00Z", score: 1, source: "research", reason: "Early weekday mornings (rule of thumb)." }],
    linkedin: [
      { at: "2026-12-16T12:00:00Z", score: 1, source: "research", reason: "LinkedIn peaks mid-afternoon (Buffer and Sprout Social, 2026)." },
      { at: "2026-12-17T12:00:00Z", score: 0.95, source: "blend", reason: "Your own posts near this time also did 20% better than your average." },
    ],
  },
};

describe("slotLabel", () => {
  it("says today or the weekday, in the app's time zone", () => {
    expect(slotLabel("2026-12-15T12:00:00Z", NOW)).toBe("Today 4:00 PM");
    expect(slotLabel("2026-12-16T05:00:00Z", NOW)).toBe("Wed 9:00 AM");
    expect(slotLabel("2026-12-17T12:00:00Z", NOW)).toBe("Thu 4:00 PM");
  });
});

describe("basisLine", () => {
  it("says the readers are a guess until the user sets them", () => {
    expect(basisLine(suggested, ["linkedin"])).toMatch(/readers in Singapore, London and New York \(a guess for now\)/);
    expect(basisLine({ ...suggested, ownPosts: { ...suggested.ownPosts, linkedin: 4 } }, ["linkedin"])).toMatch(/your 4 published posts/);
  });
});

describe("Best time in the approve panel", () => {
  const base = {
    variants: [
      { platform: "blog" as const, enabled: true },
      { platform: "linkedin" as const, enabled: true },
    ],
    approvals: [],
    publications: [],
    postStatus: "in_review",
    dryRun: true,
    killSwitch: false,
    live: {},
    platformEnabled: {},
    slots: {},
  };

  it("sends the picked time for each platform, and a tap picks another", () => {
    const onApprove = vi.fn();
    render(
      <MemoryRouter>
        <ApprovePanel {...base} suggested={suggested} onApprove={onApprove} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("best-times")).toHaveTextContent("LinkedIn peaks mid-afternoon");
    const linkedin = screen.getByRole("radiogroup", { name: "LinkedIn time" });
    const second = linkedin.querySelectorAll("button")[1]!;
    fireEvent.click(second);
    expect(screen.getByTestId("best-times")).toHaveTextContent("your data");
    fireEvent.keyDown(screen.getByRole("button", { name: /Approve test run/ }), { key: "Enter" });
    expect(onApprove).toHaveBeenCalledWith({ platforms: ["blog", "linkedin"], at: undefined, times: { blog: "2026-12-16T05:00:00Z", linkedin: "2026-12-17T12:00:00Z" } });
  });

  it("lists each platform's time in the summary", () => {
    const d = describeApproval({
      platforms: ["blog", "linkedin"],
      mode: "best",
      customIso: null,
      dryRun: true,
      killSwitch: false,
      live: {},
      slots: {},
      picked: { blog: "2026-12-16T05:00:00Z", linkedin: "2026-12-16T12:00:00Z" },
    });
    expect(d.headline).toMatch(/at the times below/);
    expect(d.lines.join(" ")).toMatch(/Times \(UTC\+4\): Blog .*; LinkedIn .*/);
  });

  it("says plainly when several platforms would go out at the same moment (post 141)", () => {
    const one = "2026-12-17T21:00:00Z";
    const d = describeApproval({
      platforms: ["blog", "linkedin", "x", "threads", "instagram"],
      mode: "best",
      customIso: null,
      dryRun: false,
      killSwitch: false,
      live: { blog: true, linkedin: true, x: true, threads: true, instagram: true },
      slots: {},
      picked: { blog: "2026-12-17T20:00:00Z", linkedin: one, x: one, threads: one, instagram: one },
    });
    expect(d.headline).not.toMatch(/best time for each/);
    expect(d.lines.join(" ")).toMatch(/LinkedIn, X, Threads and Instagram go out together at/);
  });
});
