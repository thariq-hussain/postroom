import { describe, expect, it } from "vitest";
import { autoFixText, checkText, counterState, countChars, platformCount, slugify } from "./text-rules";

const banned = ["game-changer", "delve", "seamless"];

describe("checkText (mirror of server rules)", () => {
  it("passes clean text", () => {
    expect(checkText("Plain, direct sentences. Short paragraphs.", { bannedPhrases: banned })).toEqual([]);
  });

  it("flags an em dash and a spaced en dash", () => {
    const v = checkText("One thing \u2014 another", { bannedPhrases: [] });
    expect(v).toEqual([{ rule: "no_em_dash", detail: "Contains an em dash" }]);
    const v2 = checkText("One thing \u2013 another", { bannedPhrases: [] });
    expect(v2[0]?.detail).toMatch(/en dash/);
    // A range like 2020\u20132024 is fine.
    expect(checkText("2020\u20132024", { bannedPhrases: [] })).toEqual([]);
  });

  it("flags banned phrases case-insensitively", () => {
    const v = checkText("Let us DELVE into a Seamless setup", { bannedPhrases: banned });
    expect(v.map((x) => x.detail)).toEqual(["delve", "seamless"]);
  });

  it("flags text over the limit", () => {
    expect(checkText("abcdef", { bannedPhrases: [], maxChars: 5 })).toEqual([{ rule: "too_long", detail: "6 > 5" }]);
  });

  it("auto-fixes dashes into commas", () => {
    expect(autoFixText("Fast \u2014 and cheap")).toBe("Fast, and cheap");
    expect(autoFixText("Fast \u2013 and cheap")).toBe("Fast, and cheap");
  });

  it("slugifies like the server", () => {
    expect(slugify("I ran 9 agents on one GPU!")).toBe("i-ran-9-agents-on-one-gpu");
  });
});

describe("character counter", () => {
  it("counts code points, not UTF-16 units", () => {
    expect(countChars("🧵🧵")).toBe(2);
    expect("🧵🧵".length).toBe(4);
  });

  it("counts every link as 23 characters on X", () => {
    const long = "https://example.com/articles/a-very-long-slug-that-goes-on-and-on";
    expect(platformCount("x", `Read this ${long}`)).toBe("Read this ".length + 23);
    expect(platformCount("linkedin", `Read this ${long}`)).toBe("Read this ".length + long.length);
  });

  it("reports ok, near and over against platform limits", () => {
    expect(counterState("x", "a".repeat(100))).toMatchObject({ count: 100, max: 280, level: "ok", remaining: 180 });
    expect(counterState("x", "a".repeat(260)).level).toBe("near");
    expect(counterState("x", "a".repeat(281))).toMatchObject({ level: "over", remaining: -1 });
    expect(counterState("threads", "a".repeat(500)).level).toBe("near");
    expect(counterState("threads", "a".repeat(501)).level).toBe("over");
    expect(counterState("linkedin", "a".repeat(3000)).max).toBe(3000);
    expect(counterState("instagram", "a".repeat(2201)).level).toBe("over");
  });
});
