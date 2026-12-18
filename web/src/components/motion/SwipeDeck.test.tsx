import { describe, expect, it } from "vitest";
import { TAP_SLOP, isTap } from "./SwipeDeck";

describe("isTap", () => {
  it("counts a still press as a tap", () => {
    expect(isTap(0, false)).toBe(true);
    expect(isTap(TAP_SLOP, false)).toBe(true);
  });
  it("does not count a press that wandered or became a drag, even if it came back", () => {
    expect(isTap(TAP_SLOP + 1, false)).toBe(false);
    expect(isTap(0, true)).toBe(false);
  });
});
