import { describe, expect, it } from "vitest";
import { canonicalizeUrl, isHttpUrl } from "./canonical.js";

describe("canonicalizeUrl", () => {
  it("strips tracking params, www, trailing slash and fragments", () => {
    expect(canonicalizeUrl("http://WWW.Example.com/Post/?utm_source=x&utm_medium=y&fbclid=abc&ref=hn#top")).toBe("https://example.com/Post");
  });
  it("keeps meaningful params, sorted", () => {
    expect(canonicalizeUrl("https://news.ycombinator.com/item?id=42&utm_campaign=z")).toBe("https://news.ycombinator.com/item?id=42");
    expect(canonicalizeUrl("https://example.com/a?b=2&a=1")).toBe("https://example.com/a?a=1&b=2");
  });
  it("normalizes the root path and default ports", () => {
    expect(canonicalizeUrl("https://example.com/")).toBe("https://example.com");
    expect(canonicalizeUrl("https://example.com:443/x//y/")).toBe("https://example.com/x/y");
    expect(canonicalizeUrl("http://example.com:8080/x")).toBe("https://example.com:8080/x");
  });
  it("collapses reddit hosts", () => {
    expect(canonicalizeUrl("https://old.reddit.com/r/flowkit/comments/abc/x/")).toBe("https://reddit.com/r/flowkit/comments/abc/x");
  });
  it("leaves non-URLs alone", () => {
    expect(canonicalizeUrl("  not a url ")).toBe("not a url");
    expect(isHttpUrl("ftp://x")).toBe(false);
    expect(isHttpUrl("https://x.com/a")).toBe(true);
  });
});
