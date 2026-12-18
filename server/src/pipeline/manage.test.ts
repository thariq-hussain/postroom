import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setConfigForTests } from "../config.js";
import { closeDb, getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { saveAccount } from "../lib/accounts.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { timing } from "../publishers/http.js";
import { json, mockFetch, seedPost } from "../publishers/testkit.js";
import { deletePublication, editPublication, manageInfo } from "./manage.js";

const db = () => getDb();

function live(dryRunEnv = false) {
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media", DRY_RUN: dryRunEnv ? "true" : "false" });
}

async function connect(igHost = "graph.instagram.com") {
  const future = new Date(Date.now() + 30 * 86_400_000);
  await saveAccount("github", { secret: { token: "GH" } });
  await saveAccount("linkedin", { secret: { accessToken: "LI" }, meta: { personUrn: "urn:li:person:abc" }, expiresAt: future });
  await saveAccount("x", { secret: { accessToken: "XT" }, meta: { username: "alex" }, expiresAt: future });
  await saveAccount("threads", { secret: { accessToken: "TH" }, meta: { userId: "tu1", tokenIssuedAt: new Date().toISOString() }, expiresAt: future });
  await saveAccount("instagram", { secret: { accessToken: "IG" }, meta: { igUserId: "ig1", apiHost: igHost }, expiresAt: future });
}

async function publication(platform: Platform, opts: { dryRun?: boolean; externalId?: string; raw?: unknown } = {}) {
  const { postId, variantIds } = await seedPost({ status: "published" });
  const [p] = await db()
    .insert(schema.publications)
    .values({
      postId,
      variantId: variantIds[platform]!,
      platform,
      idempotencyKey: `k-${postId}-${platform}`,
      contentHash: "h",
      status: "published",
      dryRun: opts.dryRun ?? false,
      externalId: opts.externalId ?? null,
      response: opts.raw ? { raw: opts.raw } : null,
      publishedAt: new Date(),
    })
    .returning();
  return p!;
}

const reload = async (id: number) => (await db().select().from(schema.publications).where(eq(schema.publications.id, id)))[0]!;

beforeEach(async () => {
  await resetTestDb();
  live();
  vi.spyOn(timing, "sleep").mockResolvedValue(undefined);
  await connect();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await closeDb();
});

describe("manage live posts", () => {
  it("edits a LinkedIn post with a partial update and keeps the new text", async () => {
    const pub = await publication("linkedin", { externalId: "urn:li:share:123" });
    const f = mockFetch([{ method: "POST", match: "/rest/posts/urn%3Ali%3Ashare%3A123", reply: () => json(null, 204) }]);
    vi.stubGlobal("fetch", f.fn);
    const r = await editPublication(pub.id, "New text #agents", "web");
    expect(r).toEqual({ ok: true, message: "Updated on LinkedIn." });
    expect(f.calls[0]!.headers["X-RestLi-Method"]).toBe("PARTIAL_UPDATE");
    expect(f.calls[0]!.body).toEqual({ patch: { $set: { commentary: "New text {hashtag|\\#|agents}" } } });
    const row = await reload(pub.id);
    expect(row.liveText).toBe("New text #agents");
    expect(row.editedAt).not.toBeNull();
    expect((await manageInfo(pub.id))!.text).toBe("New text #agents");
  });

  it("deletes every post of an X thread, last first", async () => {
    const pub = await publication("x", { externalId: "111", raw: { ids: ["111", "222", "333"] } });
    const f = mockFetch([{ method: "DELETE", match: /\/2\/tweets\/\d+$/, reply: () => json({ data: { deleted: true } }) }]);
    vi.stubGlobal("fetch", f.fn);
    const r = await deletePublication(pub.id, "web");
    expect(r.ok).toBe(true);
    expect(f.calls.map((c) => c.url.split("/").pop())).toEqual(["333", "222", "111"]);
    const row = await reload(pub.id);
    expect(row.status).toBe("deleted");
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, pub.postId));
    expect(post!.status).toBe("published");
  });

  it("refuses edits where the platform does not allow them", async () => {
    const pub = await publication("x", { externalId: "111" });
    const r = await editPublication(pub.id, "changed", "web");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/X doesn't let apps edit posts/);
  });

  it("deletes on Instagram only for Facebook Login accounts", async () => {
    const pub = await publication("instagram", { externalId: "m1" });
    expect((await manageInfo(pub.id))!.caps.delete).toBe(false);
    const r = await deletePublication(pub.id, "web");
    expect(r.ok).toBe(false);
    await connect("graph.facebook.com");
    const f = mockFetch([{ method: "DELETE", match: "graph.facebook.com/v26.0/m1", reply: () => json({ success: true }) }]);
    vi.stubGlobal("fetch", f.fn);
    expect((await deletePublication(pub.id, "web")).ok).toBe(true);
  });

  it("explains a Threads permission refusal in plain words and changes nothing", async () => {
    const pub = await publication("threads", { externalId: "t1" });
    vi.stubGlobal("fetch", mockFetch([{ method: "DELETE", match: "graph.threads.net/v1.0/t1", reply: () => json({ error: { message: "missing threads_delete" } }, 403) }]).fn);
    const r = await deletePublication(pub.id, "web");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/threads_delete/);
    expect((await reload(pub.id)).status).toBe("published");
  });

  it("edits the blog article body and keeps its frontmatter", async () => {
    const pub = await publication("blog", { externalId: "abc" });
    const existing = '---\ntitle: "Old"\ndate: 2026-12-01\n---\n\nOld body\n';
    const f = mockFetch([
      { method: "GET", match: "/contents/", reply: () => json({ encoding: "base64", content: Buffer.from(existing).toString("base64"), sha: "s1" }) },
      { method: "PUT", match: "/contents/", reply: () => json({ commit: { sha: "c2" } }) },
    ]);
    vi.stubGlobal("fetch", f.fn);
    const r = await editPublication(pub.id, "New body", "web");
    expect(r.ok).toBe(true);
    const put = f.calls.find((c) => c.method === "PUT")!.body as { content: string; sha: string };
    expect(put.sha).toBe("s1");
    expect(Buffer.from(put.content, "base64").toString()).toBe('---\ntitle: "Old"\ndate: 2026-12-01\n---\n\nNew body\n');
  });

  it("removes the blog article and its images in one commit", async () => {
    const pub = await publication("blog", { externalId: "abc", raw: { files: [{ path: "public/images/a/banner.png" }] } });
    const f = mockFetch([
      { method: "GET", match: "/contents/", reply: () => json({ sha: "x" }) },
      { method: "GET", match: "/git/ref/heads/", reply: () => json({ object: { sha: "head" } }) },
      { method: "GET", match: "/git/commits/head", reply: () => json({ tree: { sha: "t0" } }) },
      { method: "POST", match: "/git/trees", reply: () => json({ sha: "t1" }) },
      { method: "POST", match: "/git/commits", reply: () => json({ sha: "c1" }) },
      { method: "PATCH", match: "/git/refs/heads/", reply: () => json({}) },
    ]);
    vi.stubGlobal("fetch", f.fn);
    expect((await deletePublication(pub.id, "web")).ok).toBe(true);
    const tree = (f.calls.find((c) => c.url.endsWith("/git/trees"))!.body as { tree: { path: string; sha: null }[] }).tree;
    expect(tree.map((t) => t.sha)).toEqual([null, null]);
    expect(tree.map((t) => t.path)).toContain("public/images/a/banner.png");
  });

  it("never touches a live post while test mode or the kill switch is on", async () => {
    const pub = await publication("linkedin", { externalId: "urn:li:share:1" });
    vi.stubGlobal("fetch", mockFetch([]).fn);
    live(true);
    expect((await deletePublication(pub.id, "web")).message).toMatch(/Test mode is on/);
    live(false);
    const s = await getSettings();
    await updateSetting("platforms", { ...s.platforms, killSwitch: true });
    expect((await editPublication(pub.id, "x", "web")).message).toMatch(/kill switch/);
    expect((await reload(pub.id)).status).toBe("published");
  });

  it("changes only the record for a test post", async () => {
    live(true);
    const pub = await publication("x", { dryRun: true });
    vi.stubGlobal("fetch", mockFetch([]).fn);
    const r = await deletePublication(pub.id, "web");
    expect(r).toEqual({ ok: true, message: "Removed. This was a test post, so nothing live changed." });
    expect((await deletePublication(pub.id, "web")).message).toMatch(/already deleted/);
  });
});
