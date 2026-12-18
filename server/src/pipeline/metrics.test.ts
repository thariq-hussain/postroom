import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { getAccount, getSecret, saveAccount } from "../lib/accounts.js";
import { json, mockFetch, seedPost } from "../publishers/testkit.js";
import { checkAccounts, pullMetrics } from "./metrics.js";
import { setNotifier } from "./publish.js";

const db = () => getDb();
const DAY = 86_400_000;

beforeEach(resetTestDb);
afterEach(() => {
  vi.unstubAllGlobals();
  setNotifier(undefined);
});
afterAll(closeDb);

describe("pullMetrics", () => {
  it("stores metrics for real publications of the last 14 days only", async () => {
    await saveAccount("x", { secret: { accessToken: "X-TOKEN" }, expiresAt: new Date(Date.now() + DAY) });
    const { postId, variantIds } = await seedPost({ kind: "social_only", platforms: ["x"] });
    const base = { variantId: variantIds.x!, postId, platform: "x" as const, contentHash: "h", status: "published" as const };
    const [live] = await db()
      .insert(schema.publications)
      .values({ ...base, idempotencyKey: "a", dryRun: false, externalId: "t1", publishedAt: new Date() })
      .returning();
    await db().insert(schema.publications).values({ ...base, idempotencyKey: "b", dryRun: true, externalId: "dry-run-2", publishedAt: new Date() });
    await db().insert(schema.publications).values({ ...base, idempotencyKey: "c", dryRun: false, externalId: "old", publishedAt: new Date(Date.now() - 20 * DAY) });
    const m = mockFetch([
      {
        method: "GET",
        match: "api.x.com/2/tweets/t1?tweet.fields=public_metrics",
        reply: () => json({ data: { id: "t1", public_metrics: { impression_count: 900, like_count: 12, reply_count: 3, retweet_count: 2, quote_count: 1 } } }),
      },
    ]);
    vi.stubGlobal("fetch", m.fn);
    expect(await pullMetrics()).toEqual({ updated: 1 });
    const rows = await db().select().from(schema.metrics);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ publicationId: live!.id, impressions: 900, likes: 12, comments: 3, reposts: 3 });
    expect(m.calls[0]!.headers.Authorization).toBe("Bearer X-TOKEN");
    // Not again within the hour.
    expect(await pullMetrics()).toEqual({ updated: 0 });
  });
});

describe("checkAccounts", () => {
  it("refreshes an old Threads token, warns before expiry, marks expired accounts", async () => {
    const notices = vi.fn();
    setNotifier(notices);
    await saveAccount("threads", {
      secret: { accessToken: "TH-OLD" },
      meta: { userId: "tu1", tokenIssuedAt: new Date(Date.now() - 51 * DAY).toISOString() },
      expiresAt: new Date(Date.now() + 9 * DAY),
    });
    await saveAccount("linkedin", { secret: { accessToken: "LI" }, meta: { personUrn: "urn:li:person:abc" }, expiresAt: new Date(Date.now() + 3 * DAY) });
    await saveAccount("x", { secret: { accessToken: "X" }, expiresAt: new Date(Date.now() - DAY) });
    await saveAccount("listmonk", { secret: { url: "https://news.example.com", username: "api", token: "LM" } });
    const m = mockFetch([
      { method: "GET", match: "graph.threads.net/refresh_access_token?grant_type=th_refresh_token", reply: () => json({ access_token: "TH-NEW", token_type: "bearer", expires_in: 5_184_000 }) },
      { method: "GET", match: "graph.threads.net/v1.0/me?fields=id,username", reply: () => json({ id: "tu1", username: "alex" }) },
      { method: "GET", match: "api.linkedin.com/v2/userinfo", reply: () => json({ sub: "abc" }) },
      { method: "GET", match: "api.x.com/2/users/me", reply: () => json({ data: { id: "1", username: "alex" } }) },
      { method: "GET", match: "news.example.com/api/lists", reply: () => json({ data: { total: 2, results: [] } }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    await checkAccounts();

    expect((await getSecret("threads"))?.accessToken).toBe("TH-NEW");
    const threads = await getAccount("threads");
    expect(threads!.status).toBe("ok");
    expect(threads!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 59 * DAY);
    expect(Date.now() - new Date(threads!.meta.tokenIssuedAt as string).getTime()).toBeLessThan(60_000);
    expect(m.calls.find((c) => c.url.includes("/me?"))!.url).toContain("access_token=TH-NEW");

    expect((await getAccount("linkedin"))!.status).toBe("expiring");
    expect((await getAccount("x"))!.status).toBe("expired");
    expect((await getAccount("listmonk"))!.status).toBe("ok");
    expect((await getAccount("github"))).toBeUndefined();

    const warn = await db().select().from(schema.events).where(eq(schema.events.type, "account.expiring"));
    expect(warn).toHaveLength(1);
    expect(warn[0]!.level).toBe("warn");
    expect(notices).toHaveBeenCalledWith(expect.stringContaining("linkedin account token expires in 3 days"), expect.objectContaining({ kind: "account" }));
    // Tokens never reach the audit log.
    const all = JSON.stringify(await db().select().from(schema.events));
    expect(all).not.toContain("TH-NEW");
    expect(all).not.toContain("TH-OLD");
  });

  it("does not refresh a fresh Threads token", async () => {
    await saveAccount("threads", {
      secret: { accessToken: "TH" },
      meta: { userId: "tu1", tokenIssuedAt: new Date(Date.now() - 10 * DAY).toISOString() },
      expiresAt: new Date(Date.now() + 50 * DAY),
    });
    const m = mockFetch([{ method: "GET", match: "graph.threads.net/v1.0/me", reply: () => json({ id: "tu1", username: "alex" }) }]);
    vi.stubGlobal("fetch", m.fn);
    await checkAccounts();
    expect(m.calls).toHaveLength(1);
    expect((await getAccount("threads"))!.status).toBe("ok");
  });

  it("keeps a renewable X token ok instead of warning every day", async () => {
    const notices = vi.fn();
    setNotifier(notices);
    await saveAccount("x", { secret: { accessToken: "X", refreshToken: "XR", clientId: "cid" }, expiresAt: new Date(Date.now() + 60 * 60_000) });
    const m = mockFetch([{ method: "GET", match: "api.x.com/2/users/me", reply: () => json({ data: { id: "1", username: "alex" } }) }]);
    vi.stubGlobal("fetch", m.fn);
    await checkAccounts();
    expect((await getAccount("x"))!.status).toBe("ok");
    expect(await db().select().from(schema.events).where(eq(schema.events.type, "account.expiring"))).toHaveLength(0);
    expect(notices).not.toHaveBeenCalled();
  });

  it("refreshes a LinkedIn token near expiry when a refresh token and app credentials are stored", async () => {
    await saveAccount("linkedin", {
      secret: { accessToken: "LI-OLD", refreshToken: "LI-R", clientId: "lcid", clientSecret: "LI-APP-SECRET" },
      meta: { personUrn: "urn:li:person:abc" },
      expiresAt: new Date(Date.now() + 5 * DAY),
    });
    const m = mockFetch([
      {
        method: "POST",
        match: "www.linkedin.com/oauth/v2/accessToken",
        reply: () => json({ access_token: "LI-NEW", expires_in: 5_184_000, refresh_token: "LI-R2", refresh_token_expires_in: 31_536_000 }),
      },
      { method: "GET", match: "api.linkedin.com/v2/userinfo", reply: () => json({ sub: "abc" }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    await checkAccounts();
    expect(m.calls[0]!.body).toEqual({ grant_type: "refresh_token", refresh_token: "LI-R", client_id: "lcid", client_secret: "LI-APP-SECRET" });
    expect(m.calls[1]!.headers.Authorization).toBe("Bearer LI-NEW");
    const secret = (await getSecret("linkedin")) as Record<string, string>;
    expect(secret.accessToken).toBe("LI-NEW");
    expect(secret.refreshToken).toBe("LI-R2");
    expect(secret.clientSecret).toBe("LI-APP-SECRET");
    const li = await getAccount("linkedin");
    expect(li!.status).toBe("ok");
    expect(li!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 59 * DAY);
    const all = JSON.stringify(await db().select().from(schema.events));
    expect(all).not.toContain("LI-NEW");
    expect(all).not.toContain("LI-APP-SECRET");
  });

  it("leaves a LinkedIn token without a refresh token alone and warns", async () => {
    await saveAccount("linkedin", { secret: { accessToken: "LI" }, meta: { personUrn: "urn:li:person:abc" }, expiresAt: new Date(Date.now() + 5 * DAY) });
    const m = mockFetch([{ method: "GET", match: "api.linkedin.com/v2/userinfo", reply: () => json({ sub: "abc" }) }]);
    vi.stubGlobal("fetch", m.fn);
    await checkAccounts();
    expect(m.calls).toHaveLength(1);
    expect((await getAccount("linkedin"))!.status).toBe("expiring");
  });

  it("reads the GitHub token expiry header", async () => {
    await saveAccount("github", { secret: { token: "GH" } });
    const m = mockFetch([
      {
        method: "GET",
        match: "api.github.com/repos/example-user/example-blog",
        reply: () => json({ permissions: { push: true } }, 200, { "github-authentication-token-expiration": "2027-03-01 10:00:00 UTC" }),
      },
    ]);
    vi.stubGlobal("fetch", m.fn);
    await checkAccounts();
    const gh = await getAccount("github");
    expect(gh!.status).toBe("ok");
    expect(gh!.expiresAt!.toISOString()).toBe("2027-03-01T10:00:00.000Z");
  });
});

describe("timeLeftText", () => {
  it("says hours or minutes instead of 0 days", async () => {
    const { timeLeftText } = await import("./metrics.js");
    expect(timeLeftText(3 * 86_400_000 + 5)).toBe("3 days");
    expect(timeLeftText(86_400_000)).toBe("1 day");
    expect(timeLeftText(110 * 60_000)).toBe("1 hour");
    expect(timeLeftText(5 * 3_600_000)).toBe("5 hours");
    expect(timeLeftText(20 * 60_000)).toBe("20 minutes");
    expect(timeLeftText(5_000)).toBe("1 minute");
  });
});
