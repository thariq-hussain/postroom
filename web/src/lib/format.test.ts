import { describe, expect, it } from "vitest";
import { appTz, fmtClock, fmtDateTime, fmtDayHeading, fmtTime, fromLocalInput, localDayKey, plainSpaces, setAppTz, toLocalInput, tzLabel } from "./format";
import { cronToWords } from "./cron";
import { nextSlot } from "./schedule";

// test-setup.ts pins the app's zone to Etc/GMT-4 (UTC+4, no daylight saving) before each test.
describe("app time zone helpers", () => {
  it("reads a datetime-local value in the app's zone (UTC+4 here)", () => {
    expect(appTz()).toBe("Etc/GMT-4");
    expect(fromLocalInput("2026-12-16T09:30")).toBe("2026-12-16T05:30:00.000Z");
    expect(fromLocalInput("nonsense")).toBeNull();
  });

  it("round-trips through the input format", () => {
    expect(toLocalInput("2026-12-16T05:30:00.000Z")).toBe("2026-12-16T09:30");
  });

  it("finds the next posting slot", () => {
    const at = Date.parse("2026-12-15T04:00:00Z"); // 08:00 in the test zone
    expect(nextSlot("09:30", at).toISOString()).toBe("2026-12-15T05:30:00.000Z");
    expect(nextSlot("07:00", at).toISOString()).toBe("2026-12-16T03:00:00.000Z");
  });

  it("labels the zone for the UI", () => {
    expect(tzLabel()).toBe("UTC+4");
    expect(tzLabel("America/New_York")).toBe("New York");
    expect(tzLabel("UTC")).toBe("UTC");
    expect(tzLabel("Etc/GMT+5")).toBe("UTC-5");
  });

  it("ignores an unknown zone", () => {
    expect(setAppTz("Not/A_Zone")).toBe(false);
    expect(setAppTz(undefined)).toBe(false);
    expect(appTz()).toBe("Etc/GMT-4");
  });

  it("follows daylight saving in a zone that has it", () => {
    expect(setAppTz("America/New_York")).toBe(true);
    // EST (UTC-5) in winter, EDT (UTC-4) in summer.
    expect(fromLocalInput("2026-12-16T09:30")).toBe("2026-12-16T14:30:00.000Z");
    expect(fromLocalInput("2026-07-16T09:30")).toBe("2026-07-16T13:30:00.000Z");
    expect(toLocalInput("2026-07-16T13:30:00.000Z")).toBe("2026-07-16T09:30");
    expect(fmtTime("2026-12-16T14:30:00Z")).toBe("9:30 AM");
    expect(localDayKey("2026-12-16T03:00:00Z")).toBe("2026-12-15");
    // Clocks go forward on Sun 8 Mar 2026: the 9:00 slot stays at 9:00 local across the change.
    const sat = Date.parse("2026-03-07T15:00:00Z"); // Sat 10:00 EST
    expect(nextSlot("09:00", sat).toISOString()).toBe("2026-03-08T13:00:00.000Z");
    expect(fmtDayHeading("2026-03-08")).toMatch(/^(Today, |Tomorrow, |Yesterday, )?Sunday 8 March$/);
  });
});

describe("cronToWords", () => {
  it("explains the default schedules", () => {
    expect(cronToWords("0 */2 * * *")).toBe("Every 2 hours, on the hour, every day");
    expect(cronToWords("30 6 * * 1-5")).toBe("At 6:30 AM, on weekdays (Mon to Fri)");
    expect(cronToWords("0 9 * * 5")).toBe("At 9:00 AM, on Friday");
    expect(cronToWords("bad")).toMatch(/Custom/);
  });
});

describe("12-hour clock display", () => {
  it("turns stored HH:MM into 12-hour time", () => {
    expect(fmtClock("00:00")).toBe("12:00 AM");
    expect(fmtClock("12:00")).toBe("12:00 PM");
    expect(fmtClock("23:59")).toBe("11:59 PM");
    expect(fmtClock("09:30")).toBe("9:30 AM");
    expect(fmtClock("7:05")).toBe("7:05 AM");
    expect(fmtClock("13:00")).toBe("1:00 PM");
    expect(fmtClock("")).toBe("");
    expect(fmtClock("nonsense")).toBe("nonsense");
  });

  it("formats instants in the app's zone with AM/PM and plain spaces", () => {
    expect(fmtDateTime("2026-12-17T12:00:00Z")).toBe("Thu 17 Dec, 4:00 PM");
    expect(fmtDateTime("2026-12-16T20:00:00Z")).toBe("Thu 17 Dec, 12:00 AM");
    expect(fmtTime("2026-12-16T05:30:00Z")).toBe("9:30 AM");
    expect(fmtTime("2026-12-16T08:00:00Z")).toBe("12:00 PM");
    expect(fmtTime("2026-12-16T19:59:00Z")).toBe("11:59 PM");
    expect(fmtDateTime(null)).toBe("");
    expect(plainSpaces("9:30\u202fAM")).toBe("9:30 AM");
  });

  it("explains a cron at midnight, noon and several hours", () => {
    expect(cronToWords("0 0 * * *")).toBe("At 12:00 AM, every day");
    expect(cronToWords("0 12 * * *")).toBe("At 12:00 PM, every day");
    expect(cronToWords("15 9,19 * * *")).toBe("At 9:15 AM and 7:15 PM, every day");
    expect(cronToWords("0 8 1 * *")).toBe("At 8:00 AM on day 1 of every month");
    expect(cronToWords("5 * * * *")).toBe("Every hour at 05 past, every day");
  });
});
