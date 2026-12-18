import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { setConfigForTests } from "../config.js";
import { closeDb, getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { testEnqueued, JOBS } from "../jobs/queue.js";
import { getSecret, saveAccount } from "../lib/accounts.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { timing } from "../publishers/http.js";
import { json, mockFetch, seedPost } from "../publishers/testkit.js";
import { approveNewsletter, approvePost, revokeApprovals } from "./approve.js";
import { isDryRun, publishNewsletter, publishVariant, setNotifier } from "./publish.js";
import { approveNewsletter as approveFromApi, cancelNewsletter } from "../api/actions.js";

const db = () => getDb();
const ARTICLE_URL = "https://example.com/articles/agents-on-a-homelab";
const SECRETS = {
  github: "GH-SECRET-TOKEN-123",
  linkedin: "LI-SECRET-TOKEN-456",
  x: "X-SECRET-TOKEN-789",
  threads: "TH-SECRET-TOKEN-000",
  instagram: "IG-SECRET-TOKEN-111",
  listmonk: "LM-SECRET-TOKEN-222",
};

async function connectAccounts() {
  const future = new Date(Date.now() + 30 * 86_400_000);
  await saveAccount("github", { secret: { token: SECRETS.github } });
  await saveAccount("linkedin", { secret: { accessToken: SECRETS.linkedin }, meta: { personUrn: "urn:li:person:abc" }, expiresAt: future });
  await saveAccount("x", { secret: { accessToken: SECRETS.x, refreshToken: "X-REFRESH", clientId: "cid" }, meta: { username: "alex" }, expiresAt: future });
  await saveAccount("threads", { secret: { accessToken: SECRETS.threads }, meta: { userId: "tu1", tokenIssuedAt: new Date().toISOString() }, expiresAt: future });
  await saveAccount("instagram", { secret: { accessToken: SECRETS.instagram }, meta: { igUserId: "ig1", tokenIssuedAt: new Date().toISOString() }, expiresAt: future });
  await saveAccount("listmonk", { secret: { url: "https://news.example.com", username: "api", token: SECRETS.listmonk } });
}

async function goLive(platforms: (Platform | "newsletter")[], opts: { killSwitch?: boolean; dryRunEnv?: boolean } = {}) {
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media", DRY_RUN: opts.dryRunEnv ? "true" : "false" });
  const s = await getSettings();
  const live = { ...s.platforms.live };
  for (const p of platforms) live[p] = true;
  await updateSetting("platforms", { ...s.platforms, live, killSwitch: opts.killSwitch ?? false });
}

async function pubFor(postId: number, platform: Platform) {
  const [p] = await db()
    .select()
    .from(schema.publications)
    .where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, platform)))
    .orderBy(schema.publications.id);
  return p!;
}

async function approveNow(postId: number, platforms?: Platform[]) {
  await approvePost(postId, { via: "web", platforms, at: new Date(Date.now() - 1000) });
}

function noLeaks(value: unknown) {
  const s = JSON.stringify(value);
  for (const t of Object.values(SECRETS)) expect(s).not.toContain(t);
}

const notifier = vi.fn();

beforeEach(async () => {
  await resetTestDb();
  testEnqueued.length = 0;
  notifier.mockReset();
  setNotifier(notifier);
  vi.spyOn(timing, "sleep").mockResolvedValue(undefined);
  await connectAccounts();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(async () => {
  setNotifier(undefined);
  await closeDb();
});

describe("mode (hard rule 2)", () => {
  it("live only when DRY_RUN is false, the platform is live and the kill switch is off", async () => {
    const s = await getSettings();
    const withLive = (live: boolean, kill: boolean) => ({ ...s, platforms: { ...s.platforms, live: { ...s.platforms.live, x: live }, killSwitch: kill } });
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, DRY_RUN: "true" });
    expect(isDryRun(withLive(true, false), "x")).toBe(true);
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, DRY_RUN: "false" });
    expect(isDryRun(withLive(false, false), "x")).toBe(true);
    expect(isDryRun(withLive(true, true), "x")).toBe(true);
    expect(isDryRun(withLive(true, false), "x")).toBe(false);
    expect(isDryRun(withLive(true, false), "linkedin")).toBe(true); // not switched on
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL }); // env default
    expect(isDryRun(withLive(true, false), "x")).toBe(true);
  });

  it("dry run publishes every platform without any network call and stores the redacted request", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("network must not be used in dry run");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const { postId } = await seedPost({ extras: { linkedin: { firstComment: "Full write-up: {url}" } } });
    await approveNow(postId);
    for (const p of ["linkedin", "blog", "x", "threads", "instagram"] as Platform[]) {
      await publishVariant((await pubFor(postId, p)).id);
    }
    // LinkedIn ran first and waited for the blog; run it again now.
    await publishVariant((await pubFor(postId, "linkedin")).id);
    expect(fetchSpy).not.toHaveBeenCalled();
    const pubs = await db().select().from(schema.publications).where(eq(schema.publications.postId, postId));
    for (const p of pubs) {
      expect(p.status).toBe("published");
      expect(p.dryRun).toBe(true);
      expect(p.url).toBe(`dry-run://${p.platform}/${p.id}`);
      expect((p.request as { mode: string }).mode).toBe("dry_run");
      noLeaks(p.request);
    }
    const li = pubs.find((p) => p.platform === "linkedin")!;
    expect(JSON.stringify(li.request)).toContain(`Full write-up: ${ARTICLE_URL}`);
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("published");
    expect(notifier).toHaveBeenCalledWith(expect.stringContaining("[dry run]"), expect.objectContaining({ kind: "dry_run" }));
  });

  it("the kill switch forces dry run even when everything else is live", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await goLive(["x"], { killSwitch: true });
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "x")).id);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await pubFor(postId, "x")).dryRun).toBe(true);
  });
});

describe("approval checks (hard rule 1)", () => {
  it("refuses when the content changed after approval", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await goLive(["x"]);
    const { postId, variantIds } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(postId);
    await db().update(schema.variants).set({ body: "sneaky edit" }).where(eq(schema.variants.id, variantIds.x!));
    await publishVariant((await pubFor(postId, "x")).id);
    const pub = await pubFor(postId, "x");
    expect(pub.status).toBe("failed");
    expect(pub.error).toMatch(/content changed after approval/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses when the approval was revoked", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await goLive(["x"]);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(postId);
    await db().update(schema.approvals).set({ revokedAt: new Date() }).where(eq(schema.approvals.postId, postId));
    await publishVariant((await pubFor(postId, "x")).id);
    expect((await pubFor(postId, "x")).error).toMatch(/no valid approval/);

    const second = await seedPost({ kind: "social_only", platforms: ["x"], slug: "second" });
    await approveNow(second.postId);
    await revokeApprovals(second.postId, "test");
    await publishVariant((await pubFor(second.postId, "x")).id);
    expect((await pubFor(second.postId, "x")).error).toBe("approval revoked");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

function xRoutes(opts: { failAt?: number; failWith?: "network" | 503 | 403 } = {}) {
  let n = 0;
  return mockFetch([
    { method: "POST", match: "api.x.com/2/media/upload", reply: () => json({ data: { id: "media1", media_key: "3_media1" } }) },
    {
      method: "POST",
      match: "api.x.com/2/tweets",
      reply: () => {
        n++;
        if (opts.failAt === n) {
          if (opts.failWith === "network") throw new TypeError("socket hang up");
          return json({ title: "error" }, opts.failWith as number);
        }
        return json({ data: { id: `t${n}`, text: "x" } }, 201);
      },
    },
    { method: "POST", match: "api.x.com/2/oauth2/token", reply: () => json({ access_token: "X-NEW-ACCESS", refresh_token: "X-NEW-REFRESH", expires_in: 7200 }) },
  ]);
}

describe("idempotency and lost responses (hard rule 3)", () => {
  it("two concurrent runs of the same publication make one post", async () => {
    await goLive(["x"]);
    const m = xRoutes();
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(postId);
    const id = (await pubFor(postId, "x")).id;
    await Promise.all([publishVariant(id), publishVariant(id)]);
    await publishVariant(id);
    expect(m.calls.filter((c) => c.url.endsWith("/2/tweets"))).toHaveLength(1);
    const pub = await pubFor(postId, "x");
    expect(pub.status).toBe("published");
    expect(pub.attempts).toBe(1);
    expect(pub.url).toBe("https://x.com/alex/status/t1");
  });

  it("a lost response becomes unknown, notifies, and is never retried", async () => {
    await goLive(["x"]);
    const m = xRoutes({ failAt: 1, failWith: "network" });
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(postId);
    testEnqueued.length = 0;
    const id = (await pubFor(postId, "x")).id;
    await publishVariant(id);
    const pub = await pubFor(postId, "x");
    expect(pub.status).toBe("unknown");
    expect(pub.error).toMatch(/no clear answer/);
    expect(notifier).toHaveBeenCalledWith(expect.stringContaining("will not retry"), expect.objectContaining({ kind: "unknown", publicationId: id }));
    expect(testEnqueued).toHaveLength(0);
    const before = m.calls.length;
    await publishVariant(id);
    expect(m.calls.length).toBe(before);
    const events = await db().select().from(schema.events).where(eq(schema.events.type, "publication.unknown"));
    expect(events).toHaveLength(1);
  });

  it("a 5xx on the commit call is unknown; a 4xx is a plain failure", async () => {
    await goLive(["x"]);
    vi.stubGlobal("fetch", xRoutes({ failAt: 1, failWith: 503 }).fn);
    const a = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(a.postId);
    await publishVariant((await pubFor(a.postId, "x")).id);
    expect((await pubFor(a.postId, "x")).status).toBe("unknown");

    vi.stubGlobal("fetch", xRoutes({ failAt: 1, failWith: 403 }).fn);
    const b = await seedPost({ kind: "social_only", platforms: ["x"], slug: "b" });
    await approveNow(b.postId);
    await publishVariant((await pubFor(b.postId, "x")).id);
    const pub = await pubFor(b.postId, "x");
    expect(pub.status).toBe("failed");
    expect(pub.error).toMatch(/refused/);
  });

  it("a publication stuck in publishing from a dead process becomes unknown", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(postId);
    const pub = await pubFor(postId, "x");
    await db()
      .update(schema.publications)
      .set({ status: "publishing", response: { claimedAt: new Date(Date.now() - 3 * 3600_000).toISOString() } })
      .where(eq(schema.publications.id, pub.id));
    await publishVariant(pub.id);
    expect((await pubFor(postId, "x")).status).toBe("unknown");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

function githubRoutes(opts: { existing?: string } = {}) {
  const repo = "https://api.github.com/repos/example-user/example-blog";
  let blob = 0;
  return mockFetch([
    {
      method: "GET",
      match: `${repo}/contents/`,
      reply: () => (opts.existing === undefined ? json({ message: "Not Found" }, 404) : json({ encoding: "base64", content: Buffer.from(opts.existing).toString("base64") })),
    },
    { method: "GET", match: `${repo}/git/ref/heads/main`, reply: () => json({ object: { sha: "head1" } }) },
    { method: "GET", match: `${repo}/git/commits/head1`, reply: () => json({ sha: "head1", tree: { sha: "tree1" } }) },
    { method: "POST", match: `${repo}/git/blobs`, reply: () => json({ sha: `blob${++blob}` }, 201) },
    { method: "POST", match: `${repo}/git/trees`, reply: () => json({ sha: "tree2" }, 201) },
    { method: "POST", match: `${repo}/git/commits`, reply: () => json({ sha: "commit2" }, 201) },
    { method: "PATCH", match: `${repo}/git/refs/heads/main`, reply: () => json({ object: { sha: "commit2" } }) },
  ]);
}

describe("blog publisher (GitHub git data API)", () => {
  it("commits the article and images in one commit and records public image URLs", async () => {
    await goLive(["blog"]);
    const m = githubRoutes();
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedPost({ platforms: ["blog"], carouselSlides: 2 });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "blog")).id);
    const pub = await pubFor(postId, "blog");
    expect(pub.status).toBe("published");
    expect(pub.dryRun).toBe(false);
    expect(pub.url).toBe(ARTICLE_URL);
    expect(pub.externalId).toBe("commit2");

    const tree = m.calls.find((c) => c.url.endsWith("/git/trees"))!.body as { base_tree: string; tree: { path: string }[] };
    expect(tree.base_tree).toBe("tree1");
    expect(tree.tree.map((t) => t.path)).toEqual([
      "content/articles/agents-on-a-homelab.md",
      "public/images/agents-on-a-homelab.png",
      "public/images/agents-on-a-homelab-og.png",
      "public/images/agents-on-a-homelab-portrait.png",
      "public/images/agents-on-a-homelab-carousel-1.png",
      "public/images/agents-on-a-homelab-carousel-2.png",
    ]);
    const articleBlob = m.calls.find((c) => c.url.endsWith("/git/blobs"))!.body as { content: string };
    const article = Buffer.from(articleBlob.content, "base64").toString("utf8");
    expect(article).toMatch(/^---\ntitle: "Running \\"nine\\" agents on a homelab"\n/);
    expect(article).toMatch(/\ndescription: "[^"\n]*"\ndate: '\d{4}-\d{2}-\d{2}'\nimage: /);
    expect(article).not.toContain("tags:");
    expect(article).toContain("image: /images/agents-on-a-homelab.png");
    expect(article).toContain("# Intro");
    const patch = m.calls.find((c) => c.method === "PATCH")!;
    expect(patch.body).toEqual({ sha: "commit2", force: false });
    expect(patch.headers.Authorization).toBe(`Bearer ${SECRETS.github}`);
    expect(patch.headers["X-GitHub-Api-Version"]).toBe("2026-03-10");

    const assets = await db().select().from(schema.assets).where(eq(schema.assets.postId, postId));
    expect(assets.find((a) => a.kind === "portrait")!.publicUrl).toBe("https://example.com/images/agents-on-a-homelab-portrait.png");
    expect(assets.find((a) => a.kind === "linkedin")!.publicUrl).toBeNull();
    noLeaks([pub.request, pub.response]);
  });

  it("refuses to overwrite a different article at the same path", async () => {
    await goLive(["blog"]);
    const m = githubRoutes({ existing: "---\ntitle: old\n---\nold article" });
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedPost({ platforms: ["blog"] });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "blog")).id);
    const pub = await pubFor(postId, "blog");
    expect(pub.status).toBe("failed");
    expect(pub.error).toMatch(/already exists/);
    expect(m.calls.some((c) => c.method === "PATCH")).toBe(false);
  });
});

function linkedinRoutes(headStatuses: number[] = [200]) {
  let head = 0;
  return mockFetch([
    { method: "HEAD", match: ARTICLE_URL, reply: () => new Response(null, { status: headStatuses[Math.min(head++, headStatuses.length - 1)] }) },
    {
      method: "POST",
      match: /api\.linkedin\.com\/rest\/images\?action=initializeUpload/,
      reply: () => json({ value: { uploadUrl: "https://www.linkedin.com/dms-uploads/abc", image: "urn:li:image:I1" } }),
    },
    { method: "PUT", match: "linkedin.com/dms-uploads/abc", reply: () => new Response(null, { status: 201 }) },
    { method: "GET", match: /rest\/images\/urn/, reply: (_c, n) => json({ status: n < 2 ? "PROCESSING" : "AVAILABLE" }) },
    { method: "POST", match: /rest\/posts$/, reply: () => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:99" } }) },
    { method: "POST", match: /socialActions\/urn%3Ali%3Ashare%3A99\/comments/, reply: () => new Response(null, { status: 201, headers: { "x-restli-id": "c1" } }) },
  ]);
}

async function seedWithLiveBlog(platforms: Platform[], extras = {}, blogPublishedAgoMs = 0) {
  const seeded = await seedPost({ platforms: ["blog", ...platforms], extras });
  await approveNow(seeded.postId);
  // The blog went out for real earlier.
  await db()
    .update(schema.publications)
    .set({ status: "published", dryRun: false, url: ARTICLE_URL, publishedAt: new Date(Date.now() - blogPublishedAgoMs), attempts: 1 })
    .where(and(eq(schema.publications.postId, seeded.postId), eq(schema.publications.platform, "blog")));
  return seeded;
}

describe("LinkedIn publisher", () => {
  it("uploads the image, creates the post and adds the link as the first comment", async () => {
    await goLive(["linkedin"]);
    await saveAccount("linkedin", { meta: { grantedScopes: "openid profile w_member_social w_member_social_feed" } });
    const m = linkedinRoutes();
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedWithLiveBlog(["linkedin"], {
      linkedin: { firstComment: "The full write-up: {url}" },
    });
    await db().update(schema.variants).set({ body: "Nine agents (one box) #homelab" }).where(eq(schema.variants.platform, "linkedin"));
    // Body changed after approval in this test setup, so approve again.
    await approveNow(postId, ["linkedin"]);
    const pubs = await db().select().from(schema.publications).where(and(eq(schema.publications.postId, postId), eq(schema.publications.status, "pending")));
    await publishVariant(pubs[0]!.id);
    const pub = (await db().select().from(schema.publications).where(eq(schema.publications.id, pubs[0]!.id)))[0]!;
    expect(pub.error).toBeNull();
    expect(pub.status).toBe("published");
    expect(pub.url).toBe("https://www.linkedin.com/feed/update/urn:li:share:99/");

    const post = m.calls.find((c) => /rest\/posts$/.test(c.url))!;
    expect(post.headers["LinkedIn-Version"]).toBe("202611");
    expect(post.headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
    expect(post.body).toMatchObject({
      author: "urn:li:person:abc",
      commentary: "Nine agents \\(one box\\) {hashtag|\\#|homelab}",
      visibility: "PUBLIC",
      lifecycleState: "PUBLISHED",
      content: { media: { id: "urn:li:image:I1" } },
    });
    const comment = m.calls.find((c) => c.url.includes("/comments"))!;
    expect(comment.body).toEqual({ actor: "urn:li:person:abc", object: "urn:li:share:99", message: { text: `The full write-up: ${ARTICLE_URL}` } });
    noLeaks([pub.request, pub.response, await db().select().from(schema.events)]);
  });

  it("without comment access, puts the link at the end of the post and makes no comment call", async () => {
    await goLive(["linkedin"]);
    const m = linkedinRoutes();
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedWithLiveBlog(["linkedin"], {
      linkedin: { firstComment: "The full write-up: {url}" },
    });
    await db().update(schema.variants).set({ body: "Nine agents" }).where(eq(schema.variants.platform, "linkedin"));
    await approveNow(postId, ["linkedin"]);
    const pubs = await db().select().from(schema.publications).where(and(eq(schema.publications.postId, postId), eq(schema.publications.status, "pending")));
    await publishVariant(pubs[0]!.id);
    const pub = (await db().select().from(schema.publications).where(eq(schema.publications.id, pubs[0]!.id)))[0]!;
    expect(pub.error).toBeNull();
    expect(pub.status).toBe("published");
    expect(pub.warnings ?? []).toEqual([]);
    const post = m.calls.find((c) => /rest\/posts$/.test(c.url))!;
    expect((post.body as { commentary: string }).commentary).toBe(`Nine agents\n\nThe full write-up: ${ARTICLE_URL}`);
    expect(m.calls.some((c) => c.url.includes("/comments"))).toBe(false);
  });
});

describe("blog first (hard rule 5)", () => {
  it("social posts wait until the blog is published, then until its URL answers 200", async () => {
    await goLive(["blog", "x"]);
    const gh = githubRoutes();
    const xr = xRoutes();
    let head = 0;
    const heads = [404, 404, 200];
    const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "HEAD" && url === ARTICLE_URL) return new Response(null, { status: heads[Math.min(head++, 2)] });
      return url.includes("api.github.com") ? gh.fn(input, init) : xr.fn(input, init);
    };
    vi.stubGlobal("fetch", fetchFn);
    const { postId } = await seedPost({ platforms: ["blog", "x"] });
    await approveNow(postId);
    testEnqueued.length = 0;

    const xId = (await pubFor(postId, "x")).id;
    await publishVariant(xId); // blog still pending: defer
    expect((await pubFor(postId, "x")).status).toBe("pending");
    expect(xr.calls).toHaveLength(0);
    expect(testEnqueued).toHaveLength(1);
    expect(testEnqueued[0]!.name).toBe(JOBS.publishVariant);
    expect((testEnqueued[0]!.opts!.startAfter as Date).getTime()).toBeGreaterThan(Date.now());

    await publishVariant((await pubFor(postId, "blog")).id);
    expect((await pubFor(postId, "blog")).status).toBe("published");

    await publishVariant(xId);
    expect(head).toBe(3);
    expect(timing.sleep).toHaveBeenCalled();
    const pub = await pubFor(postId, "x");
    expect(pub.status).toBe("published");
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("published");
  });

  it("fails with a clear error when the article never answers 200", async () => {
    await goLive(["linkedin"]);
    const m = linkedinRoutes([404]);
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedWithLiveBlog(["linkedin"], {}, 20 * 60_000);
    await publishVariant((await pubFor(postId, "linkedin")).id);
    const pub = await pubFor(postId, "linkedin");
    expect(pub.status).toBe("failed");
    expect(pub.error).toMatch(/did not answer HTTP 200 within 15 minutes/);
    expect(m.calls.some((c) => c.url.includes("/rest/posts"))).toBe(false);
  });

  it("a live social post refuses to link to a dry-run blog", async () => {
    await goLive(["x"]);
    const m = xRoutes();
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedPost({ platforms: ["blog", "x"] });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "blog")).id); // blog is not live: dry run
    await publishVariant((await pubFor(postId, "x")).id);
    const pub = await pubFor(postId, "x");
    expect(pub.status).toBe("failed");
    expect(pub.error).toMatch(/dry run/);
    expect(m.calls).toHaveLength(0);
  });

  it("socials fail when the blog failed", async () => {
    const { postId } = await seedPost({ platforms: ["blog", "x"] });
    await approveNow(postId);
    await db()
      .update(schema.publications)
      .set({ status: "failed", attempts: 1, error: "boom" })
      .where(and(eq(schema.publications.postId, postId), eq(schema.publications.platform, "blog")));
    await publishVariant((await pubFor(postId, "x")).id);
    expect((await pubFor(postId, "x")).error).toMatch(/blog publication is failed/);
  });
});

describe("X publisher", () => {
  it("posts a thread as a reply chain with the image on the first post", async () => {
    await goLive(["x"]);
    const m = xRoutes();
    vi.stubGlobal("fetch", m.fn);
    const { postId } = await seedPost({
      kind: "social_only",
      platforms: ["x"],
      bodies: { x: "first post" },
      extras: { x: { thread: ["second post", "third post"] } },
    });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "x")).id);
    const tweets = m.calls.filter((c) => c.url.endsWith("/2/tweets")).map((c) => c.body);
    expect(tweets).toEqual([
      { text: "first post", media: { media_ids: ["media1"] } },
      { text: "second post", reply: { in_reply_to_tweet_id: "t1" } },
      { text: "third post", reply: { in_reply_to_tweet_id: "t2" } },
    ]);
    const upload = m.calls.find((c) => c.url.includes("media/upload"))!;
    expect(upload.body).toMatchObject({ media_category: "tweet_image" });
    expect(upload.headers.Authorization).toBe(`Bearer ${SECRETS.x}`);
    const writes = await db().select().from(schema.events).where(eq(schema.events.type, "x.write"));
    expect(writes).toHaveLength(3);
  });

  it("a thread that breaks halfway is unknown and keeps the first post id", async () => {
    await goLive(["x"]);
    vi.stubGlobal("fetch", xRoutes({ failAt: 2, failWith: 403 }).fn);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"], extras: { x: { thread: ["two", "three"] } } });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "x")).id);
    const pub = await pubFor(postId, "x");
    expect(pub.status).toBe("unknown");
    expect(pub.externalId).toBe("t1");
    expect(pub.error).toMatch(/1 of 3 posts are live/);
  });

  it("stops before the monthly write cap", async () => {
    await goLive(["x"]);
    const m = xRoutes();
    vi.stubGlobal("fetch", m.fn);
    await saveAccount("x", { meta: { monthlyWriteCap: 2 } });
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"], extras: { x: { thread: ["two", "three"] } } });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "x")).id);
    const pub = await pubFor(postId, "x");
    expect(pub.status).toBe("failed");
    expect(pub.error).toMatch(/monthly write cap/);
    expect(m.calls).toHaveLength(0);
  });

  it("refreshes an expiring OAuth 2.0 token and saves it", async () => {
    await goLive(["x"]);
    const m = xRoutes();
    vi.stubGlobal("fetch", m.fn);
    await saveAccount("x", { expiresAt: new Date(Date.now() + 60_000) });
    const { postId } = await seedPost({ kind: "social_only", platforms: ["x"] });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "x")).id);
    const token = m.calls.find((c) => c.url.includes("oauth2/token"))!;
    expect(token.body).toEqual({ grant_type: "refresh_token", refresh_token: "X-REFRESH", client_id: "cid" });
    const tweet = m.calls.find((c) => c.url.endsWith("/2/tweets"))!;
    expect(tweet.headers.Authorization).toBe("Bearer X-NEW-ACCESS");
    expect((await getSecret("x"))?.refreshToken).toBe("X-NEW-REFRESH");
    expect((await pubFor(postId, "x")).status).toBe("published");
  });
});

describe("Threads and Instagram containers", () => {
  it("Threads: creates a container, waits for FINISHED, publishes and reads the permalink", async () => {
    await goLive(["threads"]);
    const m = mockFetch([
      { method: "HEAD", match: "cdn.example.com", reply: () => new Response(null, { status: 200 }) },
      { method: "POST", match: "graph.threads.net/v1.0/tu1/threads_publish", reply: () => json({ id: "m1" }) },
      { method: "POST", match: "graph.threads.net/v1.0/tu1/threads", reply: () => json({ id: "c1" }) },
      { method: "GET", match: "graph.threads.net/v1.0/c1?fields=status", reply: (_c, n) => json({ status: n < 3 ? "IN_PROGRESS" : "FINISHED" }) },
      { method: "GET", match: "graph.threads.net/v1.0/m1?fields=permalink", reply: () => json({ permalink: "https://www.threads.com/@alex/post/abc" }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    const { postId, assets } = await seedPost({ kind: "social_only", platforms: ["threads"], bodies: { threads: "hello threads" } });
    const portrait = assets.find((a) => a.kind === "portrait")!;
    await db().update(schema.assets).set({ publicUrl: "https://cdn.example.com/p.png" }).where(eq(schema.assets.id, portrait.id));
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "threads")).id);
    const pub = await pubFor(postId, "threads");
    expect(pub.status).toBe("published");
    expect(pub.url).toBe("https://www.threads.com/@alex/post/abc");
    const create = m.calls.find((c) => c.url.endsWith("/tu1/threads"))!;
    // Threads takes the token as the access_token parameter: in the form body for POSTs, in the query for GETs.
    expect(create.body).toEqual({ media_type: "IMAGE", image_url: "https://cdn.example.com/p.png", text: "hello threads", access_token: SECRETS.threads });
    expect(create.headers.Authorization).toBeUndefined();
    const polls = m.calls.filter((c) => c.url.includes("c1?fields=status"));
    expect(polls).toHaveLength(3);
    expect(polls[0]!.url).toContain(`access_token=${SECRETS.threads}`);
    expect(m.calls.find((c) => c.url.includes("threads_publish"))!.body).toEqual({ creation_id: "c1", access_token: SECRETS.threads });
    noLeaks(pub.request);
  });

  it("Instagram: builds a carousel from slides, polls status_code, publishes", async () => {
    await goLive(["instagram"]);
    let child = 0;
    const m = mockFetch([
      { method: "HEAD", match: "cdn.example.com", reply: () => new Response(null, { status: 200 }) },
      { method: "POST", match: "graph.instagram.com/v26.0/ig1/media_publish", reply: () => json({ id: "igm1" }) },
      {
        method: "POST",
        match: "graph.instagram.com/v26.0/ig1/media",
        reply: (call) => json({ id: (call.body as Record<string, string>).media_type === "CAROUSEL" ? "parent" : `child${++child}` }),
      },
      { method: "GET", match: /graph\.instagram\.com\/v26\.0\/(child\d|parent)\?fields=status_code/, reply: (_c, n) => json({ status_code: n === 1 ? "IN_PROGRESS" : "FINISHED" }) },
      { method: "GET", match: "igm1?fields=permalink", reply: () => json({ permalink: "https://www.instagram.com/p/xyz/" }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    const { postId, assets } = await seedPost({ kind: "social_only", platforms: ["instagram"], mime: "image/jpeg", carouselSlides: 3 });
    for (const a of assets) await db().update(schema.assets).set({ publicUrl: `https://cdn.example.com/${a.id}.jpg` }).where(eq(schema.assets.id, a.id));
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "instagram")).id);
    const pub = await pubFor(postId, "instagram");
    expect(pub.error).toBeNull();
    expect(pub.status).toBe("published");
    expect(pub.url).toBe("https://www.instagram.com/p/xyz/");
    const creates = m.calls.filter((c) => c.url.endsWith("/ig1/media")).map((c) => c.body as Record<string, string>);
    expect(creates).toHaveLength(4);
    expect(creates.slice(0, 3).every((b) => b.is_carousel_item === "true")).toBe(true);
    expect(creates[3]).toMatchObject({ media_type: "CAROUSEL", children: "child1,child2,child3" });
    expect(m.calls.find((c) => c.url.includes("media_publish"))!.body).toEqual({ creation_id: "parent" });
    expect(m.calls.find((c) => c.url.includes("media_publish"))!.headers.Authorization).toBe(`Bearer ${SECRETS.instagram}`);
  });

  it("Instagram live refuses PNG images (JPEG only)", async () => {
    await goLive(["instagram"]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { postId } = await seedPost({ kind: "social_only", platforms: ["instagram"] });
    await approveNow(postId);
    await publishVariant((await pubFor(postId, "instagram")).id);
    expect((await pubFor(postId, "instagram")).error).toMatch(/JPEG only/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("newsletter (Listmonk)", () => {
  async function seedNewsletter() {
    const [n] = await db()
      .insert(schema.newsletters)
      .values({ weekStart: "2026-12-14", subject: "The Weekly Digest #1", preheader: "agents", bodyMd: "## This week\n\nHello.", status: "draft" })
      .returning();
    return n!;
  }

  it("sends only when approved with a matching hash", async () => {
    const s = await getSettings();
    await updateSetting("newsletter", { ...s.newsletter, listIds: [3] });
    await goLive(["newsletter"]);
    const m = mockFetch([
      { method: "GET", match: "news.example.com/api/templates", reply: () => json({ data: [{ id: 1, name: "Default campaign template", type: "campaign" }] }) },
      { method: "POST", match: "news.example.com/api/templates", reply: () => json({ data: { id: 7, name: "Postroom raw", type: "campaign" } }) },
      { method: "POST", match: "news.example.com/api/campaigns", reply: () => json({ data: { id: 42, status: "draft" } }) },
      { method: "GET", match: "news.example.com/api/campaigns/42", reply: () => json({ data: { id: 42, status: "draft" } }) },
      { method: "PUT", match: "news.example.com/api/campaigns/42/status", reply: () => json({ data: { id: 42, status: "running" } }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    const n = await seedNewsletter();
    // A draft (never approved, or approval taken back) is skipped quietly.
    await publishNewsletter(n.id);
    expect(m.calls).toHaveLength(0);

    await approveNewsletter(n.id, "web");
    await db().update(schema.newsletters).set({ bodyMd: "changed after approval" }).where(eq(schema.newsletters.id, n.id));
    await publishNewsletter(n.id);
    let [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.status).toBe("draft");
    expect(m.calls).toHaveLength(0);

    await approveNewsletter(n.id, "web");
    await publishNewsletter(n.id);
    [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.status).toBe("sent");
    expect(row!.externalId).toBe("42");
    const tpl = m.calls.find((c) => c.method === "POST" && c.url.endsWith("/api/templates"))!;
    expect(tpl.body).toMatchObject({ name: "Postroom raw", type: "campaign", body: '{{ template "content" . }}' });
    const create = m.calls.find((c) => c.method === "POST" && c.url.endsWith("/api/campaigns"))!;
    expect(create.headers.Authorization).toBe(`token api:${SECRETS.listmonk}`);
    expect(create.body).toMatchObject({ subject: "The Weekly Digest #1", lists: [3], type: "regular", messenger: "email", content_type: "html", template_id: 7 });
    const sent = create.body as { body: string; altbody: string };
    expect(sent.body).toContain('href="{{ UnsubscribeURL }}"');
    expect(sent.altbody).toContain("{{ UnsubscribeURL }}");
    expect(m.calls.find((c) => c.method === "PUT")!.body).toEqual({ status: "running" });

    const before = m.calls.length;
    await publishNewsletter(n.id);
    expect(m.calls.length).toBe(before);
    noLeaks(await db().select().from(schema.events));
  });

  it("sends to the issue's own lists, and an approval covers those lists", async () => {
    const s = await getSettings();
    await updateSetting("newsletter", { ...s.newsletter, listIds: [3] });
    await goLive(["newsletter"]);
    const m = mockFetch([
      { method: "GET", match: "news.example.com/api/templates", reply: () => json({ data: [{ id: 7, name: "Postroom raw", type: "campaign" }] }) },
      { method: "POST", match: "news.example.com/api/campaigns", reply: () => json({ data: { id: 43, status: "draft" } }) },
      { method: "GET", match: "news.example.com/api/campaigns/43", reply: () => json({ data: { id: 43, status: "draft" } }) },
      { method: "PUT", match: "news.example.com/api/campaigns/43/status", reply: () => json({ data: { id: 43, status: "running" } }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    const n = await seedNewsletter();
    await db().update(schema.newsletters).set({ listIds: [5, 9] }).where(eq(schema.newsletters.id, n.id));
    await approveNewsletter(n.id, "web");
    // Lists changed behind the approval's back: not sent.
    await db().update(schema.newsletters).set({ listIds: [5, 9, 11] }).where(eq(schema.newsletters.id, n.id));
    await publishNewsletter(n.id);
    let [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.status).toBe("draft");
    expect(m.calls).toHaveLength(0);

    await approveNewsletter(n.id, "web");
    await publishNewsletter(n.id);
    [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.status).toBe("sent");
    const create = m.calls.find((c) => c.method === "POST" && c.url.endsWith("/api/campaigns"))!;
    expect(create.body).toMatchObject({ lists: [5, 9, 11] });
  });

  it("a scheduled issue waits for its time, and cancelling stops it", async () => {
    const s = await getSettings();
    await updateSetting("newsletter", { ...s.newsletter, listIds: [3] });
    await goLive(["newsletter"]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const n = await seedNewsletter();
    const later = new Date(Date.now() + 3 * 3600_000);
    await db().update(schema.newsletters).set({ sendAt: later }).where(eq(schema.newsletters.id, n.id));
    const res = await approveFromApi(n.id, "web");
    expect(res.ok).toBe(true);
    const job = testEnqueued.find((j) => j.name === JOBS.newsletterSend)!;
    expect(job.opts.startAfter).toEqual(later);
    // A job that runs early (from an earlier approval) does nothing.
    await publishNewsletter(n.id);
    let [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.status).toBe("approved");
    expect(fetchSpy).not.toHaveBeenCalled();

    expect((await cancelNewsletter(n.id, "web")).ok).toBe(true);
    [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.status).toBe("draft");
    await db().update(schema.newsletters).set({ sendAt: new Date(Date.now() - 1000) }).where(eq(schema.newsletters.id, n.id));
    await publishNewsletter(n.id);
    [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.status).toBe("draft");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await cancelNewsletter(n.id, "web")).ok).toBe(false);
  });

  it("dry run never calls Listmonk", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const s = await getSettings();
    await updateSetting("newsletter", { ...s.newsletter, listIds: [3] });
    const n = await seedNewsletter();
    await approveNewsletter(n.id, "web");
    await publishNewsletter(n.id);
    const [row] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, n.id));
    expect(row!.externalId).toBe(`dry-run://newsletter/${n.id}`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
