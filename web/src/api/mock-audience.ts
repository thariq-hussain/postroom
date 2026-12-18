// Demo-mode data for the newsletter audience and stats (what Listmonk would return).
import { iso, now } from "./mock-data";
import type { AudienceOverview, CampaignAnalytics, NlCampaign, NlList, NlMembership, NlSubscriber, NlSubscriberDetail } from "./types";

const H = 3_600_000;
const D = 24 * H;

export function sampleLists(): NlList[] {
  return [
    { id: 3, name: "The Weekly Digest", type: "public", optin: "double", tags: ["weekly"], description: "The Friday issue.", subscriberCount: 0, confirmed: 0, unconfirmed: 0, unsubscribed: 0, createdAt: iso(-200 * D) },
    { id: 4, name: "Build notes", type: "public", optin: "double", tags: ["builds"], description: "Only the build notes, once a month.", subscriberCount: 0, confirmed: 0, unconfirmed: 0, unsubscribed: 0, createdAt: iso(-90 * D) },
    { id: 5, name: "Test", type: "private", optin: "single", tags: ["test"], description: "Me, for test sends.", subscriberCount: 0, confirmed: 0, unconfirmed: 0, unsubscribed: 0, createdAt: iso(-200 * D) },
  ];
}

const FIRST = ["Alex", "Sam", "Jordan", "Rin", "Noor", "Kai", "Ava", "Leo", "Mira", "Omar", "Priya", "Theo", "Zara", "Ian", "Lena", "Yusuf", "Hana", "Max", "Ines", "Ravi"];
const LAST = ["Patel", "Okafor", "Silva", "Nakamura", "Haddad", "Kowalski", "Fischer", "Rossi", "Kim", "Mensah"];

export function sampleSubscribers(lists: NlList[]): NlSubscriber[] {
  const digest = lists.find((l) => l.id === 3)!;
  const lab = lists.find((l) => l.id === 4)!;
  const out: NlSubscriber[] = [];
  for (let i = 0; i < 64; i++) {
    const first = FIRST[i % FIRST.length]!;
    const last = LAST[(i * 7) % LAST.length]!;
    const status: NlMembership = i % 17 === 5 ? "unsubscribed" : i % 11 === 3 ? "unconfirmed" : "confirmed";
    const memberships: NlSubscriber["lists"] = [{ id: digest.id, name: digest.name, status }];
    if (i % 3 === 0) memberships.push({ id: lab.id, name: lab.name, status: "confirmed" });
    out.push({
      id: 1000 + i,
      email: `${first.toLowerCase()}.${last.toLowerCase()}${i > 19 ? i : ""}@example.com`,
      name: `${first} ${last}`,
      status: i === 41 ? "blocklisted" : "enabled",
      lists: memberships,
      createdAt: iso(-(i * 2.7 + 1) * D),
    });
  }
  out.push({ id: 999, email: "me@example.com", name: "Alex", status: "enabled", lists: [{ id: 5, name: "Test", status: "confirmed" }], createdAt: iso(-200 * D) });
  return out;
}

/** Fills each list's counts from the subscribers. */
export function countLists(lists: NlList[], subs: NlSubscriber[]): NlList[] {
  return lists.map((l) => {
    const rows = subs.flatMap((s) => s.lists.filter((x) => x.id === l.id));
    const by = (st: NlMembership) => rows.filter((r) => r.status === st).length;
    return { ...l, subscriberCount: rows.length, confirmed: by("confirmed"), unconfirmed: by("unconfirmed"), unsubscribed: by("unsubscribed") };
  });
}

export function subscriberDetail(s: NlSubscriber): NlSubscriberDetail {
  const seed = s.id % 5;
  return {
    ...s,
    tracked: true,
    views: seed === 0 ? [] : [
      { subject: "The Weekly Digest #11: a small model bake-off", at: iso(-6.8 * D) },
      ...(seed > 2 ? [{ subject: "The Weekly Digest #10: agents that cost nothing", at: iso(-13.6 * D) }] : []),
    ],
    clicks: seed < 3 ? [] : [{ url: "https://example.com/articles/self-hosted-rag-home-server", at: iso(-6.7 * D) }],
  };
}

export function sampleCampaigns(): NlCampaign[] {
  const mk = (id: number, n: number, subject: string, daysAgo: number, sent: number, views: number, clicks: number, bounces: number): NlCampaign => ({
    id,
    name: `The Weekly Digest #${n}`,
    subject,
    status: "finished",
    lists: [{ id: 3, name: "The Weekly Digest" }],
    toSend: sent,
    sent,
    views,
    clicks,
    bounces,
    startedAt: iso(-daysAgo * D),
    sendAt: null,
    createdAt: iso(-daysAgo * D - H),
    fromPostroom: true,
  });
  return [
    mk(88, 11, "The Weekly Digest #11: a small model bake-off", 7, 58, 37, 12, 1),
    mk(84, 10, "The Weekly Digest #10: agents that cost nothing", 14, 55, 33, 9, 0),
    mk(80, 9, "The Weekly Digest #9: writing evals that catch real bugs", 21, 51, 30, 11, 2),
    mk(77, 8, "The Weekly Digest #8: search that stays on your machine", 28, 49, 26, 6, 0),
  ];
}

export function campaignAnalytics(c: NlCampaign): CampaignAnalytics {
  const start = c.startedAt ? new Date(c.startedAt).getTime() : now();
  const curve = [0.62, 0.17, 0.08, 0.05, 0.04, 0.02, 0.02];
  const views = curve.map((f, i) => ({ at: new Date(start + i * D).toISOString(), count: Math.round(c.views * f) }));
  const clicks = curve.map((f, i) => ({ at: new Date(start + i * D).toISOString(), count: Math.round(c.clicks * f) }));
  const links = [
    { url: "https://example.com/articles/self-hosted-rag-home-server", count: Math.round(c.clicks * 0.45) },
    { url: "https://example.org/guides/evals", count: Math.round(c.clicks * 0.25) },
    { url: "https://example.org/changelog", count: Math.round(c.clicks * 0.18) },
    { url: "https://example.com/articles", count: Math.max(1, Math.round(c.clicks * 0.08)) },
  ];
  return { campaign: c, views, clicks, links };
}

export function overview(lists: NlList[], subs: NlSubscriber[]): AudienceOverview {
  const weekMs = 7 * D;
  const growth = Array.from({ length: 12 }, (_, i) => {
    const end = now() - (11 - i) * weekMs;
    const startMs = end - weekMs;
    return {
      weekStart: new Date(startMs).toISOString().slice(0, 10),
      joined: subs.filter((s) => s.createdAt && new Date(s.createdAt).getTime() > startMs && new Date(s.createdAt).getTime() <= end).length,
    };
  });
  const daily = Array.from({ length: 30 }, (_, i) => {
    const t = now() - (29 - i) * D;
    const daysSinceFriday = (new Date(t).getUTCDay() + 2) % 7;
    const views = Math.max(0, Math.round(30 * Math.exp(-daysSinceFriday * 0.9)));
    return { date: new Date(t).toISOString().slice(0, 10), views, clicks: Math.round(views * 0.3) };
  });
  return { subscribers: subs.length, blocklisted: subs.filter((s) => s.status === "blocklisted").length, lists, growth, daily };
}
