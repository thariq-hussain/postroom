import { describe, expect, it } from "vitest";
import { toLittleText } from "./linkedin.js";
import { distinctLinks, fillLink, metaTokenNeedsRefresh, stableStringify, threadsLength, xLength, zonedDate } from "./util.js";
import { listmonkLiteral } from "./listmonk.js";
import { parseTokenExpiry } from "./blog-github.js";
import { xPosts } from "./x.js";
import type { VariantRow } from "./types.js";

const variant = (body: string, thread?: string[]) => ({ body, extras: { thread } }) as unknown as VariantRow;

describe("publisher utils", () => {
  it("stableStringify sorts keys at every level", () => {
    expect(stableStringify({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[2,{"y":2,"z":1}]},"b":1}');
  });

  it("fills link placeholders and drops them without a link", () => {
    expect(fillLink("Read: {url}", "https://a.b/c")).toBe("Read: https://a.b/c");
    expect(fillLink("Read: {{ link }}", "https://a.b/c")).toBe("Read: https://a.b/c");
    expect(fillLink("Read more\n{url}", null)).toBe("Read more");
  });

  it("counts like the platforms", () => {
    expect(xLength(`hi https://example.com/${"a".repeat(100)}`)).toBe(3 + 23);
    expect(threadsLength("ok 🚀")).toBe(3 + 4);
    expect(zonedDate(new Date("2026-12-15T21:00:00Z"))).toBe("2026-12-16");
  });

  it("builds X posts from body and thread without doubling", () => {
    expect(xPosts({ variant: variant("one"), link: null })).toEqual(["one"]);
    expect(xPosts({ variant: variant("one", ["two", "three {url}"]), link: "https://l.ink/a" })).toEqual(["one", "two", "three https://l.ink/a"]);
    expect(xPosts({ variant: variant("one", ["one", "two"]), link: null })).toEqual(["one", "two"]);
  });

  it("escapes LinkedIn little text and keeps hashtags", () => {
    expect(toLittleText("Agents (v2) [beta] @home #AI_Agents *now*")).toBe("Agents \\(v2\\) \\[beta\\] \\@home {hashtag|\\#|AI_Agents} \\*now\\*");
  });

  it("refreshes Meta long-lived tokens only between 24 hours old and expiry", () => {
    const now = Date.parse("2026-12-15T00:00:00Z");
    const DAY = 86_400_000;
    const at = (d: number) => new Date(now + d * DAY);
    expect(metaTokenNeedsRefresh({ issuedAt: at(-0.5), expiresAt: at(5), now })).toBe(false);
    expect(metaTokenNeedsRefresh({ issuedAt: at(-55), expiresAt: at(-1), now })).toBe(false);
    expect(metaTokenNeedsRefresh({ issuedAt: at(-2), expiresAt: at(9), now })).toBe(true);
    expect(metaTokenNeedsRefresh({ issuedAt: at(-50), expiresAt: at(30), now })).toBe(true);
    expect(metaTokenNeedsRefresh({ issuedAt: at(-10), expiresAt: at(50), now })).toBe(false);
  });

  it("counts distinct links", () => {
    expect(distinctLinks("see https://a.example/x, https://a.example/x and http://b.example.")).toEqual(["https://a.example/x", "http://b.example"]);
  });

  it("escapes Go template braces for Listmonk", () => {
    expect(listmonkLiteral("use {{ name }} here")).toBe('use {{ "{{" }} name {{ "}}" }} here');
    expect(listmonkLiteral("plain")).toBe("plain");
  });

  it("parses the GitHub token expiry header", () => {
    expect(parseTokenExpiry("2027-03-01 10:00:00 UTC")?.toISOString()).toBe("2027-03-01T10:00:00.000Z");
    expect(parseTokenExpiry("2027-03-01 10:00:00 +0400")?.toISOString()).toBe("2027-03-01T06:00:00.000Z");
    expect(parseTokenExpiry(null)).toBeUndefined();
  });
});
