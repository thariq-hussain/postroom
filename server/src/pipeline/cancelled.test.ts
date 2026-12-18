import { describe, expect, it } from "vitest";
import { currentPublications, isCancelled } from "./cancelled.js";

const row = (id: number, platform: string, status: string, error: string | null = null) => ({ id, platform, status, error });

describe("cancelled publications", () => {
  it("knows a revoked or replaced row from a real failure", () => {
    expect(isCancelled(row(1, "blog", "failed", "approval revoked"))).toBe(true);
    expect(isCancelled(row(1, "blog", "failed", "superseded by a newer approval"))).toBe(true);
    expect(isCancelled(row(1, "blog", "failed", "GitHub answered 500"))).toBe(false);
  });

  it("drops a cancelled row once the platform has a newer one, and keeps real failures", () => {
    const pubs = [row(1, "blog", "failed", "approval revoked"), row(2, "x", "failed", "X said 403"), row(16, "blog", "published"), row(3, "linkedin", "failed", "approval revoked")];
    expect(currentPublications(pubs).map((p) => p.id)).toEqual([2, 16, 3]);
  });
});
