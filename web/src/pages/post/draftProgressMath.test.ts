import { describe, expect, it } from "vitest";
import type { DraftStep } from "../../api/types";
import { clock, estimateLeft, fraction, leftWords, phaseOf, runEnd, runStart, shortDuration } from "./draftProgressMath";

const T0 = Date.parse("2026-12-15T17:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const step = (key: string, state: DraftStep["state"], start?: number, end?: number): DraftStep => ({
  key,
  label: key,
  state,
  detail: null,
  startedAt: start === undefined ? null : at(start),
  endedAt: end === undefined ? null : at(end),
});
const typical = { search: 10_000, facts: 10_000, draft: 60_000, variant_x: 20_000, variant_linkedin: 30_000, images: 40_000, cards: 5_000 };

describe("draft progress maths", () => {
  it("groups steps into phases", () => {
    expect(phaseOf("search")).toBe("research");
    expect(phaseOf("revise")).toBe("writing");
    expect(phaseOf("variant_x")).toBe("platforms");
    expect(phaseOf("cards")).toBe("images");
  });

  it("adds sequential steps and takes the slowest of the side by side ones", () => {
    const steps = [step("search", "done", 0, 10), step("draft", "pending"), step("variant_x", "pending"), step("variant_linkedin", "pending"), step("images", "pending"), step("cards", "pending")];
    // draft 60 + max(20, 30, 40) + cards 5
    expect(estimateLeft(steps, typical, T0 + 10_000)).toBe(105_000);
  });

  it("counts down a running step and never says it is about to finish when it runs long", () => {
    const running = [step("draft", "active", 0)];
    expect(estimateLeft(running, typical, T0 + 20_000)).toBe(40_000);
    expect(estimateLeft(running, typical, T0 + 300_000)).toBe(8_000);
  });

  it("finds the start and the end of a run", () => {
    const steps = [step("search", "done", 3, 9), step("facts", "done", 9, 20)];
    expect(runStart(steps)).toBe(T0 + 3000);
    expect(runEnd(steps)).toBe(T0 + 20_000);
    expect(runEnd([...steps, step("draft", "active", 20)])).toBeNull();
  });

  it("formats times", () => {
    expect(clock(7_400)).toBe("0:07");
    expect(clock(161_000)).toBe("2:41");
    expect(shortDuration(41_000)).toBe("41 s");
    expect(shortDuration(125_000)).toBe("2 min 5 s");
    expect(leftWords(30_000)).toBe("Under a minute left");
    expect(leftWords(130_000)).toBe("About 2 min left");
    expect(fraction(50, 50, false)).toBe(0.5);
    expect(fraction(100, 0, false)).toBe(0.97);
    expect(fraction(0, 0, true)).toBe(1);
  });
});
