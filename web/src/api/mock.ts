/* In-memory mock of the Postroom API for demo mode. No network calls. */
import { ApiError } from "./client";
import {
  defaultSettings,
  iso,
  makeAssets,
  sampleAccounts,
  sampleEvents,
  sampleMetrics,
  sampleNewsletters,
  samplePosts,
  sampleSources,
  sampleStories,
  sampleUsage,
} from "./mock-data";
import { renderMarkdown } from "../components/Markdown";
import { campaignAnalytics, countLists, overview, sampleCampaigns, sampleLists, sampleSubscribers, subscriberDetail } from "./mock-audience";
import { nextSlot } from "../lib/schedule";
import { appTz, localParts, zonedTimeToUtc } from "../lib/format";
import { slugify } from "../lib/text-rules";
import type {
  WebsiteReport,
  Analytics,
  PlatformPerformance,
  PostPerformance,
  Dashboard,
  EventRow,
  Newsletter,
  Platform,
  PostDetail,
  PostSummary,
  PubSummary,
  Publication,
  Settings,
  SettingsKey,
} from "./types";

type State = ReturnType<typeof initState>;

function initState() {
  const { stories, items } = sampleStories();
  const p = samplePosts();
  return {
    settings: defaultSettings(),
    sources: sampleSources(),
    stories,
    items,
    posts: p.posts,
    variants: p.variants,
    research: p.research,
    publications: p.publications,
    assets: p.assets,
    approvals: [
      { id: 1, postId: 41, platform: null, contentHash: "h41", approvedVia: "web" as const, approvedAt: iso(-24 * 3_600_000), revokedAt: null },
    ] as PostDetail["approvals"],
    metrics: sampleMetrics(p.publications),
    newsletters: sampleNewsletters(),
    nl: (() => {
      const lists = sampleLists();
      return { lists, subs: sampleSubscribers(lists), campaigns: sampleCampaigns() };
    })(),
    accounts: sampleAccounts(),
    events: sampleEvents(),
    seq: 10_000,
  };
}

let state: State | null = null;
function S(): State {
  if (!state) state = initState();
  return state;
}

const DRY_RUN = true;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function nextId(): number {
  return ++S().seq;
}

function event(type: string, entity: string | null, entityId: number | null, data: unknown = null, level: EventRow["level"] = "info") {
  S().events.unshift({ id: nextId(), at: new Date().toISOString(), actor: "web", type, entity, entityId, data, level });
}

function notFound(): never {
  throw new ApiError(404, "Not found");
}

const deskRank = (s: string) => (s === "failed" ? 0 : s === "in_review" ? 1 : s === "draft" ? 2 : 3);

function postSummary(id: number): PostSummary {
  const s = S();
  const { bodyMd: _body, ...p } = s.posts.find((x) => x.id === id) ?? notFound();
  return { ...p, platforms: s.variants.filter((v) => v.postId === id && v.enabled).map((v) => v.platform), publications: s.publications.filter((x) => x.postId === id).map(pubSummary) };
}

function pubSummary(p: Publication): PubSummary {
  const post = S().posts.find((x) => x.id === p.postId);
  return { ...p, postTitle: post?.title || post?.seed || `Post #${p.postId}`, metrics: S().metrics[p.id] ?? null };
}

/** Mock writer edits: working for a few seconds, then done. */
const mockEdits = new Map<number, { target: string; instruction: string; startedAt: number }>();
const MOCK_EDIT_MS = 6000;

function mockEditRun(id: number): PostDetail["editRun"] {
  const e = mockEdits.get(id);
  if (!e) return null;
  const done = Date.now() - e.startedAt > MOCK_EDIT_MS;
  return {
    working: !done,
    target: e.target,
    instruction: e.instruction,
    via: "web",
    startedAt: new Date(e.startedAt).toISOString(),
    ...(done ? { finishedAt: new Date(e.startedAt + MOCK_EDIT_MS).toISOString() } : {}),
  };
}

function postDetail(id: number): PostDetail {
  const s = S();
  const p = s.posts.find((x) => x.id === id) ?? notFound();
  return {
    ...p,
    variants: s.variants.filter((v) => v.postId === id),
    assets: s.assets.filter((a) => a.postId === id),
    research: s.research.find((r) => r.postId === id) ?? null,
    approvals: s.approvals.filter((a) => a.postId === id),
    publications: s.publications.filter((x) => x.postId === id).map(pubSummary),
    quality: p.quality,
    editRun: mockEditRun(id),
  };
}

/** Editing content voids approvals and unscheduled publications, like the server. */
function revokeFor(postId: number, reason: string) {
  const s = S();
  let revoked = false;
  for (const a of s.approvals) {
    if (a.postId === postId && !a.revokedAt) {
      a.revokedAt = new Date().toISOString();
      revoked = true;
    }
  }
  s.publications = s.publications.filter((x) => !(x.postId === postId && x.status === "pending"));
  const post = s.posts.find((x) => x.id === postId);
  if (post && (post.status === "approved" || post.status === "scheduled")) post.status = "in_review";
  if (revoked) event("approval.revoked", "post", postId, { reason }, "warn");
}

function dashboard(): Dashboard {
  const s = S();
  const usage = sampleUsage(30);
  const today = usage.byDay[usage.byDay.length - 1]?.costUsd ?? 0;
  const monthStart = new Date().toISOString().slice(0, 8);
  const month = usage.byDay.filter((d) => d.day.startsWith(monthStart)).reduce((a, d) => a + d.costUsd, 0);
  return {
    today: {
      shortlist: s.stories.filter((x) => x.status === "shortlisted").sort((a, b) => (b.score ?? 0) - (a.score ?? 0)),
      inReview: s.posts
        .filter((p) => p.status === "in_review" || p.status === "drafting" || p.status === "draft" || p.status === "failed")
        .sort((a, b) => deskRank(a.status) - deskRank(b.status))
        .map((p) => postSummary(p.id)),
      scheduled: s.publications
        .filter((p) => p.status === "pending" || p.status === "publishing")
        .sort((a, b) => (a.runAt ?? "").localeCompare(b.runAt ?? ""))
        .map(pubSummary),
      newToday: s.stories.filter((x) => Date.now() - new Date(x.firstSeenAt).getTime() < 86_400_000).length,
    },
    health: {
      queue: { state: "running", ready: 0, active: 1, deferred: s.publications.filter((p) => p.status === "pending").length, failed: 0 },
      bot: "running",
      dryRun: DRY_RUN,
      killSwitch: s.settings.platforms.killSwitch,
      paused: s.settings.runtime.paused,
    },
    spend: { day: today, month: Math.round(month * 100) / 100, dailyBudget: s.settings.budgets.dailyUsd, monthlyBudget: s.settings.budgets.monthlyUsd },
  };
}

/** Demo per-post numbers: three captures per live platform, growing like real posts do. */
function performance(postId: number): PostPerformance {
  const s = S();
  const pubs = s.publications.filter((p) => p.postId === postId && (p.status === "published" || p.status === "deleted"));
  const platforms: PlatformPerformance[] = pubs.map((p) => {
    const m = s.metrics[p.id];
    const start = new Date(p.publishedAt ?? Date.now()).getTime();
    const history = m
      ? [0.35, 0.8, 1].map((f, i) => ({
          capturedAt: new Date(start + [2, 24, 168][i]! * 3_600_000).toISOString(),
          impressions: p.platform === "linkedin" ? null : Math.round(m.impressions * f),
          likes: Math.round(m.likes * f),
          comments: Math.round(m.comments * f),
          reposts: Math.round(m.reposts * f),
          clicks: Math.round(m.clicks * f),
        }))
      : [];
    const extras =
      p.platform === "x"
        ? [{ label: "Bookmarks", value: Math.round((m?.likes ?? 0) * 0.3) }]
        : p.platform === "instagram"
          ? [{ label: "Accounts reached", value: Math.round((m?.impressions ?? 0) * 0.7) }, { label: "Saves", value: Math.round((m?.likes ?? 0) * 0.2) }]
          : p.platform === "blog"
            ? [{ label: "Readers", value: Math.round((m?.impressions ?? 0) * 0.7) }, { label: "Time per visit", value: 74, format: "seconds" as const }, { label: "Average Google position", value: 12.3, format: "position" as const }]
            : [];
    return {
      publicationId: p.id,
      platform: p.platform,
      status: p.status,
      url: p.url ?? null,
      publishedAt: p.publishedAt ?? null,
      dryRun: false,
      latest: history.at(-1) ?? null,
      history,
      extras: m ? extras : [],
      note: !m ? "The first numbers arrive about 2 hours after it went out." : p.platform === "linkedin" ? "LinkedIn doesn't share views for personal posts, only likes and comments." : null,
    };
  });
  const sum = (k: "impressions" | "likes" | "comments" | "reposts" | "clicks") => platforms.reduce((a, p) => a + (p.latest?.[k] ?? 0), 0);
  const withViews = platforms.filter((p) => p.latest?.impressions);
  const views = withViews.reduce((a, p) => a + (p.latest?.impressions ?? 0), 0);
  const reactions = withViews.reduce((a, p) => a + (p.latest?.likes ?? 0) + (p.latest?.comments ?? 0) + (p.latest?.reposts ?? 0), 0);
  const totals = { impressions: sum("impressions"), likes: sum("likes"), comments: sum("comments"), reposts: sum("reposts"), clicks: sum("clicks"), engagement: 0, rate: views ? reactions / views : null };
  totals.engagement = totals.likes + totals.comments + totals.reposts;
  platforms.sort((a, b) => (b.latest?.impressions ?? -1) - (a.latest?.impressions ?? -1));
  const last = platforms.map((p) => p.latest?.capturedAt).filter(Boolean).sort().at(-1) ?? null;
  return { postId, totals, platforms, lastCapturedAt: last };
}

function analytics(days: number): Analytics {
  const s = S();
  const since = Date.now() - days * 86_400_000;
  const pubs = s.publications.filter((p) => p.status === "published" && p.publishedAt && new Date(p.publishedAt).getTime() >= since);
  const byPlatform: Record<string, { posts: number; impressions: number; likes: number; comments: number; reposts: number; clicks: number }> = {};
  const byPost: Record<number, { impressions: number; likes: number; comments: number; reposts: number; clicks: number; publishedAt: string | null }> = {};
  for (const p of pubs) {
    const m = s.metrics[p.id];
    if (!m) continue;
    const b = (byPlatform[p.platform] ??= { posts: 0, impressions: 0, likes: 0, comments: 0, reposts: 0, clicks: 0 });
    b.posts++;
    b.impressions += m.impressions;
    b.likes += m.likes;
    b.comments += m.comments;
    b.reposts += m.reposts;
    b.clicks += m.clicks;
    const t = (byPost[p.postId] ??= { impressions: 0, likes: 0, comments: 0, reposts: 0, clicks: 0, publishedAt: p.publishedAt });
    t.impressions += m.impressions;
    t.likes += m.likes;
    t.comments += m.comments;
    t.reposts += m.reposts;
    t.clicks += m.clicks;
  }
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    const wave = Math.sin(i / 3) * 0.35 + 1;
    const bump = pubs.some((p) => p.publishedAt?.slice(0, 10) === day) ? 2.2 : 1;
    const impressions = Math.round(420 * wave * bump + ((i * 53) % 90));
    series.push({
      date: day,
      publications: pubs.filter((p) => p.publishedAt?.slice(0, 10) === day).length,
      impressions,
      likes: Math.round(impressions * 0.032),
      comments: Math.round(impressions * 0.004),
      reposts: Math.round(impressions * 0.002),
      clicks: Math.round(impressions * 0.01),
    });
  }
  const topPosts = Object.entries(byPost)
    .map(([postId, m]) => ({ postId: Number(postId), title: s.posts.find((p) => p.id === Number(postId))?.title ?? "", ...m }))
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 6);
  return { byPlatform: Object.entries(byPlatform).map(([platform, v]) => ({ platform, ...v })), topPosts, series };
}

type Handler = (m: RegExpMatchArray, body: any, query: URLSearchParams) => unknown;
const routes: [string, RegExp, Handler][] = [];
const on = (method: string, pattern: string, h: Handler) => routes.push([method, new RegExp(`^${pattern.replace(/:(\w+)/g, "([^/]+)")}$`), h]);

// auth
on("POST", "/auth/login", (_m, b) => {
  if (!b?.password) throw new ApiError(400, "Enter the password.");
  return { ok: true };
});
on("POST", "/auth/logout", () => ({ ok: true }));
on("GET", "/auth/me", () => ({ authenticated: true }));

// dashboard + stories
on("GET", "/dashboard", () => dashboard());
on("GET", "/stories", (_m, _b, q) => {
  const status = q.get("status");
  const text = (q.get("q") ?? "").toLowerCase();
  const byScore = q.get("sort") !== "newest";
  let list = S()
    .stories.slice()
    .sort((a, b) => (byScore ? (b.score ?? -1) - (a.score ?? -1) : 0) || b.firstSeenAt.localeCompare(a.firstSeenAt) || b.id - a.id);
  if (status) list = list.filter((x) => x.status === status);
  const scored = S().stories.map((x) => x.score).filter((n): n is number => n !== null).sort((a, b) => a - b);
  const p90 = scored[Math.max(0, Math.ceil(scored.length * 0.9) - 1)] ?? 85;
  const topCutoff = Math.min(85, Math.max(50, p90));
  if (q.get("top") === "1") list = list.filter((x) => (x.score ?? -1) >= topCutoff);
  if (text) list = list.filter((x) => `${x.title} ${x.summary} ${x.topicTags.join(" ")}`.toLowerCase().includes(text));
  const limit = Number(q.get("limit") ?? 50);
  const offset = Number(q.get("offset") ?? 0);
  return { items: list.slice(offset, offset + limit), total: list.length, topCutoff };
});
on("GET", "/stories/:id", (m) => {
  const st = S().stories.find((x) => x.id === Number(m[1])) ?? notFound();
  return { ...st, items: S().items.filter((i) => i.storyId === st.id).map((i) => ({ ...i, sourceName: S().sources.find((s) => s.id === i.sourceId)?.name })) };
});
on("PATCH", "/stories/:id", (m, b) => {
  const st = S().stories.find((x) => x.id === Number(m[1])) ?? notFound();
  const angle = String(b?.angle ?? "").trim() || null;
  st.angle = angle;
  const drafts = S().posts.filter((p) => p.storyId === st.id && p.status === "drafting");
  for (const p of drafts) p.angle = angle;
  event("story.angle_edited", "story", st.id);
  return { angle, draftIds: drafts.map((p) => p.id) };
});
on("POST", "/stories/:id/pick", (m) => {
  const st = S().stories.find((x) => x.id === Number(m[1])) ?? notFound();
  st.status = "picked";
  st.pickedAt = new Date().toISOString();
  const id = nextId();
  S().posts.unshift({ id, storyId: st.id, kind: "article", seed: null, angle: st.angle, title: st.title, slug: "", bodyMd: "", seoDescription: "", tags: [], status: "drafting", quality: null, version: 1, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  event("story.picked", "story", st.id);
  return { postId: id };
});
on("POST", "/stories/:id/skip", (m) => {
  const st = S().stories.find((x) => x.id === Number(m[1])) ?? notFound();
  st.status = "skipped";
  event("story.skipped", "story", st.id);
  return { ok: true };
});

// posts
on("POST", "/posts", (_m, b) => {
  const seed = String(b?.seed ?? "").trim();
  if (!seed) throw new ApiError(400, "Write an idea or paste a link.");
  const id = nextId();
  S().posts.unshift({ id, storyId: null, kind: "article", seed, angle: null, title: "", slug: "", bodyMd: "", seoDescription: "", tags: [], status: "drafting", quality: null, version: 1, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  event("post.created", "post", id, { seed });
  return { postId: id };
});
on("POST", "/share", (_m, b) => {
  const seed = [b?.text, b?.url].filter(Boolean).join("\n").trim();
  if (!seed) throw new ApiError(400, "Nothing came with the share.");
  const id = nextId();
  S().posts.unshift({ id, storyId: null, kind: "article", seed, angle: null, title: "", slug: "", bodyMd: "", seoDescription: "", tags: [], status: "drafting", quality: null, version: 1, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  event("post.shared", "post", id, {});
  return { postId: id, reused: false };
});
on("GET", "/posts", (_m, _b, q) => {
  const status = q.get("status");
  let list = S().posts.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (status) list = list.filter((p) => status.split(",").includes(p.status));
  const words = (q.get("q") ?? "").trim().toLowerCase();
  if (words) list = list.filter((p) => [p.title, p.seed ?? "", p.slug].some((t) => t.toLowerCase().includes(words)));
  const limit = Number(q.get("limit") ?? 50);
  const offset = Number(q.get("offset") ?? 0);
  return { items: list.slice(offset, offset + limit).map((p) => postSummary(p.id)), total: list.length };
});
on("GET", "/posts/:id/performance", (m) => performance(Number(m[1])));
on("GET", "/posts/:id", (m) => postDetail(Number(m[1])));
on("PATCH", "/posts/:id", (m, b) => {
  const p = S().posts.find((x) => x.id === Number(m[1])) ?? notFound();
  for (const k of ["title", "bodyMd", "seoDescription", "tags"] as const) if (b?.[k] !== undefined) (p as any)[k] = b[k];
  if (b?.slug !== undefined) {
    const slug = slugify(String(b.slug));
    if (!slug) throw new ApiError(400, "Invalid input");
    p.slug = slug;
  }
  p.version++;
  p.updatedAt = new Date().toISOString();
  if (b?.bodyMd !== undefined) {
    const blog = S().variants.find((v) => v.postId === p.id && v.platform === "blog");
    if (blog) blog.body = b.bodyMd;
  }
  revokeFor(p.id, "article edited");
  return p;
});
on("PATCH", "/posts/:id/variants/:platform", (m, b) => {
  const v = S().variants.find((x) => x.postId === Number(m[1]) && x.platform === m[2]) ?? notFound();
  if (b?.body !== undefined) v.body = b.body;
  if (b?.extras !== undefined) v.extras = b.extras;
  if (b?.enabled !== undefined) v.enabled = b.enabled;
  v.version++;
  v.updatedAt = new Date().toISOString();
  revokeFor(v.postId, `${v.platform} variant edited`);
  return v;
});
on("POST", "/posts/:id/edit", (m, b) => {
  const id = Number(m[1]);
  postDetail(id);
  mockEdits.set(id, { target: String(b?.target ?? "all"), instruction: String(b?.instruction ?? ""), startedAt: Date.now() });
  event("edit.requested", "post", id, { target: b?.target, instruction: b?.instruction });
  return { ok: true };
});
on("POST", "/posts/:id/images/regenerate", (m, b) => {
  const id = Number(m[1]);
  const s = S();
  const post = s.posts.find((x) => x.id === id) ?? notFound();
  const carousel = s.variants.find((v) => v.postId === id && v.platform === "instagram")?.extras.carousel ?? [];
  const theme = (s.seq % 3) as 0 | 1 | 2;
  s.assets = s.assets.filter((a) => a.postId !== id).concat(makeAssets(id, post.title, carousel, theme, b?.prompt || undefined));
  revokeFor(id, "images regenerated");
  event("images.regenerate", "post", id, { prompt: b?.prompt ?? null });
  return { ok: true };
});
on("PATCH", "/assets/:id", (m, b) => {
  const s = S();
  const a = s.assets.find((x) => x.id === Number(m[1])) ?? notFound();
  if (b?.selected && a.kind.startsWith("background")) {
    for (const o of s.assets) if (o.postId === a.postId && o.kind === a.kind) o.selected = false;
  }
  a.selected = Boolean(b?.selected);
  revokeFor(a.postId, "image changed");
  return a;
});
/** Demo stand-in for the server's suggestions: study peaks in the app's time zone, next three weekdays. */
const DEMO_PEAKS: Record<Platform, { hours: number[]; why: string }> = {
  blog: { hours: [9, 8, 10], why: "Early weekday mornings get an article read the same day and leave room for the social posts (rule of thumb)." },
  linkedin: { hours: [16, 15, 13], why: "LinkedIn peaks mid-afternoon, Tuesday to Thursday (Buffer and Sprout Social, 2026)." },
  x: { hours: [10, 9, 18], why: "X peaks on weekday mornings, best Tuesday and Wednesday (Buffer and Sprout Social, 2026)." },
  threads: { hours: [9, 11, 8], why: "Threads peaks on weekday mornings, best Wednesday and Thursday (Buffer, 2026)." },
  instagram: { hours: [18, 19, 9], why: "Instagram peaks around 6:00 PM and on midweek mornings (Buffer and Sprout Social, 2026)." },
};
on("GET", "/posts/:id/suggested-times", (m) => {
  const s = S();
  const id = Number(m[1]);
  const post = s.posts.find((x) => x.id === id) ?? notFound();
  const enabled = s.variants.filter((v) => v.postId === id && v.enabled).map((v) => v.platform);
  const tz = appTz();
  const now = Date.now();
  const today = localParts(now, tz);
  const platforms: Partial<Record<Platform, { at: string; score: number; source: "research"; reason: string }[]>> = {};
  for (const p of enabled) {
    const peak = DEMO_PEAKS[p];
    const out: { at: string; score: number; source: "research"; reason: string }[] = [];
    for (let k = 1; out.length < 3 && k < 10; k++) {
      const d = new Date(Date.UTC(today.year, today.month - 1, today.day + k));
      if (d.getUTCDay() === 0 || d.getUTCDay() === 6 || d.getUTCDay() === 5) continue;
      const hour = peak.hours[out.length] ?? 9;
      out.push({ at: new Date(zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, 0, tz)).toISOString(), score: 1 - out.length * 0.06, source: "research", reason: peak.why });
    }
    platforms[p] = out;
  }
  return {
    postType: post.kind === "article" ? "analysis" : "evergreen",
    audience: s.settings.schedule.audience.map((a) => ({ label: a.label, weight: a.weight })),
    audienceConfirmed: s.settings.schedule.audienceConfirmed,
    ownPosts: { blog: 0, linkedin: 0, x: 0, threads: 0, instagram: 0 },
    platforms,
  };
});
on("POST", "/posts/:id/approve", (m, b) => {
  const s = S();
  const id = Number(m[1]);
  const post = s.posts.find((x) => x.id === id) ?? notFound();
  const enabled = s.variants.filter((v) => v.postId === id && v.enabled);
  const platforms: Platform[] = Array.isArray(b?.platforms) && b.platforms.length ? b.platforms : enabled.map((v) => v.platform);
  const scheduled: { platform: Platform; runAt: string }[] = [];
  s.approvals.push({ id: nextId(), postId: id, platform: null, contentHash: `h${id}-${post.version}`, approvedVia: "web", approvedAt: new Date().toISOString(), revokedAt: null });
  for (const platform of platforms) {
    const v = enabled.find((x) => x.platform === platform);
    if (!v) continue;
    const picked = b?.times?.[platform];
    const runAt = b?.at ? new Date(b.at) : picked ? new Date(picked) : nextSlot(s.settings.schedule.slots[platform]?.[0] ?? "09:00");
    const existing = s.publications.find((x) => x.postId === id && x.platform === platform && x.status === "pending");
    if (existing) existing.runAt = runAt.toISOString();
    else
      s.publications.push({ id: nextId(), variantId: v.id, postId: id, platform, idempotencyKey: `${id}:${platform}`, contentHash: "x", status: "pending", runAt: runAt.toISOString(), externalId: null, url: null, error: null, dryRun: DRY_RUN, attempts: 0, publishedAt: null, createdAt: new Date().toISOString() });
    scheduled.push({ platform, runAt: runAt.toISOString() });
  }
  post.status = "scheduled";
  event("post.approved", "post", id, { platforms });
  return { scheduled };
});
on("POST", "/posts/:id/revoke", (m) => {
  revokeFor(Number(m[1]), "revoked by hand");
  return { ok: true };
});
on("POST", "/posts/:id/retry", (m) => {
  const p = S().posts.find((x) => x.id === Number(m[1])) ?? notFound();
  if (p.status !== "failed") throw new ApiError(409, "Only a post that stopped can be tried again.");
  p.status = "drafting";
  p.error = null;
  return { ok: true, message: "Starting again from research." };
});
on("POST", "/posts/:id/skip", (m) => {
  const p = S().posts.find((x) => x.id === Number(m[1])) ?? notFound();
  revokeFor(p.id, "skipped");
  p.status = "skipped";
  return { ok: true };
});

// queue
on("POST", "/publications/:id/retry", (m, b) => {
  const p = S().publications.find((x) => x.id === Number(m[1])) ?? notFound();
  if (p.status === "unknown" && !b?.confirm) throw new ApiError(409, "This publication may already be live. Confirm to retry.");
  if (p.status !== "failed" && p.status !== "unknown") throw new ApiError(409, "Only failed publications can be retried.");
  p.status = "pending";
  p.error = null;
  p.runAt = new Date(Date.now() + 60_000).toISOString();
  event("publication.retry", "publication", p.id);
  return { ok: true };
});
on("POST", "/publications/:id/reschedule", (m, b) => {
  const p = S().publications.find((x) => x.id === Number(m[1])) ?? notFound();
  if (p.status !== "pending") throw new ApiError(409, "Only a scheduled publication can move.");
  const at = new Date(b?.at);
  if (Number.isNaN(at.getTime())) throw new ApiError(400, "Invalid input");
  if (at.getTime() < Date.now() - 60_000) throw new ApiError(400, "That time has passed.");
  p.runAt = at.toISOString();
  event("publication.rescheduled", "publication", p.id, { runAt: p.runAt });
  return { ok: true, runAt: p.runAt };
});
on("POST", "/publications/:id/mark-published", (m, b) => {
  const p = S().publications.find((x) => x.id === Number(m[1])) ?? notFound();
  if (p.status === "published") return { ok: true };
  if (p.status !== "unknown" && p.status !== "failed") throw new ApiError(409, "This one is still queued or running.");
  p.status = "published";
  p.error = null;
  p.publishedAt = new Date().toISOString();
  if (b?.url) p.url = b.url;
  event("publication.marked_published", "publication", p.id);
  return { ok: true };
});
const MANAGE_CAPS: Record<string, { edit: boolean; delete: boolean; editNote?: string; deleteNote?: string }> = {
  blog: { edit: true, delete: true },
  linkedin: { edit: true, delete: true },
  x: { edit: false, delete: true, editNote: "X doesn't let apps edit posts. You can delete it and post a corrected version." },
  threads: { edit: false, delete: true, editNote: "Threads doesn't let apps edit posts. You can edit it in the Threads app." },
  instagram: {
    edit: false,
    delete: false,
    editNote: "Instagram doesn't let apps change a caption. You can edit it in the Instagram app.",
    deleteNote: "Instagram only lets apps delete posts for accounts connected through Facebook. You can delete it in the Instagram app.",
  },
};
const MAX_CHARS: Record<string, number> = { blog: 40000, linkedin: 3000, x: 280, threads: 500, instagram: 2200 };
function liveTextOf(p: { liveText?: string | null; variantId: number; platform: string; postId: number }): string {
  if (p.liveText != null) return p.liveText;
  if (p.platform === "blog") return S().posts.find((x) => x.id === p.postId)?.bodyMd ?? "";
  return S().variants.find((v) => v.id === p.variantId)?.body ?? "";
}
on("GET", "/publications/:id/manage", (m) => {
  const p = S().publications.find((x) => x.id === Number(m[1])) ?? notFound();
  return {
    publicationId: p.id,
    platform: p.platform,
    status: p.status,
    dryRun: p.dryRun,
    caps: MANAGE_CAPS[p.platform],
    blockedReason: null,
    text: liveTextOf(p),
    maxChars: MAX_CHARS[p.platform] ?? 3000,
    editedAt: p.editedAt ?? null,
    deletedAt: p.deletedAt ?? null,
  };
});
on("POST", "/publications/:id/edit-live", (m, b) => {
  const p = S().publications.find((x) => x.id === Number(m[1])) ?? notFound();
  if (p.status !== "published") throw new ApiError(409, "Only published posts can be changed here.");
  if (!MANAGE_CAPS[p.platform]?.edit) throw new ApiError(409, MANAGE_CAPS[p.platform]?.editNote ?? "Not allowed.");
  const text = String(b?.text ?? "").trim();
  if (!text) throw new ApiError(409, "The text is empty.");
  p.liveText = text;
  p.editedAt = new Date().toISOString();
  event("publication.edited", "publication", p.id);
  return { ok: true, message: p.dryRun ? "Saved. This was a test post, so nothing live changed." : "Updated." };
});
on("POST", "/publications/:id/delete-live", (m) => {
  const p = S().publications.find((x) => x.id === Number(m[1])) ?? notFound();
  if (p.status === "deleted") throw new ApiError(409, "This one is already deleted.");
  if (p.status !== "published") throw new ApiError(409, "Only published posts can be changed here.");
  if (!MANAGE_CAPS[p.platform]?.delete) throw new ApiError(409, MANAGE_CAPS[p.platform]?.deleteNote ?? "Not allowed.");
  p.status = "deleted";
  p.deletedAt = new Date().toISOString();
  event("publication.deleted", "publication", p.id);
  return { ok: true, message: p.dryRun ? "Removed. This was a test post, so nothing live changed." : "Deleted." };
});
on("GET", "/queue", () => {
  const since = Date.now() - 14 * 86_400_000;
  return {
    items: S()
      .publications.filter((p) => new Date(p.runAt ?? p.createdAt).getTime() >= since)
      .sort((a, b) => (a.runAt ?? "").localeCompare(b.runAt ?? ""))
      .map(pubSummary),
  };
});

// sources
on("GET", "/sources", () => S().sources);
on("POST", "/sources", (_m, b) => {
  if (!b?.name || !b?.url) throw new ApiError(400, "Name and URL are required.");
  const src = { id: nextId(), kind: b.kind, name: b.name, url: b.url, config: b.config ?? {}, weight: b.weight ?? 1, enabled: true, lastFetchedAt: null, lastError: null, consecutiveFailures: 0, createdAt: new Date().toISOString() };
  S().sources.push(src);
  return src;
});
on("PATCH", "/sources/:id", (m, b) => {
  const src = S().sources.find((x) => x.id === Number(m[1])) ?? notFound();
  Object.assign(src, b);
  return src;
});
on("DELETE", "/sources/:id", (m) => {
  S().sources = S().sources.filter((x) => x.id !== Number(m[1]));
  return { ok: true };
});
on("POST", "/sources/:id/test", (m) => {
  const src = S().sources.find((x) => x.id === Number(m[1])) ?? notFound();
  if (src.lastError) throw new ApiError(502, `Fetch failed: ${src.lastError}`);
  return {
    items: [
      { title: "Notes on running agents with a local planner", url: `${new URL(src.url).origin}/sample-1` },
      { title: "A tiny MCP server for your homelab", url: `${new URL(src.url).origin}/sample-2` },
      { title: "What changed in this week's model releases", url: `${new URL(src.url).origin}/sample-3` },
      { title: "Cheaper embeddings with a small local model", url: `${new URL(src.url).origin}/sample-4` },
    ],
  };
});

// newsletters
const issueNumber = (n: Newsletter) => Number(/#(\d+)/.exec(n.subject)?.[1] ?? n.id);
on("GET", "/newsletters", () => S().newsletters);
on("GET", "/newsletters/:id", (m) => {
  const n = S().newsletters.find((x) => x.id === Number(m[1])) ?? notFound();
  return { ...n, issueNo: issueNumber(n), html: newsletterHtml(n, issueNumber(n)) };
});
on("PATCH", "/newsletters/:id", (m, b) => {
  const n = S().newsletters.find((x) => x.id === Number(m[1])) ?? notFound();
  for (const k of ["subject", "preheader", "bodyMd"] as const) if (b?.[k] !== undefined) n[k] = b[k];
  if (b?.listIds !== undefined) n.listIds = b.listIds;
  if (b?.sendAt !== undefined) n.sendAt = b.sendAt;
  if (n.status === "approved") {
    n.status = "draft";
    n.approvedAt = null;
  }
  return n;
});
on("POST", "/newsletters/:id/approve", (m) => {
  const n = S().newsletters.find((x) => x.id === Number(m[1])) ?? notFound();
  n.status = "approved";
  n.approvedAt = new Date().toISOString();
  event("newsletter.approved", "newsletter", n.id);
  return { ok: true };
});
on("POST", "/newsletters/:id/cancel", (m) => {
  const n = S().newsletters.find((x) => x.id === Number(m[1])) ?? notFound();
  if (n.status !== "approved") throw new ApiError(409, "Only an approved issue that hasn't sent can be cancelled.");
  n.status = "draft";
  n.approvedAt = null;
  event("newsletter.cancelled", "newsletter", n.id);
  return { ok: true };
});
on("POST", "/newsletters/:id/test", (m) => {
  const n = S().newsletters.find((x) => x.id === Number(m[1])) ?? notFound();
  const to = S().settings.newsletter.testEmail.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new ApiError(409, "Add your own email as the test address first.", { error: "Add your own email as the test address first.", needsTestEmail: true });
  if (S().settings.platforms.killSwitch) throw new ApiError(409, "The kill switch is on, so nothing is sent, tests included.");
  event("newsletter.test_sent", "newsletter", n.id);
  return { ok: true, message: `Test sent to ${to}.`, sentAt: new Date().toISOString() };
});
on("POST", "/newsletters/draft", () => {
  const n = S().newsletters.find((x) => x.status === "draft");
  return { id: n?.id ?? null };
});

// newsletter audience and stats (what Listmonk would answer)
const NL = () => S().nl;
const listsNow = () => countLists(NL().lists, NL().subs);
const subOr404 = (id: string | undefined) => NL().subs.find((x) => x.id === Number(id)) ?? notFound();
on("GET", "/listmonk/overview", () => overview(listsNow(), NL().subs));
on("GET", "/listmonk/lists", () => listsNow());
on("POST", "/listmonk/lists", (_m, b) => {
  if (!b?.name?.trim()) throw new ApiError(400, "Give the list a name.");
  const l = { id: nextId(), name: b.name.trim(), type: b.type ?? "private", optin: b.optin ?? "double", tags: b.tags ?? [], description: b.description ?? "", subscriberCount: 0, confirmed: 0, unconfirmed: 0, unsubscribed: 0, createdAt: new Date().toISOString() };
  NL().lists.push(l);
  return l;
});
on("PUT", "/listmonk/lists/:id", (m, b) => {
  const l = NL().lists.find((x) => x.id === Number(m[1])) ?? notFound();
  if (!b?.name?.trim()) throw new ApiError(400, "Give the list a name.");
  Object.assign(l, { name: b.name.trim(), type: b.type, optin: b.optin, tags: b.tags ?? [], description: b.description ?? "" });
  for (const s of NL().subs) for (const x of s.lists) if (x.id === l.id) x.name = l.name;
  return listsNow().find((x) => x.id === l.id);
});
on("GET", "/listmonk/subscribers", (_m, _b, q) => {
  const term = (q.get("q") ?? "").toLowerCase().trim();
  const listId = q.get("listId") ? Number(q.get("listId")) : undefined;
  const status = q.get("status") ?? undefined;
  const page = Math.max(1, Number(q.get("page") ?? 1));
  const perPage = Math.min(100, Math.max(1, Number(q.get("perPage") ?? 25)));
  const rows = NL().subs
    .filter((s) => !term || s.email.toLowerCase().includes(term) || s.name.toLowerCase().includes(term))
    .filter((s) => listId === undefined || s.lists.some((x) => x.id === listId))
    .filter((s) => {
      if (!status) return true;
      if (status === "blocklisted") return s.status === "blocklisted";
      return s.lists.some((x) => (listId === undefined || x.id === listId) && x.status === status);
    })
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return { results: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, perPage };
});
on("GET", "/listmonk/subscribers/:id", (m) => subscriberDetail(subOr404(m[1])));
on("POST", "/listmonk/subscribers", (_m, b) => {
  const email = String(b?.email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "That email address doesn't look right.");
  if (NL().subs.some((s) => s.email === email)) throw new ApiError(502, "Listmonk said no to add the subscriber (HTTP 409): E-mail already exists.");
  const lists = NL().lists.filter((l) => (b?.listIds ?? []).includes(l.id));
  const s = { id: nextId(), email, name: String(b?.name ?? "").trim() || email.split("@")[0]!, status: "enabled" as const, lists: lists.map((l) => ({ id: l.id, name: l.name, status: (l.optin === "double" ? "unconfirmed" : "confirmed") as "unconfirmed" | "confirmed" })), createdAt: new Date().toISOString() };
  NL().subs.unshift(s);
  return s;
});
on("PUT", "/listmonk/subscribers/:id/lists", (m, b) => {
  const s = subOr404(m[1]);
  const ids: number[] = b?.listIds ?? [];
  if (b?.action === "add") {
    for (const id of ids) {
      const l = NL().lists.find((x) => x.id === id);
      if (!l) continue;
      const have = s.lists.find((x) => x.id === id);
      if (have) have.status = "confirmed";
      else s.lists.push({ id: l.id, name: l.name, status: "confirmed" });
    }
  } else if (b?.action === "remove") {
    s.lists = s.lists.filter((x) => !ids.includes(x.id));
  } else {
    for (const x of s.lists) if (ids.includes(x.id)) x.status = "unsubscribed";
  }
  return subscriberDetail(s);
});
on("POST", "/listmonk/subscribers/:id/blocklist", (m) => {
  const s = subOr404(m[1]);
  s.status = "blocklisted";
  for (const x of s.lists) x.status = "unsubscribed";
  return subscriberDetail(s);
});
on("GET", "/listmonk/campaigns", () => NL().campaigns);
on("GET", "/listmonk/campaigns/:id", (m) => campaignAnalytics(NL().campaigns.find((c) => c.id === Number(m[1])) ?? notFound()));

// accounts
on("GET", "/accounts", () => S().accounts);
on("PUT", "/accounts/:kind", (m, b) => {
  const s = S();
  let a = s.accounts.find((x) => x.kind === m[1]);
  if (!a) {
    a = { kind: m[1] as any, displayName: "", connected: false, meta: {}, expiresAt: null, status: "unset", lastCheckedAt: null, lastError: null, renews: false };
    s.accounts.push(a);
  }
  a.connected = true;
  a.status = "ok";
  a.lastError = null;
  a.meta = { ...a.meta, ...(b?.meta ?? {}) };
  a.lastCheckedAt = new Date().toISOString();
  event("account.saved", "account", null, { kind: a.kind });
  return a;
});
on("POST", "/accounts/:kind/check", (m) => {
  const a = S().accounts.find((x) => x.kind === m[1]);
  if (!a || !a.connected) return { ok: false, detail: "Not connected yet. Paste the key first." };
  a.lastCheckedAt = new Date().toISOString();
  if (a.status === "error") return { ok: false, detail: a.lastError ?? "Check failed" };
  return { ok: true, detail: a.expiresAt ? `Works. Token expires ${new Date(a.expiresAt).toDateString()}.` : "Works. Test call succeeded." };
});
on("POST", "/accounts/:kind/test", (m) => {
  const a = S().accounts.find((x) => x.kind === m[1]);
  if (!a || !a.connected) return { ok: false, detail: "Not connected yet. Paste the key first." };
  a.lastCheckedAt = new Date().toISOString();
  if (a.status === "error") return { ok: false, detail: a.lastError ?? "The test call failed." };
  return { ok: true, detail: a.expiresAt ? `Works. Token expires ${new Date(a.expiresAt).toDateString()}.` : "Works. Test call succeeded." };
});
on("DELETE", "/accounts/:kind", (m) => {
  const a = S().accounts.find((x) => x.kind === m[1]) ?? notFound();
  Object.assign(a, { connected: false, status: "unset", expiresAt: null, lastError: null, displayName: "" });
  return { ok: true };
});

// sign-in buttons: the demo keeps which developer apps are saved, never a secret.
const demoApps = new Set<string>(["linkedin"]);
on("GET", "/oauth/info", (_m, _b, q) => {
  const origin = q.get("origin") ?? "";
  const base = origin.startsWith("https://") ? new URL(origin).origin : "https://your-server.your-tailnet.ts.net:8443";
  return {
    platforms: (["linkedin", "x", "instagram", "threads"] as const).map((platform) => ({ platform, ready: demoApps.has(platform), redirectUri: `${base}/api/oauth/${platform}/callback` })),
    baseProblem: "",
  };
});
on("PUT", "/oauth/:platform/app", (m, b) => {
  if (!demoApps.has(m[1]!) && !(b?.clientId ?? "").trim()) throw new ApiError(400, "Enter the app's client id.");
  if (m[1] !== "x" && !demoApps.has(m[1]!) && !(b?.clientSecret ?? "").trim()) throw new ApiError(400, "Enter the app's client secret.");
  demoApps.add(m[1]!);
  return { ok: true, redirectUri: `https://your-server.your-tailnet.ts.net:8443/api/oauth/${m[1]}/callback` };
});
on("DELETE", "/oauth/:platform/app", (m) => {
  demoApps.delete(m[1]!);
  return { ok: true };
});

// settings
on("GET", "/settings", () => S().settings);
on("PUT", "/settings/:key", (m, b) => {
  const key = m[1] as SettingsKey;
  if (!(key in S().settings)) throw new ApiError(400, `Unknown settings key ${key}`);
  if (key === "gates" && (b.publishApproval !== true || b.newsletterApproval !== true)) throw new ApiError(400, "Publish and newsletter approval cannot be turned off.");
  (S().settings as unknown as Record<string, unknown>)[key] = b;
  return S().settings as Settings;
});

// phone notifications: the demo has no service worker, so no device ever subscribes.
on("GET", "/push/devices", () => []);
on("GET", "/push/key", () => {
  throw new ApiError(404, "The demo sends no notifications.");
});

/** Demo website numbers: Search Console and Cloudflare on, Vercel connected with analytics on for one project. */
function website(days: number): WebsiteReport {
  const ymd = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: appTz(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
  const now = Date.now();
  const day = (i: number) => ymd(now - i * 86_400_000);
  const series = [];
  const zero = { visitors: 0, pageViews: 0, requests: 0, vercelViews: 0, vercelVisitors: 0, searchClicks: 0, searchImpressions: 0 };
  const current = { ...zero, searchCtr: 0, searchPosition: 0 };
  const previous = { ...zero, searchCtr: 0, searchPosition: 0 };
  for (let i = days * 2 - 1; i >= 0; i--) {
    const wave = Math.sin(i / 2.3) * 0.3 + 1 + (i < 4 ? 0.5 : 0);
    const growth = i < days ? 1.18 : 1;
    const r = {
      visitors: Math.round(140 * wave * growth + ((i * 37) % 30)),
      pageViews: Math.round(310 * wave * growth + ((i * 53) % 60)),
      requests: Math.round(4200 * wave + ((i * 71) % 400)),
      vercelViews: Math.round(18 * wave),
      vercelVisitors: Math.round(11 * wave),
      searchClicks: Math.round(22 * wave * growth + (i % 5)),
      searchImpressions: Math.round(640 * wave * growth + ((i * 29) % 90)),
    };
    const t = i < days ? current : previous;
    for (const k of Object.keys(zero) as (keyof typeof zero)[]) t[k] += r[k];
    if (i < days) series.push({ date: day(i), ...r });
  }
  current.searchCtr = current.searchClicks / current.searchImpressions;
  current.searchPosition = 11.4;
  previous.searchCtr = previous.searchClicks / previous.searchImpressions;
  previous.searchPosition = 13.1;
  const posts = S().posts;
  const q = (query: string, clicks: number, impressions: number, position: number) => ({ query, clicks, impressions, ctr: clicks / impressions, position });
  return {
    days,
    range: { start: day(days - 1), end: day(0), prevStart: day(days * 2 - 1), prevEnd: day(days) },
    generatedAt: new Date(now - 6 * 60_000).toISOString(),
    sources: {
      search_console: { connected: true, ok: true, detail: "Search data can be two or three days behind.", site: "sc-domain:example.com" },
      cloudflare: { connected: true, ok: true, detail: "Visitors are unique IP addresses, so bots are included.", zone: "example.com" },
      vercel: {
        connected: true,
        ok: true,
        detail: "Web Analytics is on for 1 of 9 projects.",
        projects: [
          { name: "blog", pageViews: current.vercelViews, visitors: current.vercelVisitors, on: true },
          { name: "docs-site", pageViews: 0, visitors: 0, on: false },
          { name: "playground", pageViews: 0, visitors: 0, on: false },
        ],
      },
    },
    current,
    previous,
    series,
    topQueries: [
      q("local llm agent benchmark", 96, 1840, 4.1),
      q("ai agents for a small business", 61, 2210, 6.8),
      q("home lab ai agents", 33, 760, 7.9),
      q("zapier vs custom automation", 19, 1320, 9.6),
      q("postroom demo", 17, 40, 1.0),
    ],
    topPages: [
      { page: "https://example.com/articles/ai-agents-small-business", path: "/articles/ai-agents-small-business", clicks: 142, impressions: 4100, position: 6.2, ...(posts[0] ? { postId: posts[0].id } : {}) },
      { page: "https://example.com/articles/local-llm-agent-benchmark", path: "/articles/local-llm-agent-benchmark", clicks: 104, impressions: 2650, position: 4.4 },
      { page: "https://example.com/", path: "/", clicks: 38, impressions: 310, position: 2.1 },
    ],
    opportunities: [q("zapier vs custom automation", 19, 1320, 9.6), q("best ai agent framework 2026", 4, 980, 12.3), q("local llm on a home server", 2, 410, 14.8)],
  };
}

// insight
on("GET", "/website", (_m, _b, q) => website(Number(q.get("days") ?? 28)));
on("GET", "/analytics", (_m, _b, q) => analytics(Number(q.get("days") ?? 30)));
on("GET", "/activity", (_m, _b, q) => {
  const level = q.get("level");
  const limit = Number(q.get("limit") ?? 100);
  return { items: S().events.filter((e) => !level || e.level === level).slice(0, limit) };
});
on("GET", "/usage", (_m, _b, q) => sampleUsage(Number(q.get("days") ?? 30)));

// control
on("POST", "/control/run/:job", (m) => {
  event(`run.${m[1]}`, null, null, { manual: true });
  return { ok: true };
});
on("POST", "/control/pause", (_m, b) => {
  S().settings.runtime.paused = Boolean(b?.paused);
  event(b?.paused ? "runtime.paused" : "runtime.resumed", null, null);
  return { ok: true };
});
on("POST", "/control/kill-switch", (_m, b) => {
  S().settings.platforms.killSwitch = Boolean(b?.on);
  event(b?.on ? "kill_switch.on" : "kill_switch.off", null, null, null, b?.on ? "warn" : "info");
  return { ok: true };
});

/** A short stand-in for the server's Front page email, so the demo preview looks like the real one. */
function newsletterHtml(n: Newsletter, issueNo: number): string {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const name = S().settings.newsletter.name || "The weekly issue";
  const week = new Date(n.weekStart).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const [intro = "", ...rest] = n.bodyMd.split(/\n(?=## )/);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(n.subject)}</title>
<style>body{margin:0;background:#F2F1EC;font-family:"Inter Tight",Helvetica,Arial,sans-serif;color:#0C0C11}
.wrap{max-width:600px;margin:0 auto;padding:24px 16px}.top{display:flex;justify-content:space-between;font-size:12px;color:#55555f;padding:0 4px 10px}
.mast{background:#2340FF;color:#fff;border-radius:28px;padding:22px 26px}.meta{display:flex;justify-content:space-between;font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:.85}
.name{font-family:Archivo,Helvetica,Arial,sans-serif;font-weight:900;font-size:46px;line-height:.95;text-transform:uppercase;margin:14px 0 12px;letter-spacing:-1px}
.tag{display:inline-block;background:#E4FF3B;color:#0C0C11;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:700}
.panel{background:#fff;border-radius:28px;padding:26px 26px 20px;margin-top:10px}h1{font-family:Archivo,Helvetica,Arial,sans-serif;font-size:30px;line-height:1.05;margin:0 0 14px}
.intro{border-left:4px solid #E4FF3B;padding-left:12px}h2{font-family:Archivo,Helvetica,Arial,sans-serif;font-size:20px;margin:26px 0 6px}a{color:#2340FF}p,li{font-size:15px;line-height:1.6}
.foot{font-size:12px;color:#55555f;text-align:center;margin-top:16px}</style></head>
<body><span style="display:none">${esc(n.preheader)}</span><div class="wrap"><div class="top"><span>@alex</span><a href="#">View in your browser</a></div>
<div class="mast"><div class="meta"><span>Week of ${week}</span><span>No. ${issueNo}</span></div><div class="name">${esc(name)}</div><span class="tag">This week's issue</span></div>
<div class="panel"><h1>${esc(n.subject || "Untitled issue")}</h1><div class="intro">${renderMarkdown(intro)}</div>${renderMarkdown(rest.join("\n"))}
<p>${esc(S().settings.newsletter.signoff)}</p></div><div class="foot"><a href="#">Choose your lists</a> &middot; <a href="#">Unsubscribe</a></div></div></body></html>`;
}

export async function mockRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  await wait(method === "GET" ? 120 : 250);
  const [p, q = ""] = path.split("?");
  for (const [m, re, h] of routes) {
    if (m !== method) continue;
    const match = (p ?? "").match(re);
    if (match) {
      const out = h(match, body === undefined ? undefined : JSON.parse(JSON.stringify(body)), new URLSearchParams(q));
      return JSON.parse(JSON.stringify(out)) as T;
    }
  }
  throw new ApiError(404, `Demo API has no route for ${method} ${p}`);
}

/** For tests: reset the in-memory data. */
export function resetMock() {
  state = null;
}

