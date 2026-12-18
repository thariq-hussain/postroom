import { describe, expect, it } from "vitest";
import { fmtClock, fmtDayTime, fmtTimeIn, fmtWeekdayTime, plainSpaces } from "./clock.js";
import { formatLocal } from "../api/queries.js";

describe("12-hour clock display", () => {
  it("turns stored HH:MM into 12-hour time", () => {
    expect(fmtClock("00:00")).toBe("12:00 AM");
    expect(fmtClock("12:00")).toBe("12:00 PM");
    expect(fmtClock("23:59")).toBe("11:59 PM");
    expect(fmtClock("09:30")).toBe("9:30 AM");
    expect(fmtClock("13:05")).toBe("1:05 PM");
    expect(fmtClock("")).toBe("");
    expect(fmtClock("later")).toBe("later");
  });

  it("formats instants with AM/PM and plain spaces", () => {
    const at = new Date("2026-12-16T05:30:00Z"); // Wed 09:30 local (TZ pinned to UTC+4)
    expect(fmtTimeIn(at)).toBe("9:30 AM");
    expect(fmtTimeIn(new Date("2026-12-16T20:00:00Z"))).toBe("12:00 AM");
    expect(fmtTimeIn(new Date("2026-12-16T08:00:00Z"))).toBe("12:00 PM");
    expect(fmtTimeIn(new Date("2026-12-16T19:59:00Z"))).toBe("11:59 PM");
    expect(fmtTimeIn(at, "America/New_York")).toBe("12:30 AM");
    expect(fmtWeekdayTime(at)).toBe("Wed 9:30 AM");
    expect(fmtDayTime(new Date("2026-12-17T12:00:00Z"))).toBe("Thu 17 Dec, 4:00 PM");
    expect(formatLocal(new Date("2026-12-16T05:30:00Z"))).toBe("Wed 16 Dec, 9:30 AM");
    expect(formatLocal(null)).toBe("not set");
    expect(plainSpaces("9:30\u202fAM")).toBe("9:30 AM");
    expect(fmtTimeIn(at)).not.toMatch(/[\u202f\u00a0]/);
  });
});
