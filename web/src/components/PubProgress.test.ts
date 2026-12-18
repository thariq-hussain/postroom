import { describe, expect, it } from "vitest";
import { nowLine } from "./PubProgress";
import type { PubSummary } from "../api/types";

const base = { id: 1, variantId: 1, postId: 1, platform: "linkedin", status: "pending", runAt: null, externalId: null, url: null, error: null, dryRun: false, attempts: 0, publishedAt: null, createdAt: "2026-12-17T09:00:00Z", postTitle: "t" } as unknown as PubSummary;
const at = (iso: string) => new Date(iso).getTime();

describe("nowLine", () => {
  it("says nothing for a row that is not due yet", () => {
    expect(nowLine({ ...base, runAt: "2026-12-17T12:00:00Z" }, at("2026-12-17T09:00:00Z"))).toBeNull();
  });
  it("shows how long a wait has run", () => {
    const p = { ...base, progress: [{ at: "2026-12-17T09:10:30Z", since: "2026-12-17T09:09:45Z", label: "Waiting for the blog to go out first", kind: "wait" }] } as PubSummary;
    expect(nowLine(p, at("2026-12-17T09:11:00Z"))).toEqual({ text: "Waiting for the blog to go out first (1 min so far)", tone: "wait" });
  });
  it("shows the step a publishing row is on", () => {
    const p = { ...base, status: "publishing", progress: [{ at: "2026-12-17T09:12:00Z", label: "Waiting for Instagram to process the post", kind: "step" }] } as PubSummary;
    expect(nowLine(p, at("2026-12-17T09:12:40Z"))?.text).toBe("Waiting for Instagram to process the post (40s)");
  });
  it("flags a due row nothing picked up", () => {
    expect(nowLine({ ...base, runAt: "2026-12-17T09:00:00Z" }, at("2026-12-17T09:05:00Z"))).toEqual({ text: "Due 5 min ago, waiting for Postroom to start it", tone: "late" });
  });
});
