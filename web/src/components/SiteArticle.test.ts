import { describe, expect, it } from "vitest";
import { articleOpening, readingTime, siteDate } from "./SiteArticle";

describe("site article helpers", () => {
  it("keeps the opening and the first section for cards", () => {
    const md = "Intro line.\n\n## One\n\nFirst.\n\n## Two\n\nSecond.";
    expect(articleOpening(md)).toBe("Intro line.\n\n## One\n\nFirst.");
  });
  it("words the reading time like the site", () => {
    expect(readingTime("word ".repeat(10))).toBe("1 minute read");
    expect(readingTime("word ".repeat(700))).toBe("3 minute read");
  });
  it("writes dates in full", () => {
    expect(siteDate(new Date("2026-12-15T12:00:00Z"))).toBe("December 15, 2026");
  });
});
