/**
 * Contract test between the server and the web app (web/src/api/client.ts and web/src/api/types.ts).
 *
 * Boots the real Fastify app in-process against the test database, seeds a realistic day, then calls
 * every endpoint the web calls, in the way the web calls it, and checks each response with a zod schema
 * written from web/src/api/types.ts. Approval, picking, scheduling and retries run for real (they only
 * touch the database and the job queue). Only work that would leave the machine or call a model is mocked:
 * AI edits, image rendering, account checks, newsletter drafting, source fetching and Telegram.
 *
 * When a web type changes, change the matching schema here (and the other way round).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

vi.mock("../pipeline/edit.js", () => ({ editPost: vi.fn(async () => undefined) }));
vi.mock("../pipeline/metrics.js", () => ({ checkAccounts: vi.fn(async () => undefined), pullMetrics: vi.fn(async () => ({ updated: 0 })) }));
vi.mock("../pipeline/newsletter.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../pipeline/newsletter.js")>();
  return { ...real, draftNewsletter: vi.fn(async () => null) };
});
vi.mock("../pipeline/ingest/index.js", () => ({
  fetchSourceItems: vi.fn(async () => [{ title: "A new local model", url: "https://example.com/a", summary: "", canonicalUrl: "https://example.com/a" }]),
}));
vi.mock("../jobs/workers.js", () => ({ registerSchedules: vi.fn(async () => undefined) }));
vi.mock("../telegram/messages.js", () => ({ sendNewsletterReview: vi.fn(async () => undefined) }));
vi.mock("../images/index.js", async () => {
  const { getDb, schema } = await import("../db/client.js");
  const { and, eq } = await import("drizzle-orm");
  return {
    regenerateImages: vi.fn(async () => ({ made: 2, errors: [] as string[] })),
    hasArt: vi.fn(async () => true),
    // Same contract as the real one, without rendering templates.
    selectBackground: vi.fn(async (assetId: number) => {
      const [a] = await getDb().select().from(schema.assets).where(eq(schema.assets.id, assetId));
      await getDb().update(schema.assets).set({ selected: false }).where(and(eq(schema.assets.postId, a!.postId), eq(schema.assets.kind, a!.kind)));
      await getDb().update(schema.assets).set({ selected: true }).where(eq(schema.assets.id, assetId));
      return a!.postId;
    }),
    mediaPath: (rel: string) => `/tmp/postroom-test-media-l/${rel}`,
  };
});

import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "../db/client.js";
import { setConfigForTests } from "../config.js";
import { testEnqueued } from "../jobs/queue.js";
import { NEWSLETTER_SENDING } from "../pipeline/publish.js";
import { saveAccount } from "../lib/accounts.js";
import { resetLoginLimiter } from "./auth.js";
import { buildServer } from "./server.js";
import { setPushTransport } from "../push/send.js";
import { createECDH, randomBytes } from "node:crypto";

const PASSWORD = "contract test password";
const H = { "x-postroom": "1" };

// ------------------------------------------------------------------ schemas from web/src/api/types.ts

const iso = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "ISO date");
const isoN = iso.nullable();
const platform = z.enum(["blog", "linkedin", "x", "threads", "instagram"]);
const postStatus = z.enum(["drafting", "draft", "in_review", "approved", "scheduled", "publishing", "published", "partially_published", "failed", "skipped"]);
const pubStatus = z.enum(["pending", "publishing", "published", "failed", "unknown"]);
const ok = z.object({ ok: z.boolean() });

const Source = z.object({
  id: z.number(),
  kind: z.enum(["rss", "reddit", "hn", "newsapi", "email", "github", "manual"]),
  name: z.string(),
  url: z.string(),
  config: z.record(z.string(), z.unknown()),
  weight: z.number(),
  enabled: z.boolean(),
  lastFetchedAt: isoN,
  lastError: z.string().nullable(),
  consecutiveFailures: z.number(),
  createdAt: iso,
});

const Story = z.object({
  id: z.number(),
  title: z.string(),
  summary: z.string(),
  score: z.number().nullable(),
  scoreReason: z.string().nullable(),
  angle: z.string().nullable(),
  status: z.enum(["new", "shortlisted", "picked", "skipped", "drafted", "published", "archived"]),
  topicTags: z.array(z.string()),
  sourceCount: z.number(),
  firstSeenAt: iso,
  scoredAt: isoN,
  pickedAt: isoN,
  highlights: z.array(z.string()),
  imageUrl: z.string().nullable(),
});

const Item = z.object({
  id: z.number(),
  sourceId: z.number().nullable(),
  url: z.string(),
  canonicalUrl: z.string(),
  title: z.string(),
  summary: z.string(),
  author: z.string().nullable(),
  publishedAt: isoN,
  sourceScore: z.number().nullable(),
  storyId: z.number().nullable(),
  createdAt: iso,
  sourceName: z.string().nullable().optional(),
});

const Quality = z.object({ overall: z.number(), checks: z.array(z.object({ name: z.string(), score: z.number(), notes: z.array(z.string()) })), hardFailures: z.array(z.string()) });

const Post = z.object({
  id: z.number(),
  storyId: z.number().nullable(),
  kind: z.enum(["article", "social_only"]),
  seed: z.string().nullable(),
  angle: z.string().nullable(),
  title: z.string(),
  slug: z.string(),
  bodyMd: z.string(),
  seoDescription: z.string(),
  tags: z.array(z.string()),
  status: postStatus,
  quality: Quality.nullable(),
  version: z.number(),
  error: z.string().nullable(),
  createdAt: iso,
  updatedAt: iso,
});

const Metrics = z.object({
  impressions: z.number().nullable(),
  likes: z.number().nullable(),
  comments: z.number().nullable(),
  reposts: z.number().nullable(),
  clicks: z.number().nullable(),
  capturedAt: iso.optional(),
});

const PubSummary = z.object({
  id: z.number(),
  postId: z.number(),
  variantId: z.number(),
  postTitle: z.string(),
  platform,
  status: pubStatus,
  runAt: isoN,
  externalId: z.string().nullable(),
  url: z.string().nullable(),
  error: z.string().nullable(),
  dryRun: z.boolean(),
  attempts: z.number(),
  publishedAt: isoN,
  createdAt: iso,
  idempotencyKey: z.string().optional(),
  contentHash: z.string().optional(),
  metrics: Metrics.nullable().optional(),
  reason: z.enum(["content_changed", "no_approval", "blog_not_out"]).nullable().optional(),
  /** GET /posts/:id only: a pending row whose approved content no longer matches the post. */
  stale: z.boolean().optional(),
});

const PostSummary = Post.omit({ bodyMd: true }).extend({
  platforms: z.array(platform),
  publications: z.array(PubSummary).optional(),
  progress: z.object({ done: z.number(), total: z.number(), current: z.string().nullable() }).nullable(),
});

const StepState = z.enum(["pending", "active", "done", "failed", "skipped"]);
const Progress = z.object({
  status: z.string(),
  steps: z.array(
    z.object({ key: z.string(), label: z.string(), state: StepState, detail: z.string().nullable(), startedAt: z.string().nullable(), endedAt: z.string().nullable() }),
  ),
  typicalMs: z.record(z.string(), z.number()),
  now: z.string(),
});

const Variant = z.object({
  id: z.number(),
  postId: z.number(),
  platform,
  body: z.string(),
  extras: z.object({
    firstComment: z.string().optional(),
    thread: z.array(z.string()).optional(),
    carousel: z.array(z.object({ heading: z.string(), body: z.string() })).optional(),
    hashtags: z.array(z.string()).optional(),
  }),
  enabled: z.boolean(),
  version: z.number(),
  updatedAt: iso,
});

const Asset = z.object({
  id: z.number(),
  postId: z.number(),
  kind: z.enum(["background_wide", "background_tall", "banner", "og", "linkedin", "x", "portrait", "carousel"]),
  position: z.number(),
  path: z.string(),
  mime: z.string(),
  width: z.number(),
  height: z.number(),
  sha256: z.string(),
  prompt: z.string().nullable(),
  provider: z.string().nullable(),
  publicUrl: z.string().nullable(),
  selected: z.boolean(),
  createdAt: iso,
});

const Research = z.object({
  id: z.number(),
  storyId: z.number().nullable(),
  postId: z.number().nullable(),
  brief: z.string(),
  notes: z.string(),
  facts: z.array(z.object({ claim: z.string(), sourceUrl: z.string(), quote: z.string().optional() })),
  sources: z.array(z.object({ url: z.string(), title: z.string().optional() })),
  createdAt: iso,
});

const Approval = z.object({
  id: z.number(),
  postId: z.number(),
  platform: platform.nullable(),
  contentHash: z.string(),
  approvedVia: z.enum(["telegram", "web"]),
  approvedAt: iso,
  revokedAt: isoN,
});

const PostDetail = Post.extend({
  variants: z.array(Variant),
  assets: z.array(Asset),
  research: Research.nullable(),
  approvals: z.array(Approval),
  publications: z.array(PubSummary.extend({ stale: z.boolean() })),
  quality: Quality.nullable(),
  imagesRun: z.object({ working: z.boolean(), startedAt: z.string(), finishedAt: z.string().optional(), made: z.number().optional(), error: z.string().optional() }).nullable(),
});

const Newsletter = z.object({
  id: z.number(),
  weekStart: z.string(),
  subject: z.string(),
  preheader: z.string(),
  bodyMd: z.string(),
  status: z.enum(["drafting", "draft", "approved", "sent", "failed", "skipped"]),
  contentHash: z.string().nullable(),
  externalId: z.string().nullable(),
  error: z.string().nullable(),
  approvedAt: isoN,
  sentAt: isoN,
  createdAt: iso,
});

const PublicAccount = z
  .object({
    kind: z.string(),
    displayName: z.string(),
    connected: z.boolean(),
    meta: z.record(z.string(), z.unknown()),
    expiresAt: isoN,
    status: z.enum(["unset", "ok", "expiring", "expired", "error"]),
    lastCheckedAt: isoN,
    lastError: z.string().nullable(),
    renews: z.boolean(),
  })
  .strict(); // never anything secret

const EventRow = z.object({
  id: z.number(),
  at: iso,
  actor: z.enum(["system", "telegram", "web"]),
  type: z.string(),
  entity: z.string().nullable(),
  entityId: z.number().nullable(),
  data: z.unknown(),
  level: z.enum(["info", "warn", "error"]),
});

const QueueHealth = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running"), ready: z.number(), active: z.number(), deferred: z.number(), failed: z.number() }),
  z.object({ state: z.literal("off") }),
  z.object({ state: z.literal("error"), detail: z.string() }),
]);

const Dashboard = z.object({
  today: z.object({ shortlist: z.array(Story), inReview: z.array(PostSummary), scheduled: z.array(PubSummary), newToday: z.number().int(), outThisWeek: z.number().int(), views30d: z.number().int() }),
  health: z.object({ queue: QueueHealth, bot: z.enum(["off", "starting", "running", "error"]), dryRun: z.boolean(), killSwitch: z.boolean(), paused: z.boolean() }),
  spend: z.object({ day: z.number(), month: z.number(), dailyBudget: z.number(), monthlyBudget: z.number() }),
});

const Analytics = z.object({
  byPlatform: z.array(
    z.object({ platform: z.string(), posts: z.number(), impressions: z.number(), likes: z.number(), comments: z.number(), reposts: z.number(), clicks: z.number() }),
  ),
  topPosts: z.array(
    z.object({
      postId: z.number(),
      title: z.string(),
      slug: z.string().optional(),
      impressions: z.number(),
      likes: z.number(),
      comments: z.number(),
      reposts: z.number(),
      clicks: z.number(),
      engagement: z.number().optional(),
      publishedAt: z.union([iso, z.date()]).nullable(),
    }),
  ),
  series: z.array(
    z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      publications: z.number().optional(),
      impressions: z.number(),
      likes: z.number(),
      comments: z.number(),
      reposts: z.number(),
      clicks: z.number(),
      engagement: z.number().optional(),
    }),
  ),
});

const Usage = z.object({
  byDay: z.array(z.object({ day: z.string(), costUsd: z.number() })),
  byPurpose: z.array(z.object({ purpose: z.string(), costUsd: z.number(), calls: z.number(), models: z.array(z.string()).optional() })),
  total: z.object({ costUsd: z.number(), inputTokens: z.number(), outputTokens: z.number(), images: z.number(), calls: z.number() }),
});

const SettingsShape = z.object({
  profile: z.object({ name: z.string(), oneLiner: z.string(), audience: z.string(), topics: z.array(z.unknown()), avoid: z.array(z.string()), voiceRules: z.array(z.string()), bannedPhrases: z.array(z.string()), ownProjects: z.array(z.string()) }),
  gates: z.object({ pick: z.enum(["auto", "manual"]), pickAutoConfirmMinutes: z.number(), draftReview: z.boolean(), publishApproval: z.literal(true), newsletterApproval: z.literal(true) }),
  schedule: z.object({ ingestCron: z.string(), shortlistCron: z.string(), newsletterCron: z.string(), shortlistSize: z.number(), minScoreToShortlist: z.number(), slots: z.record(z.string(), z.array(z.string())) }),
  platforms: z.object({ enabled: z.record(z.string(), z.boolean()), live: z.record(z.string(), z.boolean()), killSwitch: z.boolean() }),
  models: z.object({ fast: z.object({ provider: z.string(), model: z.string() }), writer: z.object({ provider: z.string(), model: z.string() }), flagship: z.object({ provider: z.string(), model: z.string() }), embeddings: z.object({ provider: z.string(), model: z.string() }), image: z.object({ provider: z.string(), model: z.string() }), search: z.object({ provider: z.string() }) }),
  budgets: z.object({ dailyUsd: z.number(), monthlyUsd: z.number() }),
  brand: z.object({ background: z.string(), foreground: z.string(), accent: z.string(), muted: z.string(), fontFamily: z.string(), handle: z.string(), imageStyle: z.string(), imageNever: z.array(z.string()) }),
  blog: z.object({ siteUrl: z.string(), repo: z.string(), branch: z.string(), articlePathTemplate: z.string(), imagePathTemplate: z.string(), articleUrlTemplate: z.string(), imageUrlTemplate: z.string(), frontmatterTemplate: z.string(), waitForLiveMinutes: z.number() }),
  newsletter: z.object({ enabled: z.boolean(), listIds: z.array(z.number()), fromEmail: z.string(), name: z.string() }),
  writing: z.object({ draftTier: z.enum(["fast", "writer", "flagship"]), criticTier: z.enum(["fast", "writer", "flagship"]), readInstagram: z.boolean(), art: z.enum(["approve", "tap", "draft"]) }),
  runtime: z.object({ paused: z.boolean() }),
  notifications: z.object({ quietHours: z.object({ enabled: z.boolean(), start: z.string(), end: z.string() }), urgentDuringQuiet: z.boolean() }),
});

const PushDevice = z.object({
  id: z.number(),
  deviceName: z.string(),
  userAgent: z.string(),
  service: z.string(),
  prefs: z.record(z.string(), z.boolean()),
  createdAt: iso,
  lastSentAt: isoN,
  lastError: z.string().nullable(),
  failures: z.number(),
});

// ------------------------------------------------------------------ harness

let app: FastifyInstance;
let cookie = "";

type Call = { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string; body?: unknown };

/** Call the API the way web/src/api/client.ts does: JSON, the session cookie, x-postroom on writes. */
async function call(c: Call, expectStatus = 200) {
  const headers: Record<string, string> = { accept: "application/json", cookie };
  if (c.method !== "GET") Object.assign(headers, H);
  if (c.body !== undefined) headers["content-type"] = "application/json";
  const res = await app.inject({ method: c.method, url: `/api${c.url}`, headers, ...(c.body !== undefined ? { payload: JSON.stringify(c.body) } : {}) });
  expect(res.statusCode, `${c.method} ${c.url}: ${res.body.slice(0, 300)}`).toBe(expectStatus);
  return res.body ? (JSON.parse(res.body) as unknown) : undefined;
}

function shape<T extends z.ZodType>(schema: T, value: unknown, label: string): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) throw new Error(`${label} does not match the web type:\n${r.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  return r.data;
}

const at = (ms: number) => new Date(Date.now() + ms);

async function seed() {
  const db = getDb();
  const [src] = await db.insert(schema.sources).values({ kind: "rss", name: "Example Blog", url: "https://blog.example.com/feed.xml" }).returning();
  const [s1] = await db
    .insert(schema.stories)
    .values({ title: "Small models catch up", summary: "Local models are close.", score: 84, scoreReason: "Self-hosted AI", angle: "What I run at home", status: "shortlisted", topicTags: ["local"], sourceCount: 2 })
    .returning();
  const [s2] = await db.insert(schema.stories).values({ title: "Another story", summary: "", score: 61, status: "shortlisted" }).returning();
  await db.insert(schema.items).values([
    { sourceId: src!.id, url: "https://example.com/1", canonicalUrl: "https://example.com/1", title: "One", storyId: s1!.id, publishedAt: at(-3_600_000) },
    { sourceId: null, url: "https://example.com/2", canonicalUrl: "https://example.com/2", title: "Two", storyId: s1!.id },
  ]);

  // A post in review with every platform, research, images and a quality report.
  const quality = { overall: 86, checks: [{ name: "facts", score: 90, notes: [] }], hardFailures: [] };
  const [post] = await db
    .insert(schema.posts)
    .values({ storyId: s1!.id, title: "Running agents at home", slug: "running-agents-at-home", bodyMd: "# Hello\n\nBody text.", seoDescription: "How I run agents.", tags: ["agents"], status: "in_review", quality })
    .returning();
  const vals = (["blog", "linkedin", "x", "threads", "instagram"] as const).map((p) => ({ postId: post!.id, platform: p, body: `${p} copy {url}`, enabled: p !== "instagram" }));
  const variants = await db.insert(schema.variants).values(vals).returning();
  await db.insert(schema.research).values({ storyId: s1!.id, postId: post!.id, brief: "b", notes: "n", facts: [{ claim: "c", sourceUrl: "https://example.com/1" }], sources: [{ url: "https://example.com/1" }] });
  const [bgOld, bgNew] = await db
    .insert(schema.assets)
    .values([
      { postId: post!.id, kind: "background_wide", path: "p/bg-old.png", width: 1536, height: 1024, sha256: "a", selected: false },
      { postId: post!.id, kind: "background_wide", path: "p/bg-new.png", width: 1536, height: 1024, sha256: "b", selected: true },
      { postId: post!.id, kind: "banner", path: "p/banner.png", width: 1920, height: 1080, sha256: "c", selected: true },
    ])
    .returning();

  // A post being drafted, and a published one with metrics.
  const [drafting] = await db.insert(schema.posts).values({ seed: "My homelab backups", status: "drafting" }).returning();
  const [done] = await db.insert(schema.posts).values({ title: "Shipped last week", slug: "shipped", status: "published" }).returning();
  const [doneVar] = await db.insert(schema.variants).values({ postId: done!.id, platform: "linkedin", body: "x" }).returning();
  const [pubDone] = await db
    .insert(schema.publications)
    .values({ postId: done!.id, variantId: doneVar!.id, platform: "linkedin", idempotencyKey: "k-done", contentHash: "h", status: "published", dryRun: true, url: "https://example.com/li", publishedAt: at(-86_400_000), attempts: 1 })
    .returning();
  await db.insert(schema.metrics).values([
    { publicationId: pubDone!.id, impressions: 100, likes: 3, comments: 1, reposts: 0, clicks: 2, capturedAt: at(-80_000_000) },
    { publicationId: pubDone!.id, impressions: 250, likes: 9, comments: 2, reposts: 1, clicks: 5, capturedAt: at(-3_600_000) },
  ]);
  const [pubUnknown] = await db
    .insert(schema.publications)
    .values({ postId: done!.id, variantId: doneVar!.id, platform: "linkedin", idempotencyKey: "k-unknown", contentHash: "h2", status: "unknown", error: "timeout", attempts: 1 })
    .returning();
  await db.insert(schema.usage).values([
    { provider: "anthropic", model: "claude-sonnet-5-5", purpose: "draft", inputTokens: 1000, outputTokens: 400, costUsd: 0.12 },
    { provider: "anthropic", model: "claude-haiku-5-5", purpose: "score", inputTokens: 300, outputTokens: 20, costUsd: 0.01 },
    { provider: "anthropic", model: "claude-sonnet-5-5", purpose: "draft", inputTokens: 800, outputTokens: 300, costUsd: 0.1 },
  ]);
  const [nl] = await db.insert(schema.newsletters).values({ weekStart: "2026-12-14", subject: "The week", preheader: "p", bodyMd: "Hi", status: "draft" }).returning();
  await saveAccount("linkedin", { secret: { accessToken: "secret-token-value" }, meta: { personUrn: "urn:li:person:x" } });
  return { src: src!, s1: s1!, s2: s2!, post: post!, variants, bgOld: bgOld!, bgNew: bgNew!, drafting: drafting!, done: done!, pubUnknown: pubUnknown!, nl: nl! };
}

// ------------------------------------------------------------------ tests

describe("web contract", () => {
  beforeAll(async () => {
    await resetTestDb();
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media-l", ADMIN_PASSWORD: PASSWORD });
    // Nothing in here may reach the network.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network blocked in tests");
      }),
    );
    app = await buildServer({ webDist: null });
  });
  beforeEach(async () => {
    await resetTestDb();
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media-l", ADMIN_PASSWORD: PASSWORD });
    resetLoginLimiter();
    testEnqueued.length = 0;
    cookie = "";
    const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { password: PASSWORD } });
    expect(res.statusCode).toBe(200);
    cookie = `postroom_session=${res.cookies.find((c) => c.name === "postroom_session")!.value}`;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await app.close();
    await closeDb();
  });

  it("auth: me, login and logout", async () => {
    shape(z.object({ authenticated: z.literal(true) }), await call({ method: "GET", url: "/auth/me" }), "GET /auth/me");
    shape(ok, await call({ method: "POST", url: "/auth/logout" }), "POST /auth/logout");
    cookie = "";
    shape(z.object({ authenticated: z.literal(false) }), await call({ method: "GET", url: "/auth/me" }), "GET /auth/me (out)");
    await call({ method: "GET", url: "/dashboard" }, 401);
  });

  it("dashboard: desk includes drafts, health has the server shapes", async () => {
    const s = await seed();
    const d = shape(Dashboard, await call({ method: "GET", url: "/dashboard" }), "GET /dashboard");
    expect(d.today.shortlist.map((x) => x.id)).toEqual([s.s1.id, s.s2.id]);
    expect(d.today.inReview.map((p) => p.id)).toEqual([s.post.id, s.drafting.id]);
    expect(d.today.inReview[0]!.platforms).toEqual(["blog", "linkedin", "x", "threads"]);
    expect(d.today.inReview[0]!.quality?.overall).toBe(86);
    expect(d.health).toMatchObject({ queue: { state: "off" }, bot: "off", dryRun: true, killSwitch: false, paused: false });
    expect(d.spend.day).toBeCloseTo(0.23, 5);
    // Test runs don't count; a real one counts once, with its latest views.
    expect(d.today).toMatchObject({ outThisWeek: 0, views30d: 0 });
    await getDb().update(schema.publications).set({ dryRun: false }).where(eq(schema.publications.idempotencyKey, "k-done"));
    const real = shape(Dashboard, await call({ method: "GET", url: "/dashboard" }), "GET /dashboard real");
    expect(real.today).toMatchObject({ outThisWeek: 1, views30d: 250 });
  });

  it("stories: list, filter, detail with items, pick and skip", async () => {
    const s = await seed();
    const page = shape(z.object({ items: z.array(Story), total: z.number() }), await call({ method: "GET", url: "/stories?status=shortlisted&q=models&limit=30" }), "GET /stories");
    expect(page.items.map((x) => x.id)).toEqual([s.s1.id]);
    expect(page.total).toBe(1);
    const detail = shape(Story.extend({ items: z.array(Item) }), await call({ method: "GET", url: `/stories/${s.s1.id}` }), "GET /stories/:id");
    expect(detail.items.map((i) => i.sourceName).sort()).toEqual(["Example Blog", null].sort());
    const picked = shape(z.object({ postId: z.number() }), await call({ method: "POST", url: `/stories/${s.s2.id}/pick` }), "POST /stories/:id/pick");
    expect(testEnqueued.some((j) => j.name === "research.story" && (j.data as { postId: number }).postId === picked.postId)).toBe(true);
    shape(ok, await call({ method: "POST", url: `/stories/${s.s1.id}/skip` }), "POST /stories/:id/skip");
  });

  it("posts: create, list (one or several statuses), detail", async () => {
    const s = await seed();
    shape(z.object({ postId: z.number() }), await call({ method: "POST", url: "/posts", body: { seed: "https://example.com/new" } }), "POST /posts");
    const one = shape(z.object({ items: z.array(PostSummary), total: z.number() }), await call({ method: "GET", url: "/posts?status=published&limit=100" }), "GET /posts");
    expect(one.items.map((p) => p.id)).toEqual([s.done.id]);
    const pubs = one.items[0]!.publications!;
    expect(pubs.map((p) => p.status).sort()).toEqual(["published", "unknown"]);
    expect(pubs.find((p) => p.status === "published")!.metrics).toMatchObject({ impressions: 250, likes: 9 });
    const many = shape(z.object({ items: z.array(PostSummary), total: z.number() }), await call({ method: "GET", url: "/posts?status=published,partially_published" }), "GET /posts several");
    expect(many.total).toBe(1);
    await call({ method: "GET", url: "/posts?status=published,bogus" }, 400);

    const d = shape(PostDetail, await call({ method: "GET", url: `/posts/${s.post.id}` }), "GET /posts/:id");
    expect(d.variants).toHaveLength(5);
    expect(d.research?.facts).toHaveLength(1);
    expect(d).not.toHaveProperty("reviewMessageIds");

    const pr = shape(Progress, await call({ method: "GET", url: `/posts/${s.post.id}/progress` }), "GET /posts/:id/progress");
    expect(pr.typicalMs.draft).toBeGreaterThan(0);
    await call({ method: "GET", url: "/posts/999999/progress" }, 404);
  });

  it("post editing: patch with slug, variant, AI edit, images, asset choice", async () => {
    const s = await seed();
    const p = shape(Post, await call({ method: "PATCH", url: `/posts/${s.post.id}`, body: { title: "New title", seoDescription: "d", tags: ["a"], bodyMd: "New body" } }), "PATCH /posts/:id");
    expect(p).toMatchObject({ title: "New title", version: 2 });
    const slugged = shape(Post, await call({ method: "PATCH", url: `/posts/${s.post.id}`, body: { slug: "Agents At Home!" } }), "PATCH slug");
    expect(slugged.slug).toBe("agents-at-home");
    await call({ method: "PATCH", url: `/posts/${s.post.id}`, body: { slug: "!!!" } }, 400);

    const v = shape(Variant, await call({ method: "PATCH", url: `/posts/${s.post.id}/variants/x`, body: { body: "New X", extras: { thread: ["two"] } } }), "PATCH variant");
    expect(v).toMatchObject({ body: "New X", extras: { thread: ["two"] } });
    shape(Variant, await call({ method: "PATCH", url: `/posts/${s.post.id}/variants/instagram`, body: { enabled: true } }), "PATCH variant enabled");
    shape(ok, await call({ method: "POST", url: `/posts/${s.post.id}/edit`, body: { target: "linkedin", instruction: "shorter" } }), "POST edit");
    shape(ok, await call({ method: "POST", url: `/posts/${s.post.id}/images/regenerate`, body: {} }), "POST regenerate");
    shape(ok, await call({ method: "POST", url: `/posts/${s.post.id}/images/regenerate`, body: { prompt: "a rack" } }), "POST regenerate prompt");
    await vi.waitFor(async () => {
      const d = shape(PostDetail, await call({ method: "GET", url: `/posts/${s.post.id}` }), "GET with images run");
      expect(d.imagesRun).toMatchObject({ working: false, made: 2 });
    });

    // Choosing the older background makes it the only selected one (as the web picker expects).
    const a = shape(Asset, await call({ method: "PATCH", url: `/assets/${s.bgOld.id}`, body: { selected: true } }), "PATCH asset");
    expect(a.selected).toBe(true);
    const after = shape(PostDetail, await call({ method: "GET", url: `/posts/${s.post.id}` }), "GET after asset");
    expect(after.assets.filter((x) => x.kind === "background_wide" && x.selected).map((x) => x.id)).toEqual([s.bgOld.id]);
  });

  it("approve, reschedule one platform, revoke, skip", async () => {
    const s = await seed();
    const when = at(2 * 3_600_000).toISOString();
    const r = shape(
      z.object({ scheduled: z.array(z.object({ platform, runAt: iso })) }),
      await call({ method: "POST", url: `/posts/${s.post.id}/approve`, body: { platforms: ["blog", "linkedin"], at: when } }),
      "POST approve",
    );
    expect(r.scheduled.map((x) => x.platform)).toEqual(["blog", "linkedin"]);
    expect(new Date(r.scheduled[0]!.runAt).toISOString()).toBe(when);

    // Default approve (no body fields) picks every enabled platform at its slot.
    const q = shape(z.object({ items: z.array(PubSummary) }), await call({ method: "GET", url: "/queue" }), "GET /queue");
    const li = q.items.find((p) => p.postId === s.post.id && p.platform === "linkedin" && p.status === "pending")!;
    expect(li.postTitle).toBe("Running agents at home");

    const later = at(5 * 3_600_000).toISOString();
    const moved = shape(z.object({ ok: z.literal(true), runAt: iso }), await call({ method: "POST", url: `/publications/${li.id}/reschedule`, body: { at: later } }), "POST reschedule");
    expect(new Date(moved.runAt).toISOString()).toBe(later);
    const d = shape(PostDetail, await call({ method: "GET", url: `/posts/${s.post.id}` }), "GET after reschedule");
    expect(d.approvals.filter((x) => !x.revokedAt)).toHaveLength(2); // moving does not void the approval
    expect(d.publications.find((p) => p.id === li.id)!.runAt).toBe(later);
    expect(d.publications.every((p) => p.stale === false)).toBe(true);
    // A queued row whose content changed since it was approved reads as stale (the panel offers it again).
    await getDb().update(schema.publications).set({ contentHash: "old" }).where(eq(schema.publications.id, li.id));
    const drifted = shape(PostDetail, await call({ method: "GET", url: `/posts/${s.post.id}` }), "GET with a stale row");
    expect(drifted.publications.filter((p) => p.stale).map((p) => p.id)).toEqual([li.id]);
    await call({ method: "POST", url: `/publications/${li.id}/reschedule`, body: { at: "2020-01-01T00:00:00Z" } }, 400);

    shape(ok, await call({ method: "POST", url: `/posts/${s.post.id}/revoke` }), "POST revoke");
    await call({ method: "POST", url: `/publications/${li.id}/reschedule`, body: { at: later } }, 409);
    shape(ok, await call({ method: "POST", url: `/posts/${s.post.id}/skip` }), "POST skip");
    const skipped = shape(PostDetail, await call({ method: "GET", url: `/posts/${s.post.id}` }), "GET skipped");
    expect(skipped.status).toBe("skipped");
  });

  it("queue: retry needs confirm for unknown, mark as live, metrics attached", async () => {
    const s = await seed();
    const q = shape(z.object({ items: z.array(PubSummary) }), await call({ method: "GET", url: "/queue" }), "GET /queue");
    expect(q.items.find((p) => p.status === "published")!.metrics?.impressions).toBe(250);
    const res = (await call({ method: "POST", url: `/publications/${s.pubUnknown.id}/retry`, body: {} }, 409)) as { error: string; needsConfirm?: boolean };
    expect(res.needsConfirm).toBe(true);
    shape(ok, await call({ method: "POST", url: `/publications/${s.pubUnknown.id}/mark-published`, body: { url: "https://example.com/live" } }), "POST mark-published");
    const after = shape(z.object({ items: z.array(PubSummary) }), await call({ method: "GET", url: "/queue" }), "GET /queue after");
    expect(after.items.find((p) => p.id === s.pubUnknown.id)).toMatchObject({ status: "published", url: "https://example.com/live" });
  });

  it("sources: list, create, patch, test, delete", async () => {
    const s = await seed();
    shape(z.array(Source), await call({ method: "GET", url: "/sources" }), "GET /sources");
    const created = shape(Source, await call({ method: "POST", url: "/sources", body: { kind: "rss", name: "Feed", url: "https://example.com/feed" } }), "POST /sources");
    shape(Source, await call({ method: "PATCH", url: `/sources/${created.id}`, body: { weight: 1.5 } }), "PATCH weight");
    shape(Source, await call({ method: "PATCH", url: `/sources/${created.id}`, body: { enabled: false } }), "PATCH enabled");
    shape(z.object({ items: z.array(z.object({ title: z.string(), url: z.string() })) }), await call({ method: "POST", url: `/sources/${s.src.id}/test` }), "POST test");
    shape(ok, await call({ method: "DELETE", url: `/sources/${created.id}` }), "DELETE source");
  });

  it("newsletter: list, detail with html, patch, approve, draft", async () => {
    const s = await seed();
    shape(z.array(Newsletter), await call({ method: "GET", url: "/newsletters" }), "GET /newsletters");
    const d = shape(Newsletter.extend({ html: z.string() }), await call({ method: "GET", url: `/newsletters/${s.nl.id}` }), "GET newsletter");
    expect(d.html).toContain("The week");
    shape(Newsletter, await call({ method: "PATCH", url: `/newsletters/${s.nl.id}`, body: { subject: "Better subject" } }), "PATCH newsletter");
    shape(ok, await call({ method: "POST", url: `/newsletters/${s.nl.id}/approve` }), "POST approve newsletter");
    shape(z.object({ id: z.number().nullable() }), await call({ method: "POST", url: "/newsletters/draft" }), "POST draft newsletter");
  });

  it("newsletter: an issue whose send already started can't be edited", async () => {
    const s = await seed();
    await getDb().update(schema.newsletters).set({ status: "approved", error: NEWSLETTER_SENDING }).where(eq(schema.newsletters.id, s.nl.id));
    const r = (await call({ method: "PATCH", url: `/newsletters/${s.nl.id}`, body: { subject: "Too late" } }, 409)) as { error?: string; message?: string };
    expect(JSON.stringify(r)).toContain("The send already started, so it can't change. Check Listmonk.");
    const [n] = await getDb().select().from(schema.newsletters).where(eq(schema.newsletters.id, s.nl.id));
    expect(n!.subject).toBe("The week");
    expect(n!.status).toBe("approved");
  });

  it("accounts: list without secrets, save, check, test, delete", async () => {
    await seed();
    const list = shape(z.array(PublicAccount), await call({ method: "GET", url: "/accounts" }), "GET /accounts");
    expect(list.find((a) => a.kind === "linkedin")).toMatchObject({ connected: true, meta: { personUrn: "urn:li:person:x" } });
    expect(JSON.stringify(list)).not.toContain("secret-token-value");
    const saved = shape(PublicAccount, await call({ method: "PUT", url: "/accounts/anthropic", body: { secret: { apiKey: "sk-ant-test" } } }), "PUT account");
    expect(saved.connected).toBe(true);
    shape(PublicAccount, await call({ method: "PUT", url: "/accounts/listmonk", body: { secret: { url: "https://l.example.com", username: "u", token: "t" }, meta: { url: "https://l.example.com", username: "u" } } }), "PUT account with meta");
    shape(z.object({ ok: z.boolean(), detail: z.string() }), await call({ method: "POST", url: "/accounts/anthropic/check" }), "POST check");

    // POST /accounts/:kind/test, which the Test buttons and the setup guide call. A kind that is not connected fails with a reason.
    const t = shape(
      z.object({ ok: z.boolean(), detail: z.string(), skipped: z.boolean().optional(), filled: z.array(z.string()).optional() }),
      await call({ method: "POST", url: "/accounts/perplexity/test" }),
      "POST /accounts/:kind/test",
    );
    expect(t.ok).toBe(false);
    expect(t.detail.length).toBeGreaterThan(0);
    await call({ method: "POST", url: "/accounts/nonsense/test" }, 400);
    shape(ok, await call({ method: "DELETE", url: "/accounts/anthropic" }), "DELETE account");
  });

  it("settings: read every key the web edits and write each one back", async () => {
    const s = shape(SettingsShape, await call({ method: "GET", url: "/settings" }), "GET /settings");
    for (const key of Object.keys(SettingsShape.shape) as (keyof typeof s)[]) {
      shape(SettingsShape, await call({ method: "PUT", url: `/settings/${key}`, body: s[key] }), `PUT /settings/${key}`);
    }
    const next = shape(SettingsShape, await call({ method: "PUT", url: "/settings/writing", body: { draftTier: "flagship", criticTier: "writer" } }), "PUT writing");
    expect(next.writing.draftTier).toBe("flagship");
  });

  it("insight: analytics, activity, usage", async () => {
    await seed();
    const a = shape(Analytics, await call({ method: "GET", url: "/analytics?days=30" }), "GET /analytics");
    expect(a.byPlatform).toEqual([expect.objectContaining({ platform: "linkedin", posts: 1, impressions: 250 })]);
    expect(a.topPosts[0]).toMatchObject({ title: "Shipped last week", impressions: 250, likes: 9, comments: 2, reposts: 1, clicks: 5 });
    expect(a.series).toHaveLength(1);
    shape(z.object({ items: z.array(EventRow) }), await call({ method: "GET", url: "/activity?limit=100&level=info" }), "GET /activity");
    const u = shape(Usage, await call({ method: "GET", url: "/usage?days=30" }), "GET /usage");
    expect(u.byPurpose.map((p) => p.purpose)).toEqual(["draft", "score"]);
    expect(u.byPurpose[0]).toMatchObject({ calls: 2 });
    expect(u.total.costUsd).toBeCloseTo(0.23, 5);
  });

  it("control: run jobs, kill switch, pause", async () => {
    for (const job of ["ingest", "shortlist", "newsletter"]) shape(ok, await call({ method: "POST", url: `/control/run/${job}` }), `POST run ${job}`);
    expect(testEnqueued.map((j) => j.name)).toEqual(["ingest.all", "pick.daily", "newsletter.draft"]);
    shape(ok, await call({ method: "POST", url: "/control/kill-switch", body: { on: true } }), "POST kill");
    shape(ok, await call({ method: "POST", url: "/control/pause", body: { paused: true } }), "POST pause");
    const d = shape(Dashboard, await call({ method: "GET", url: "/dashboard" }), "GET dashboard after");
    expect(d.health).toMatchObject({ killSwitch: true, paused: true });
    const s = shape(SettingsShape, await call({ method: "GET", url: "/settings" }), "GET settings after");
    expect(s.runtime.paused).toBe(true);
  });

  it("push: key, subscribe, list, switch a type off, send a test, remove", async () => {
    const sent: string[] = [];
    setPushTransport(async (req) => {
      sent.push(req.endpoint);
      return { status: 201 };
    });
    try {
      const key = shape(z.object({ publicKey: z.string().min(40) }), await call({ method: "GET", url: "/push/key" }), "GET /push/key");
      expect(key.publicKey).not.toContain("=");
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      const subscription = {
        endpoint: "https://fcm.googleapis.com/fcm/send/contract-test",
        expirationTime: null,
        keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") },
      };
      const dev = shape(PushDevice, await call({ method: "POST", url: "/push/subscribe", body: { subscription, deviceName: "Fold" } }), "POST /push/subscribe");
      shape(z.array(PushDevice), await call({ method: "GET", url: "/push/devices" }), "GET /push/devices");
      const p = shape(PushDevice, await call({ method: "PATCH", url: `/push/devices/${dev.id}`, body: { prefs: { report: false } } }), "PATCH device");
      expect(p.prefs.report).toBe(false);
      const t = shape(z.object({ ok: z.boolean(), sent: z.number(), failed: z.number(), removed: z.number() }), await call({ method: "POST", url: "/push/test", body: { id: dev.id } }), "POST /push/test");
      expect(t).toMatchObject({ ok: true, sent: 1 });
      expect(sent).toEqual([subscription.endpoint]);
      shape(ok, await call({ method: "POST", url: "/push/unsubscribe", body: { endpoint: subscription.endpoint } }), "POST unsubscribe");
      await call({ method: "DELETE", url: `/push/devices/${dev.id}` }, 404);
    } finally {
      setPushTransport(undefined);
    }
  });
});
