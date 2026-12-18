import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { api } from "../api/client";
import type { PostPerformance } from "../api/types";
import { PerformanceSheet, afterLabel, fmtExtra } from "./PerformanceSheet";

const pub = "2026-12-10T08:00:00.000Z";
const data: PostPerformance = {
  postId: 7,
  totals: { impressions: 1000, likes: 60, comments: 8, reposts: 5, clicks: 12, engagement: 73, rate: 0.038 },
  lastCapturedAt: "2026-12-11T08:00:00.000Z",
  platforms: [
    {
      publicationId: 1,
      platform: "x",
      status: "published",
      url: "https://x.com/i/status/1",
      publishedAt: pub,
      dryRun: false,
      latest: { capturedAt: "2026-12-11T08:00:00.000Z", impressions: 400, likes: 10, comments: 2, reposts: 3, clicks: null },
      history: [
        { capturedAt: "2026-12-10T10:00:00.000Z", impressions: 100, likes: 2, comments: 0, reposts: 0, clicks: null },
        { capturedAt: "2026-12-11T08:00:00.000Z", impressions: 400, likes: 10, comments: 2, reposts: 3, clicks: null },
      ],
      extras: [{ label: "Bookmarks", value: 4 }],
      note: null,
    },
    {
      publicationId: 2,
      platform: "linkedin",
      status: "published",
      url: null,
      publishedAt: pub,
      dryRun: false,
      latest: { capturedAt: "2026-12-11T08:00:00.000Z", impressions: null, likes: 30, comments: 5, reposts: null, clicks: null },
      history: [],
      extras: [],
      note: "LinkedIn doesn't share views for personal posts, only likes and comments.",
    },
  ],
};

describe("PerformanceSheet", () => {
  it("shows the totals, each platform's numbers, extras, growth and notes", async () => {
    vi.spyOn(api, "performance").mockResolvedValue(data);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PerformanceSheet postId={7} title="Agents on a homelab" open onClose={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("3.8%")).toBeInTheDocument();
    expect(screen.getByText("1.0k")).toBeInTheDocument();
    expect(screen.getByText("Bookmarks")).toBeInTheDocument();
    expect(screen.getByText(/after 2 hrs/)).toBeInTheDocument();
    expect(screen.getByText(/after 24 hrs/)).toBeInTheDocument();
    expect(screen.getByText(/doesn't share views/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open post/ })).toHaveAttribute("href", "https://x.com/i/status/1");
    expect(screen.getByRole("link", { name: "Open in workspace" })).toHaveAttribute("href", "/posts/7");
  });

  it("labels captures by time since going out", () => {
    expect(afterLabel(pub, "2026-12-10T10:00:00.000Z")).toBe("2 hrs");
    expect(afterLabel(pub, "2026-12-17T08:00:00.000Z")).toBe("7 days");
    expect(fmtExtra({ label: "Time per visit", value: 74, format: "seconds" })).toBe("1m 14s");
    expect(fmtExtra({ label: "Average Google position", value: 11.44, format: "position" })).toBe("11.4");
  });
});
