import { describe, expect, it } from "vitest";
import { fmtCount, heroMetric } from "./Today";

describe("fmtCount", () => {
  it("keeps small numbers whole and shortens large ones", () => {
    expect(fmtCount(0)).toBe("0");
    expect(fmtCount(948)).toBe("948");
    expect(fmtCount(9_999)).toBe("9,999");
    expect(fmtCount(12_400)).toBe("12.4k");
    expect(fmtCount(20_000)).toBe("20k");
    expect(fmtCount(250_000)).toBe("250k");
    expect(fmtCount(1_200_000)).toBe("1.2M");
  });
});

describe("heroMetric", () => {
  const base = { toApprove: 0, stopped: 0, views30d: 0, outThisWeek: 0 };
  it("shows drafts to approve while there are any", () => {
    expect(heroMetric({ ...base, toApprove: 3, stopped: 1, views30d: 900 })).toMatchObject({ key: "toApprove", value: 3, label: ["Drafts", "to approve"] });
    expect(heroMetric({ ...base, toApprove: 1 }).label).toEqual(["Draft", "to approve"]);
  });
  it("falls back to stopped, then views, then posts out this week", () => {
    expect(heroMetric({ ...base, stopped: 2, views30d: 900 })).toMatchObject({ key: "stopped", value: 2 });
    expect(heroMetric({ ...base, views30d: 900, outThisWeek: 2 })).toMatchObject({ key: "views30d", value: 900, label: ["Views", "30 days"] });
    expect(heroMetric({ ...base, outThisWeek: 1 })).toMatchObject({ key: "outThisWeek", value: 1, label: ["Post", "out this week"] });
  });
  it("shows 0 drafts when there is nothing else to show", () => {
    expect(heroMetric(base)).toMatchObject({ key: "toApprove", value: 0 });
  });
});
