import { describe, expect, it } from "vitest";
import { splitMarked } from "./Marked";

describe("splitMarked", () => {
  const t = "Acme shipped Kit 2. It cuts latency by 40 percent. Pricing is unchanged.";
  it("marks each phrase in reading order and keeps the text whole", () => {
    const out = splitMarked(t, ["Pricing is unchanged", "cuts latency by 40 percent"]);
    expect(out.map((p) => p.text).join("")).toBe(t);
    expect(out.filter((p) => p.marked).map((p) => p.text)).toEqual(["cuts latency by 40 percent", "Pricing is unchanged"]);
  });
  it("ignores phrases that are missing or overlap", () => {
    const out = splitMarked(t, ["Acme shipped Kit 2", "Kit 2. It", "not there"]);
    expect(out.filter((p) => p.marked).map((p) => p.text)).toEqual(["Acme shipped Kit 2"]);
  });
  it("returns the plain text with no phrases", () => {
    expect(splitMarked(t)).toEqual([{ text: t, marked: false }]);
  });
});
