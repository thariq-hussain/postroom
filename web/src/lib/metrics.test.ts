import { describe, expect, it } from "vitest";
import { comparePeriods, fmtChange, fmtRate, postTotals } from "./metrics";
import type { PubSummary } from "../api/types";

const pub = (status: string, m: Partial<Record<"impressions" | "likes" | "comments" | "reposts" | "clicks", number>> | null) =>
  ({ id: 1, postId: 1, platform: "x", status, metrics: m && { impressions: 0, likes: 0, comments: 0, reposts: 0, clicks: 0, ...m } }) as unknown as PubSummary;

describe("metrics", () => {
  it("totals only published posts with numbers", () => {
    expect(postTotals([pub("pending", null)])).toBeNull();
    const t = postTotals([pub("published", { impressions: 1000, likes: 30, comments: 5, reposts: 5, clicks: 9 }), pub("failed", { impressions: 999 })])!;
    expect(t).toMatchObject({ views: 1000, engaged: 40, clicks: 9 });
    expect(fmtRate(t.rate)).toBe("4.0%");
  });

  it("compares the last period with the one before", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    const series = [
      { date: "2026-12-03", impressions: 100, likes: 1, comments: 0, reposts: 0, clicks: 0, publications: 1 },
      { date: "2026-12-12", impressions: 150, likes: 3, comments: 0, reposts: 0, clicks: 0, publications: 2 },
    ];
    const c = comparePeriods(series, 7, now);
    expect(c.current).toMatchObject({ views: 150, posts: 2 });
    expect(c.previous.views).toBe(100);
    expect(fmtChange(c.viewsChange)).toBe("up 50%");
    expect(fmtChange(0.01)).toBe("about the same");
    expect(fmtChange(null)).toBe("");
  });
});
