import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIENCE, ownScore, postTypeOf, priorScore, suggestTimes, withArticle, type Sample } from "./suggest.js";
import { sampleValue } from "./data.js";

// The app zone is pinned to UTC+4 (Etc/GMT-4, no daylight saving) in vitest.config.ts.
const LOCAL_TZ = "Etc/GMT-4";
// Mon 14 Dec 2026, 08:00 local (04:00 UTC).
const NOW = new Date("2026-12-14T04:00:00Z");
const localOnly = [{ tz: LOCAL_TZ, label: "Here", weight: 1 }];
const local = (iso: string) => new Date(`${iso}+04:00`);
const localHour = (d: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone: LOCAL_TZ, hour: "2-digit", hourCycle: "h23" }).format(d));
const localDay = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: LOCAL_TZ, weekday: "short" }).format(d);

describe("priorScore", () => {
  it("rates a LinkedIn Wednesday afternoon above a Saturday night", () => {
    expect(priorScore("linkedin", local("2026-12-16T15:00:00"), localOnly)).toBeGreaterThan(priorScore("linkedin", local("2026-12-19T23:00:00"), localOnly));
  });
  it("reads the hour in each audience's own time zone", () => {
    // 9 AM in New York is 6 PM at UTC+4: an X peak for New York, past the peak locally.
    const at = local("2026-12-15T18:00:00");
    const ny = [{ tz: "America/New_York", label: "New York", weight: 1 }];
    expect(priorScore("x", at, ny)).toBeGreaterThan(priorScore("x", at, localOnly));
  });
});

describe("suggestTimes", () => {
  it("returns spread-out picks in the next week with a research reason when there is no history", () => {
    const out = suggestTimes({ platform: "linkedin", now: NOW, audience: localOnly, samples: [], postType: "evergreen" });
    expect(out).toHaveLength(3);
    for (const s of out) {
      expect(new Date(s.at).getTime()).toBeGreaterThan(NOW.getTime());
      expect(new Date(s.at).getTime()).toBeLessThanOrEqual(NOW.getTime() + 7 * 86_400_000);
      expect(s.source).toBe("research");
      expect(s.reason).toMatch(/Buffer and Sprout Social, 2026/);
      expect(s.reason).not.toMatch(/—/);
    }
    const gaps = out.map((s) => new Date(s.at).getTime());
    for (let i = 0; i < gaps.length; i++) for (let j = i + 1; j < gaps.length; j++) expect(Math.abs(gaps[i]! - gaps[j]!)).toBeGreaterThanOrEqual(3 * 3_600_000);
    const top = new Date(out[0]!.at);
    expect(["Tue", "Wed", "Thu"]).toContain(localDay(top));
    expect(localHour(top)).toBeGreaterThanOrEqual(11);
    expect(localHour(top)).toBeLessThanOrEqual(17);
  });

  it("puts news early: a fresh story goes out within a day", () => {
    const out = suggestTimes({ platform: "x", now: NOW, audience: localOnly, samples: [], postType: "news" });
    expect(new Date(out[0]!.at).getTime() - NOW.getTime()).toBeLessThan(24 * 3_600_000);
    expect(out[0]!.reason).toMatch(/fresh/);
  });

  it("follows the owner's own results once there are enough of them", () => {
    // Weekday daytime posts (the research peak) did poorly; Sunday 9 PM did 4x better.
    const samples: Sample[] = [];
    for (const day of [2, 3, 4, 5, 6]) for (const hr of [9, 11, 13, 15, 17]) samples.push({ publishedAt: local(`2026-11-${String(day).padStart(2, "0")}T${String(hr).padStart(2, "0")}:00:00`), rate: 0.02 });
    for (const day of [1, 8, 15, 22, 29]) for (let k = 0; k < 2; k++) samples.push({ publishedAt: local(`2026-11-${String(day).padStart(2, "0")}T21:00:00`), rate: 0.08 });
    const out = suggestTimes({ platform: "linkedin", now: NOW, audience: localOnly, samples, postType: "evergreen" });
    const top = new Date(out[0]!.at);
    expect(localDay(top)).toBe("Sun");
    expect(localHour(top)).toBe(21);
    expect(out[0]!.source).toBe("yours");
    expect(out[0]!.reason).toMatch(/Your LinkedIn posts around this time got \d+% more engagement than your average \(35 posts so far\)/);
  });

  it("keeps socials after the blog", () => {
    const notBefore = local("2026-12-15T09:15:00");
    const out = suggestTimes({ platform: "threads", now: NOW, audience: localOnly, samples: [], postType: "analysis", notBefore });
    for (const s of out) expect(new Date(s.at).getTime()).toBeGreaterThanOrEqual(notBefore.getTime());
  });

  it("names the hour for each other audience zone", () => {
    const out = suggestTimes({ platform: "x", now: NOW, audience: DEFAULT_AUDIENCE, samples: [], postType: "evergreen", count: 1 });
    expect(out[0]!.reason).toMatch(/That is \d{1,2}:\d{2} (AM|PM) in New York, \d{1,2}:\d{2} (AM|PM) in London, \d{1,2}:\d{2} (AM|PM) in India\./);
  });

  it("leaves the app's own time zone out of the reason", () => {
    const audience = [...localOnly, { tz: "Europe/London", label: "London", weight: 0.5 }];
    const out = suggestTimes({ platform: "x", now: NOW, audience, samples: [], postType: "evergreen", count: 1 });
    expect(out[0]!.reason).toMatch(/That is \d{1,2}:\d{2} (AM|PM) in London\./);
    expect(out[0]!.reason).not.toMatch(/in Here/);
  });
});

describe("ownScore", () => {
  it("is neutral with no history", () => {
    expect(ownScore(NOW, [])).toEqual({ score: 0, n: 0, lift: 1 });
  });
});

describe("postTypeOf", () => {
  it("calls a story seen in the last day and a half news", () => {
    expect(postTypeOf({ kind: "article", storyFirstSeenAt: new Date(NOW.getTime() - 10 * 3_600_000), now: NOW })).toBe("news");
    expect(postTypeOf({ kind: "article", storyFirstSeenAt: new Date(NOW.getTime() - 72 * 3_600_000), now: NOW })).toBe("analysis");
    expect(postTypeOf({ kind: "social_only", storyFirstSeenAt: null, now: NOW })).toBe("evergreen");
  });
});

describe("suggestTimes with days already taken", () => {
  it("suggests other days and says why", () => {
    const out = suggestTimes({ platform: "linkedin", now: NOW, audience: localOnly, samples: [], postType: "news", avoidDays: new Set(["2026-12-14"]) });
    expect(out.length).toBeGreaterThan(0);
    for (const s of out) expect(localDay(new Date(s.at))).not.toBe("Mon");
    expect(out[0]!.reason).toMatch(/^You already have a LinkedIn post today, so this one waits a day\./);
  });
  it("adds no note when today is free", () => {
    const out = suggestTimes({ platform: "linkedin", now: NOW, audience: localOnly, samples: [], postType: "news", avoidDays: new Set(["2026-12-16"]) });
    expect(out[0]!.reason).not.toMatch(/already have/);
    for (const s of out) expect(localDay(new Date(s.at))).not.toBe("Wed");
  });
});

describe("posting hours and spacing", () => {
  it("never suggests the middle of the night, even for fresh news approved late", () => {
    const late = new Date("2026-12-17T17:13:00Z"); // Thu 9:13 PM local
    for (const platform of ["blog", "linkedin", "x", "threads", "instagram"] as const) {
      const out = suggestTimes({ platform, now: late, audience: DEFAULT_AUDIENCE, samples: [], postType: "news" });
      for (const s of out) {
        expect(localHour(new Date(s.at))).toBeGreaterThanOrEqual(7);
        expect(localHour(new Date(s.at))).toBeLessThanOrEqual(22);
      }
    }
  });

  it("keeps clear of times already taken by the post's other platforms", () => {
    const first = suggestTimes({ platform: "x", now: NOW, audience: localOnly, samples: [], postType: "news" })[0]!;
    const second = suggestTimes({ platform: "x", now: NOW, audience: localOnly, samples: [], postType: "news", avoidNear: [new Date(first.at)] });
    for (const s of second) expect(Math.abs(new Date(s.at).getTime() - new Date(first.at).getTime())).toBeGreaterThanOrEqual(3_600_000);
  });
});

describe("sampleValue: what each past post counts for", () => {
  const pub = new Date("2026-12-10T05:00:00Z");
  const cap = (h: number, v: Partial<{ impressions: number; likes: number; comments: number; reposts: number; clicks: number }>) => ({
    capturedAt: new Date(pub.getTime() + h * 3_600_000),
    impressions: v.impressions ?? null,
    likes: v.likes ?? null,
    comments: v.comments ?? null,
    reposts: v.reposts ?? null,
    clicks: v.clicks ?? null,
  });
  const later = new Date("2026-12-17T05:00:00Z");

  it("counts LinkedIn posts by likes and comments, though LinkedIn gives no views", () => {
    expect(sampleValue("linkedin", pub, [cap(2, { likes: 3 }), cap(25, { likes: 12, comments: 4 })], later)).toBe(16);
  });
  it("reads each post about a day in, not at whatever age it was last read", () => {
    expect(sampleValue("x", pub, [cap(2, { likes: 1, impressions: 50 }), cap(24, { likes: 9, reposts: 2, impressions: 900 }), cap(120, { likes: 40, impressions: 4000 })], later)).toBe(11);
  });
  it("counts the blog by views", () => {
    expect(sampleValue("blog", pub, [cap(30, { impressions: 240, clicks: 5 })], later)).toBe(240);
  });
  it("leaves out a post read only months later, like an imported article", () => {
    expect(sampleValue("blog", pub, [cap(24 * 200, { impressions: 3000 })], new Date(pub.getTime() + 201 * 86_400_000))).toBeNull();
  });
  it("leaves out a post whose only readings came before it was 20 hours old", () => {
    expect(sampleValue("x", pub, [cap(5, { likes: 3 }), cap(11, { likes: 6 })], later)).toBeNull();
  });
  it("leaves out a post that went out under 20 hours ago", () => {
    expect(sampleValue("x", pub, [cap(2, { likes: 5 })], new Date(pub.getTime() + 10 * 3_600_000))).toBeNull();
  });
});

describe("withArticle", () => {
  it("says an Instagram and an X, a LinkedIn and a Threads", () => {
    expect(withArticle("Instagram")).toBe("an Instagram");
    expect(withArticle("X")).toBe("an X");
    expect(withArticle("LinkedIn")).toBe("a LinkedIn");
    expect(withArticle("Threads")).toBe("a Threads");
    expect(withArticle("Blog")).toBe("a Blog");
  });
});
