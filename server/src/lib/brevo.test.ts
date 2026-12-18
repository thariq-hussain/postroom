import { describe, expect, it } from "vitest";
import { tallyIssue, type BrevoEvent } from "./brevo.js";

const ev = (messageId: string, event: string, date: string, extra: Partial<BrevoEvent> = {}): BrevoEvent => ({
  messageId,
  event,
  date,
  subject: "This Week in AI & Automation 🤖",
  link: "",
  email: `${messageId}@example.com`,
  ...extra,
});

describe("tallyIssue", () => {
  const sentAt = new Date("2026-01-12T05:00:00Z");
  const events: BrevoEvent[] = [
    // this issue: three emails
    ev("a", "requests", "2026-01-12T05:00:10Z"),
    ev("b", "requests", "2026-01-12T05:00:11Z"),
    ev("c", "requests", "2026-01-12T05:00:12Z"),
    ev("a", "delivered", "2026-01-12T05:00:20Z"),
    ev("b", "delivered", "2026-01-12T05:00:21Z"),
    ev("c", "hardBounces", "2026-01-12T05:00:22Z"),
    ev("a", "opened", "2026-01-12T06:00:00Z"),
    ev("a", "opened", "2026-01-15T06:00:00Z"),
    ev("b", "loadedByProxy", "2026-01-12T05:01:00Z"),
    ev("a", "clicks", "2026-01-12T06:01:00Z", { link: "https://example.com/articles/x" }),
    ev("a", "clicks", "2026-01-13T06:01:00Z", { link: "https://example.com/articles/x" }),
    ev("b", "clicks", "2026-01-13T07:00:00Z", { link: "https://example.org/tool" }),
    // next week's issue, same subject: not counted
    ev("d", "requests", "2026-01-19T05:00:10Z"),
    ev("d", "opened", "2026-01-19T06:00:00Z"),
    // something else sent the same day with another subject: not counted
    ev("e", "requests", "2026-01-12T05:30:00Z", { subject: "Password reset" }),
  ];
  const s = tallyIssue(events, "This Week in AI & Automation 🤖", sentAt);

  it("finds the issue's emails by subject and send time", () => {
    expect(s.matched.messages).toBe(3);
    expect(s.sent).toBe(3);
    expect(s.delivered).toBe(2);
    expect(s.hardBounces).toBe(1);
  });
  it("counts opens, Apple proxy opens and clicks per link, and later events on the same emails", () => {
    expect(s.opens).toBe(3);
    expect(s.uniqueOpens).toBe(2);
    expect(s.proxyOpens).toBe(1);
    expect(s.clicks).toBe(3);
    expect(s.uniqueClicks).toBe(2);
    expect(s.links[0]).toEqual({ url: "https://example.com/articles/x", clicks: 2, uniqueClicks: 1 });
  });
  it("never returns an address", () => {
    expect(JSON.stringify(s)).not.toContain("@example.com");
  });
});
