import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";

// Other builders' modules are mocked so these tests run whatever state their files are in.
vi.mock("../pipeline/approve.js", () => ({
  approvePost: vi.fn(async () => ({ scheduled: [{ platform: "linkedin", runAt: new Date("2026-12-16T05:30:00Z") }] })),
  revokeApprovals: vi.fn(async () => undefined),
  setSchedule: vi.fn(async () => undefined),
  newsletterHash: vi.fn(() => "newsletter-hash"),
  contentHashFor: vi.fn(async () => "hash"),
  ApprovalBlockedError: class ApprovalBlockedError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("../pipeline/pick.js", () => ({
  pickStory: vi.fn(async () => 99),
  skipStory: vi.fn(async () => undefined),
  createManualPost: vi.fn(async () => 77),
  buildShortlist: vi.fn(async () => []),
  autoConfirmPick: vi.fn(async () => null),
}));
vi.mock("../pipeline/publish.js", async () => {
  const { getDb, schema } = await import("../db/client.js");
  const { eq } = await import("drizzle-orm");
  const { enqueue } = await import("../jobs/queue.js");
  return {
    retryBlocker: vi.fn(async () => null),
    markFailReason: vi.fn(async () => undefined),
    NEWSLETTER_SENDING: "send in progress",
    retryPublication: vi.fn(async (id: number) => {
      await getDb().update(schema.publications).set({ status: "pending", error: null }).where(eq(schema.publications.id, id));
      await enqueue("publish.variant", { publicationId: id }, { retryLimit: 0 });
    }),
    refreshPostStatus: vi.fn(async (postId: number) => {
      const pubs = await getDb().select().from(schema.publications).where(eq(schema.publications.postId, postId));
      if (pubs.every((p) => p.status === "published")) {
        await getDb().update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, postId));
      }
    }),
  };
});
vi.mock("../pipeline/edit.js", () => ({ editPost: vi.fn(async () => undefined) }));
vi.mock("../pipeline/metrics.js", () => ({ checkAccounts: vi.fn(async () => undefined), pullMetrics: vi.fn(async () => ({ updated: 0 })) }));
vi.mock("../pipeline/newsletter.js", () => ({
  draftNewsletter: vi.fn(async () => null),
  renderNewsletterHtml: vi.fn((n: { subject: string }) => `<html>${n.subject}</html>`),
}));
vi.mock("../pipeline/ingest/index.js", () => ({
  fetchSourceItems: vi.fn(async () => [{ title: "Hello", url: "https://example.com/a", summary: "", canonicalUrl: "https://example.com/a" }]),
}));
vi.mock("../jobs/workers.js", () => ({ registerSchedules: vi.fn(async () => undefined) }));
vi.mock("../telegram/messages.js", () => ({ sendNewsletterReview: vi.fn(async () => undefined) }));
vi.mock("../images/index.js", async () => {
  const p = await import("node:path");
  const { loadConfig } = await import("../config.js");
  return {
    regenerateImages: vi.fn(async () => ({ made: 2, errors: [] as string[] })),
    hasArt: vi.fn(async () => true),
    selectBackground: vi.fn(async () => 1),
    mediaPath: (rel: string) => {
      const root = p.resolve(loadConfig().MEDIA_DIR);
      const abs = p.resolve(root, rel);
      if (!abs.startsWith(root + p.sep)) throw new Error("escapes");
      return abs;
    },
  };
});

import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { setConfigForTests } from "../config.js";
import { hashPassword } from "../lib/crypto.js";
import { testEnqueued } from "../jobs/queue.js";
import { saveAccount } from "../lib/accounts.js";
import { buildServer } from "./server.js";
import { checkAdminPassword, resetLoginLimiter } from "./auth.js";
import { safeRelativePath } from "./media.js";
import { approvePost } from "../pipeline/approve.js";
import { eq } from "drizzle-orm";

const MEDIA = "/tmp/postroom-test-media-e";
const PASSWORD = "correct horse battery staple";
const H = { "x-postroom": "1" };

function useConfig(adminPassword = PASSWORD) {
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA, ADMIN_PASSWORD: adminPassword });
}

let app: FastifyInstance;

async function login(): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === "postroom_session");
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe("Lax");
  return `postroom_session=${cookie!.value}`;
}

async function makePost(status: string = "in_review") {
  const [post] = await getDb()
    .insert(schema.posts)
    .values({ title: "Local agents", bodyMd: "Hello", status: status as "in_review" })
    .returning();
  const [variant] = await getDb().insert(schema.variants).values({ postId: post!.id, platform: "linkedin", body: "Hi" }).returning();
  return { post: post!, variant: variant! };
}

async function makePublication(postId: number, variantId: number, status: "failed" | "unknown" | "published" | "pending") {
  const [pub] = await getDb()
    .insert(schema.publications)
    .values({ postId, variantId, platform: "linkedin", idempotencyKey: `k-${postId}-${status}-${Math.random()}`, contentHash: "h", status })
    .returning();
  return pub!;
}

describe("HTTP API", () => {
  beforeAll(async () => {
    await resetTestDb();
    useConfig();
    app = await buildServer({ webDist: null });
  });
  beforeEach(async () => {
    await resetTestDb();
    useConfig();
    resetLoginLimiter();
    testEnqueued.length = 0;
    vi.clearAllMocks();
  });
  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  it("runs the sign-in button flow without exposing secrets", async () => {
    const cookie = await login();
    const origin = "https://your-server.your-tailnet.ts.net:8443";
    const info = await app.inject({ method: "GET", url: `/api/oauth/info?origin=${encodeURIComponent(origin)}`, headers: { cookie } });
    expect(info.statusCode).toBe(200);
    expect(info.json().platforms).toHaveLength(5);
    expect(info.json().platforms[0]).toEqual({ platform: "linkedin", ready: false, redirectUri: `${origin}/api/oauth/linkedin/callback` });
    const plain = await app.inject({ method: "GET", url: "/api/oauth/info?origin=http%3A%2F%2F192.168.1.2%3A8085", headers: { cookie } });
    expect(plain.json().baseProblem).toMatch(/https/);

    const bad = await app.inject({ method: "PUT", url: "/api/oauth/linkedin/app", headers: { ...H, cookie }, payload: { clientId: "li", origin } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/client secret/);
    const saved = await app.inject({ method: "PUT", url: "/api/oauth/linkedin/app", headers: { ...H, cookie }, payload: { clientId: "li", clientSecret: "SECRETMARK-li", origin } });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain("SECRETMARK");
    const after = await app.inject({ method: "GET", url: `/api/oauth/info?origin=${encodeURIComponent(origin)}`, headers: { cookie } });
    expect(after.json().platforms[0].ready).toBe(true);
    expect(after.body).not.toContain("SECRETMARK");

    // Starting needs a session; the platform's callback does not.
    expect((await app.inject({ method: "GET", url: "/api/oauth/linkedin/start" })).statusCode).toBe(401);
    const start = await app.inject({ method: "GET", url: "/api/oauth/linkedin/start", headers: { cookie } });
    expect(start.statusCode).toBe(302);
    expect(start.headers.location).toMatch(/^https:\/\/www\.linkedin\.com\/oauth\/v2\/authorization\?/);
    const cancelled = await app.inject({ method: "GET", url: "/api/oauth/linkedin/callback?error=user_cancelled_login&state=x" });
    expect(cancelled.statusCode).toBe(302);
    expect(cancelled.headers.location).toContain(`${origin}/accounts?oauth_error=linkedin`);
    expect(new URL(String(cancelled.headers.location)).searchParams.get("reason")).toBe("You cancelled the sign-in.");
    const forged = await app.inject({ method: "GET", url: "/api/oauth/linkedin/callback?code=abc&state=forged" });
    expect(forged.statusCode).toBe(302);
    expect(new URL(String(forged.headers.location)).searchParams.get("reason")).toMatch(/expired or was already used/);
    expect((await app.inject({ method: "GET", url: "/api/oauth/nope/callback?code=a&state=b" })).statusCode).toBe(400);

    const removed = await app.inject({ method: "DELETE", url: "/api/oauth/linkedin/app", headers: { ...H, cookie } });
    expect(removed.statusCode).toBe(200);
    const gone = await app.inject({ method: "GET", url: `/api/oauth/info?origin=${encodeURIComponent(origin)}`, headers: { cookie } });
    expect(gone.json().platforms[0].ready).toBe(false);
  });

  it("serves health without login", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, db: true, queue: "off", tz: "Etc/GMT-4" });
  });

  it("requires a session for the API", async () => {
    for (const url of ["/api/dashboard", "/api/stories", "/api/accounts", "/api/settings"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(401);
      expect(res.json()).toEqual({ error: "Please log in." });
    }
    const me = await app.inject({ method: "GET", url: "/api/auth/me" });
    expect(me.json()).toEqual({ authenticated: false });
  });

  it("requires the CSRF header on state-changing requests", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { password: PASSWORD } });
    expect(res.statusCode).toBe(403);
    const cookie = await login();
    const post = await app.inject({ method: "POST", url: "/api/posts", headers: { cookie }, payload: { seed: "idea" } });
    expect(post.statusCode).toBe(403);
    const ok = await app.inject({ method: "POST", url: "/api/posts", headers: { cookie, ...H }, payload: { seed: "idea" } });
    expect(ok.json()).toEqual({ postId: 77 });
  });

  it("logs in, keeps a session and logs out", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { password: "nope" } });
    expect(bad.statusCode).toBe(401);
    const cookie = await login();
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json()).toEqual({ authenticated: true });
    const dash = await app.inject({ method: "GET", url: "/api/dashboard", headers: { cookie } });
    expect(dash.statusCode).toBe(200);
    expect(dash.json()).toMatchObject({ health: { dryRun: true, killSwitch: false, paused: false }, spend: { day: 0, dailyBudget: 3 } });
    await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie, ...H } });
    expect((await app.inject({ method: "GET", url: "/api/dashboard", headers: { cookie } })).statusCode).toBe(401);
  });

  it("rate-limits failed logins", async () => {
    for (let i = 0; i < 10; i++) {
      await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { password: "wrong" } });
    }
    const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { password: PASSWORD } });
    expect(res.statusCode).toBe(429);
  });

  it("accepts a scrypt hash as ADMIN_PASSWORD", () => {
    const stored = hashPassword("s3cret");
    expect(checkAdminPassword("s3cret", stored)).toBe(true);
    expect(checkAdminPassword("other", stored)).toBe(false);
    expect(checkAdminPassword("plain", "plain")).toBe(true);
    expect(checkAdminPassword("x", "")).toBe(false);
  });

  it("lists stories highest score first by default, and can show only top scoring ones", async () => {
    const cookie = await login();
    const { getDb, schema } = await import("../db/client.js");
    const mk = (title: string, score: number | null, seen: string) =>
      getDb().insert(schema.stories).values({ title, summary: "", sourceCount: 1, score, firstSeenAt: new Date(seen) }).returning();
    await mk("sort-low", 40, "2026-12-16T08:00:00Z");
    await mk("sort-none", null, "2026-12-16T09:00:00Z");
    await mk("sort-high", 92, "2026-12-15T08:00:00Z");
    await mk("sort-top-new", 88, "2026-12-16T07:00:00Z");
    const titles = (r: { json: () => { items: { title: string }[] } }) => r.json().items.map((x) => x.title).filter((t) => t.startsWith("sort-"));
    const byScore = await app.inject({ method: "GET", url: "/api/stories?q=sort-&limit=100", headers: { cookie } });
    expect(titles(byScore)).toEqual(["sort-high", "sort-top-new", "sort-low", "sort-none"]);
    const newest = await app.inject({ method: "GET", url: "/api/stories?q=sort-&sort=newest&limit=100", headers: { cookie } });
    expect(titles(newest)).toEqual(["sort-none", "sort-low", "sort-top-new", "sort-high"]);
    const top = await app.inject({ method: "GET", url: "/api/stories?q=sort-&top=1&limit=100", headers: { cookie } });
    expect(titles(top)).toEqual(["sort-high", "sort-top-new"]);
    expect(top.json().total).toBe(2);
    expect(top.json().topCutoff).toBeGreaterThanOrEqual(50);
    expect(top.json().topCutoff).toBeLessThanOrEqual(85);
  });

  it("sets the top scoring cutoff from the real scores, so it is never empty when nothing reaches 85", async () => {
    const cookie = await login();
    const { getDb, schema } = await import("../db/client.js");
    // Like a real install: the best story scores 76 and most sit well below.
    const scores = [76, 74, 70, 66, 63, 60, 58, 55, 52, 45, 40, 34, 30, 25, 20, 12, 8, 5, 3, 0];
    for (const [i, score] of scores.entries())
      await getDb().insert(schema.stories).values({ title: `cut-${i}`, summary: "", sourceCount: 1, score, firstSeenAt: new Date() });
    const { topScoreCutoff, TOP_FLOOR, TOP_SCORE } = await import("./routes-posts.js");
    const cutoff = await topScoreCutoff();
    expect(cutoff).toBeGreaterThanOrEqual(TOP_FLOOR);
    expect(cutoff).toBeLessThan(TOP_SCORE);
    const top = await app.inject({ method: "GET", url: "/api/stories?q=cut-&top=1&limit=100", headers: { cookie } });
    const got = top.json().items as { title: string; score: number }[];
    expect(got.length).toBeGreaterThan(0);
    expect(got[0]!.title).toBe("cut-0");
    expect(got.every((x) => x.score >= cutoff)).toBe(true);
    expect(top.json().topCutoff).toBe(cutoff);
  });

  it("validates params and bodies with zod", async () => {
    const cookie = await login();
    const a = await app.inject({ method: "POST", url: "/api/posts", headers: { cookie, ...H }, payload: {} });
    expect(a.statusCode).toBe(400);
    expect(a.json().error).toBe("Invalid input");
    expect(a.json().issues[0].path).toBe("seed");
    const b = await app.inject({ method: "GET", url: "/api/stories/abc", headers: { cookie } });
    expect(b.statusCode).toBe(400);
    const c = await app.inject({ method: "GET", url: "/api/stories?status=bogus", headers: { cookie } });
    expect(c.statusCode).toBe(400);
    const d = await app.inject({
      method: "PUT",
      url: "/api/settings/gates",
      headers: { cookie, ...H },
      payload: { publishApproval: false },
    });
    expect(d.statusCode).toBe(400);
    const e = await app.inject({ method: "GET", url: "/api/posts/12345", headers: { cookie } });
    expect(e.statusCode).toBe(404);
    expect(e.json()).toEqual({ error: "Post not found." });
    const f = await app.inject({
      method: "POST",
      url: "/api/posts",
      headers: { cookie, ...H, "content-type": "application/json" },
      payload: "{not json",
    });
    expect(f.statusCode).toBe(400);
  });

  it("never returns account secrets", async () => {
    const cookie = await login();
    const put = await app.inject({
      method: "PUT",
      url: "/api/accounts/openai",
      headers: { cookie, ...H },
      payload: { secret: { apiKey: "sk-very-secret-123" }, meta: { org: "me" } },
    });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain("sk-very-secret-123");
    expect(put.json()).toMatchObject({ kind: "openai", connected: true, meta: { org: "me" } });
    await saveAccount("linkedin", { secret: { accessToken: "li-token-abc" } });
    const list = await app.inject({ method: "GET", url: "/api/accounts", headers: { cookie } });
    expect(list.body).not.toContain("sk-very-secret-123");
    expect(list.body).not.toContain("li-token-abc");
    expect(list.body).not.toContain("secretEnc");
    const items = list.json() as { kind: string; connected: boolean }[];
    expect(items.find((a) => a.kind === "anthropic")).toMatchObject({ connected: false, status: "unset" });
    expect(items.find((a) => a.kind === "linkedin")?.connected).toBe(true);
    // Blank fields keep the saved key.
    const blank = await app.inject({ method: "PUT", url: "/api/accounts/openai", headers: { cookie, ...H }, payload: { secret: { apiKey: "" } } });
    expect(blank.json().connected).toBe(true);
  });

  it("serves media safely", async () => {
    await mkdir(path.join(MEDIA, "public"), { recursive: true });
    await mkdir(path.join(MEDIA, "posts/1"), { recursive: true });
    await writeFile(path.join(MEDIA, "public/logo.png"), "png");
    await writeFile(path.join(MEDIA, "posts/1/banner.png"), "banner");
    await writeFile(path.join(MEDIA, "posts/1/og.png"), "og");
    await writeFile("/tmp/postroom-secret-e.txt", "secret");
    const { post } = await makePost();
    await getDb()
      .insert(schema.assets)
      .values({ postId: post.id, kind: "og", path: "posts/1/og.png", width: 1, height: 1, sha256: "x", publicUrl: "https://x/og.png" });

    const pub = await app.inject({ method: "GET", url: "/media/public/logo.png" });
    expect(pub.statusCode).toBe(200);
    expect(pub.headers["content-type"]).toBe("image/png");
    expect(pub.headers["cache-control"]).toContain("public");
    expect((await app.inject({ method: "GET", url: "/media/posts/1/og.png" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/media/posts/1/banner.png" })).statusCode).toBe(401);
    const cookie = await login();
    const priv = await app.inject({ method: "GET", url: "/media/posts/1/banner.png", headers: { cookie } });
    expect(priv.statusCode).toBe(200);
    expect(priv.body).toBe("banner");

    for (const url of [
      "/media/../../tmp/postroom-secret-e.txt",
      "/media/%2e%2e/%2e%2e/tmp/postroom-secret-e.txt",
      "/media/public/..%2f..%2f..%2ftmp%2fpostroom-secret-e.txt",
      "/media/%2ftmp%2fpostroom-secret-e.txt",
      "/media/public/%00logo.png",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: { cookie } });
      expect(res.statusCode, url).not.toBe(200);
      expect(res.body).not.toContain("secret");
    }
    expect(safeRelativePath("a/../b")).toBeNull();
    expect(safeRelativePath("/etc/passwd")).toBeNull();
    expect(safeRelativePath("posts/1/x.png")).toBe("posts/1/x.png");
  });

  it("applies the publication retry rules", async () => {
    const cookie = await login();
    const { post, variant } = await makePost("failed");
    const failed = await makePublication(post.id, variant.id, "failed");
    const unknown = await makePublication(post.id, variant.id, "unknown");
    const published = await makePublication(post.id, variant.id, "published");
    const retry = (id: number, payload?: object) =>
      app.inject({ method: "POST", url: `/api/publications/${id}/retry`, headers: { cookie, ...H }, ...(payload ? { payload } : {}) });

    const a = await retry(failed.id);
    expect(a.json()).toEqual({ ok: true });
    expect(testEnqueued).toContainEqual(expect.objectContaining({ name: "publish.variant", data: { publicationId: failed.id } }));
    expect(testEnqueued.at(-1)?.opts?.retryLimit).toBe(0);

    const b = await retry(unknown.id);
    expect(b.statusCode).toBe(409);
    expect(b.json()).toMatchObject({ needsConfirm: true });
    const c = await retry(unknown.id, { confirm: true });
    expect(c.statusCode).toBe(200);

    const d = await retry(published.id, { confirm: true });
    expect(d.statusCode).toBe(409);
    // The failed one is now pending, so a second retry is refused.
    expect((await retry(failed.id)).statusCode).toBe(409);
    expect((await retry(424242)).statusCode).toBe(404);
  });

  it("approves through the approval module and refuses finished posts", async () => {
    const cookie = await login();
    const { post } = await makePost("in_review");
    const res = await app.inject({
      method: "POST",
      url: `/api/posts/${post.id}/approve`,
      headers: { cookie, ...H },
      payload: { platforms: ["linkedin"] },
    });
    expect(res.statusCode).toBe(200);
    expect(approvePost).toHaveBeenCalledWith(post.id, { via: "web", platforms: ["linkedin"] });
    // Only a publication being sent right now blocks approving (and revoking); posts.status doesn't.
    const busy = await makePost("publishing");
    const [sending] = await getDb()
      .insert(schema.publications)
      .values({ postId: busy.post.id, variantId: busy.variant.id, platform: "linkedin", idempotencyKey: `k-${busy.post.id}-sending`, contentHash: "h", status: "publishing" })
      .returning();
    vi.mocked(approvePost).mockClear();
    const refused = await app.inject({ method: "POST", url: `/api/posts/${busy.post.id}/approve`, headers: { cookie, ...H } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "This post is publishing right now. Try again in a minute." });
    const noRevoke = await app.inject({ method: "POST", url: `/api/posts/${busy.post.id}/revoke`, headers: { cookie, ...H } });
    expect(noRevoke.statusCode).toBe(409);
    expect(approvePost).not.toHaveBeenCalled();
    // Once it is no longer being sent, the same post (still marked publishing) is approved through the module.
    await getDb().update(schema.publications).set({ status: "failed", attempts: 1 }).where(eq(schema.publications.id, sending!.id));
    const again = await app.inject({ method: "POST", url: `/api/posts/${busy.post.id}/approve`, headers: { cookie, ...H } });
    expect(again.statusCode).toBe(200);
    expect(approvePost).toHaveBeenCalledWith(busy.post.id, { via: "web" });
  });

  it("edits a variant, logs the edit and revokes approvals", async () => {
    const cookie = await login();
    const { post } = await makePost();
    const res = await app.inject({
      method: "PATCH",
      url: `/api/posts/${post.id}/variants/linkedin`,
      headers: { cookie, ...H },
      payload: { body: "Hello there" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ body: "Hello there", version: 2 });
    const edits = await getDb().select().from(schema.editEvents);
    expect(edits).toHaveLength(1);
    const { revokeApprovals } = await import("../pipeline/approve.js");
    expect(revokeApprovals).toHaveBeenCalled();
  });

  it("returns 404 JSON for unknown API routes", async () => {
    const res = await app.inject({ method: "GET", url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
  });
});

describe("web build", () => {
  it("serves the SPA with a fallback to index.html", async () => {
    await resetTestDb();
    useConfig();
    const dist = "/tmp/postroom-test-web-e";
    await mkdir(path.join(dist, "assets"), { recursive: true });
    await writeFile(path.join(dist, "index.html"), "<html>postroom</html>");
    await writeFile(path.join(dist, "assets", "app-123.js"), "console.log(1)");
    const web = await buildServer({ webDist: dist });
    try {
      const home = await web.inject({ method: "GET", url: "/" });
      expect(home.statusCode).toBe(200);
      expect(home.body).toContain("postroom");
      const deep = await web.inject({ method: "GET", url: "/posts/12" });
      expect(deep.statusCode).toBe(200);
      expect(deep.body).toContain("postroom");
      const asset = await web.inject({ method: "GET", url: "/assets/app-123.js" });
      expect(asset.headers["cache-control"]).toContain("immutable");
      const api = await web.inject({ method: "GET", url: "/api/unknown" });
      expect(api.statusCode).toBe(404);
      expect(api.json()).toEqual({ error: "Not found" });
      expect((await web.inject({ method: "GET", url: "/api/stories" })).statusCode).toBe(401);
    } finally {
      await web.close();
      await closeDb();
    }
  });
});
