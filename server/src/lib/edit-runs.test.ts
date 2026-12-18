import { describe, expect, it } from "vitest";
import { EDIT_MAX_MS, clearEditRunsForTests, editRun, editRunning, finishEditRun, startEditRun } from "./edit-runs.js";

describe("edit runs", () => {
  it("shows an edit as working until it lands, then how it ended for a while", () => {
    clearEditRunsForTests();
    const t0 = new Date("2026-12-17T10:00:00Z");
    startEditRun(7, { target: "all", instruction: "Shorter", via: "web" }, t0);
    expect(editRunning(7, t0)).toBe(true);
    finishEditRun(7, { error: "model down" }, new Date(t0.getTime() + 30_000));
    expect(editRun(7, new Date(t0.getTime() + 60_000))).toMatchObject({ working: false, error: "model down", target: "all" });
    expect(editRun(7, new Date(t0.getTime() + 10 * 60_000))).toBeNull();
  });

  it("lets go of an edit that hangs", () => {
    clearEditRunsForTests();
    const t0 = new Date("2026-12-17T10:00:00Z");
    startEditRun(8, { target: "x", instruction: "Punchier", via: "telegram" }, t0);
    const later = new Date(t0.getTime() + EDIT_MAX_MS + 1000);
    expect(editRunning(8, later)).toBe(false);
    expect(editRun(8, later)?.error).toMatch(/too long/);
  });
});
