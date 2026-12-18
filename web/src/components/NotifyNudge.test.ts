import { describe, expect, it } from "vitest";
import { quietLine } from "./NotifyNudge";

describe("quietLine", () => {
  it("says what comes through at night", () => {
    expect(quietLine({ enabled: true, start: "22:00", end: "07:00" }, true)).toBe("Between 10:00 PM and 7:00 AM only failures come through, without sound.");
    expect(quietLine({ enabled: true, start: "23:30", end: "06:00" }, false)).toBe("Between 11:30 PM and 6:00 AM nothing comes through.");
  });
  it("is empty when quiet hours are off", () => {
    expect(quietLine({ enabled: false, start: "22:00", end: "07:00" }, true)).toBeNull();
    expect(quietLine(undefined, undefined)).toBeNull();
  });
});
