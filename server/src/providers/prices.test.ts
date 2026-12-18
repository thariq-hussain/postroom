import { describe, expect, it } from "vitest";
import { hasLink, imageCost, tokenCost, tokenPrice } from "./prices.js";
import { resetXUsageMemory, xCallCost } from "../lib/x-usage.js";

describe("prices", () => {
  it("prices Gemini 3.8 Flash before and after its January price rise", () => {
    expect(tokenPrice("gemini-3.8-flash", new Date("2026-12-17T10:00:00Z"))).toEqual({ in: 0.75, out: 3.75 });
    expect(tokenPrice("gemini-3.8-flash", new Date("2027-01-01T00:00:00Z"))).toEqual({ in: 1.5, out: 7.5 });
    expect(tokenCost("gemini-3.8-flash", 1_000_000, 100_000, new Date("2026-12-17T10:00:00Z"))).toBeCloseTo(1.125, 6);
  });

  it("keeps unknown models on the cautious default", () => {
    expect(tokenPrice("some-new-model")).toEqual({ in: 3, out: 15 });
  });

  it("prices images by the model that made them", () => {
    expect(imageCost("gemini-nano-banana-3")).toBeCloseTo(0.0504, 6);
    expect(imageCost("gemini-3.1-flash-image")).toBeCloseTo(0.101, 6);
    expect(imageCost("gpt-image-2.5-flare", { textIn: 200, imageIn: 0, out: 6000 })).toBeCloseTo((200 * 5 + 6000 * 30) / 1e6, 6);
    expect(imageCost("gpt-image-2.5-flare")).toBeCloseTo(0.19, 6);
  });

  it("spots links in a post", () => {
    expect(hasLink("Read it at https://example.com/blog/x")).toBe(true);
    expect(hasLink("More on example.com")).toBe(true);
    expect(hasLink("Agents are getting better at Node.js tests.")).toBe(false);
  });
});

describe("X call costs", () => {
  it("charges posts at X's rates, with links at the higher rate", () => {
    expect(xCallCost({ kind: "post", text: "Plain thought" })).toMatchObject({ purpose: "x_posts", costUsd: 0.015 });
    expect(xCallCost({ kind: "post", text: "Full write-up: https://example.com/blog/a" })).toMatchObject({ purpose: "x_posts", costUsd: 0.2 });
    expect(xCallCost({ kind: "delete" })).toMatchObject({ costUsd: 0.01 });
  });

  it("charges a read of the same post or user once per UTC day", () => {
    resetXUsageMemory();
    const day1 = new Date("2026-12-17T01:00:00Z");
    expect(xCallCost({ kind: "post-read", id: "1" }, day1)).toMatchObject({ purpose: "x_reads", costUsd: 0.005 });
    expect(xCallCost({ kind: "post-read", id: "1" }, new Date("2026-12-17T19:00:00Z"))).toBeNull();
    expect(xCallCost({ kind: "post-read", id: "2" }, day1)).not.toBeNull();
    expect(xCallCost({ kind: "user-read", id: "1" }, day1)).toMatchObject({ costUsd: 0.01 });
    expect(xCallCost({ kind: "post-read", id: "1" }, new Date("2026-12-18T00:00:01Z"))).not.toBeNull();
  });
});
