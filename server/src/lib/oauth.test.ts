import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { getAccount, getSecret, publicAccount } from "./accounts.js";
import { setWebsiteFetch } from "./website.js";
import { OAuthError, finishSignIn, getApp, pickRedirectBase, saveApp, setOAuthFetch, startUrl } from "./oauth.js";

const BASE = "https://your-server.your-tailnet.ts.net:8443";
const CLIENT_SECRET = "SECRETMARK-client-secret-123456";
const TOKEN = "SECRETMARK-access-token-abcdef";

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
let calls: Call[] = [];

function stub(handler: (url: string, call: Call) => { status?: number; body: unknown }) {
  setOAuthFetch(async (url, init) => {
    const call: Call = { url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body ?? "" };
    calls.push(call);
    const r = handler(url, call);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  });
}

function stateOf(url: string): string {
  return new URL(url).searchParams.get("state")!;
}

beforeEach(async () => {
  await resetTestDb();
  calls = [];
});
afterEach(() => setOAuthFetch());
afterAll(async () => {
  await closeDb();
});

describe("pickRedirectBase", () => {
  it("prefers an https PUBLIC_URL, then the https browser origin", () => {
    expect(pickRedirectBase("https://postroom.example.com/", "https://other")).toBe("https://postroom.example.com");
    expect(pickRedirectBase("http://192.168.1.2:8085", `${BASE}/accounts`)).toBe(BASE);
  });
  it("refuses plain http", () => {
    expect(() => pickRedirectBase("http://192.168.1.2:8085", "http://192.168.1.2:8085")).toThrow(OAuthError);
  });
});

describe("saveApp", () => {
  it("needs a client id and, except for X, a secret", async () => {
    await expect(saveApp("linkedin", { clientSecret: "s", redirectBase: BASE })).rejects.toThrow(/client id/);
    await expect(saveApp("linkedin", { clientId: "id", redirectBase: BASE })).rejects.toThrow(/client secret/);
    await saveApp("x", { clientId: "x-id", redirectBase: BASE });
    expect(await getApp("x")).toEqual({ clientId: "x-id", clientSecret: "", redirectUri: `${BASE}/api/oauth/x/callback` });
  });
  it("keeps the saved secret when only the id changes", async () => {
    await saveApp("threads", { clientId: "t1", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    await saveApp("threads", { clientId: "t2", redirectBase: BASE });
    expect(await getApp("threads")).toMatchObject({ clientId: "t2", clientSecret: CLIENT_SECRET });
  });
});

describe("startUrl", () => {
  it("asks for the scopes Postroom posts with, and uses PKCE for X", async () => {
    await saveApp("linkedin", { clientId: "li-id", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    await saveApp("x", { clientId: "x-id", redirectBase: BASE });
    const li = new URL(await startUrl("linkedin"));
    expect(li.origin + li.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(li.searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(li.searchParams.get("redirect_uri")).toBe(`${BASE}/api/oauth/linkedin/callback`);
    expect(li.searchParams.get("code_challenge")).toBeNull();
    expect(li.toString()).not.toContain(CLIENT_SECRET);
    const x = new URL(await startUrl("x"));
    expect(x.searchParams.get("scope")).toContain("tweet.write");
    expect(x.searchParams.get("scope")).toContain("offline.access");
    expect(x.searchParams.get("code_challenge_method")).toBe("S256");
    expect(x.searchParams.get("state")).not.toBe(li.searchParams.get("state"));
  });
  it("says to set up the app first", async () => {
    await expect(startUrl("instagram")).rejects.toThrow(/developer app first/);
  });
});

describe("Google Analytics sign-in", () => {
  it("asks for read-only Analytics with offline access and PKCE", async () => {
    await saveApp("google_analytics", { clientId: "gid.apps.googleusercontent.com", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const url = new URL(await startUrl("google_analytics"));
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/analytics.readonly");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(`${BASE}/api/oauth/google_analytics/callback`);
  });

  it("saves the refresh token and the only property, never the access token", async () => {
    await saveApp("google_analytics", { clientId: "gid", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const state = stateOf(await startUrl("google_analytics"));
    stub((url) => {
      if (url.startsWith("https://oauth2.googleapis.com/token"))
        return { body: { access_token: TOKEN, refresh_token: "SECRETMARK-refresh", expires_in: 3599, scope: "openid email https://www.googleapis.com/auth/analytics.readonly" } };
      if (url.startsWith("https://openidconnect.googleapis.com")) return { body: { email: "me@example.com" } };
      if (url.startsWith("https://analyticsadmin.googleapis.com"))
        return { body: { accountSummaries: [{ displayName: "Me", propertySummaries: [{ property: "properties/123456", displayName: "My site" }] }] } };
      return { status: 404, body: {} };
    });
    setWebsiteFetch(async (url) =>
      new Response(JSON.stringify({ accountSummaries: [{ displayName: "Me", propertySummaries: [{ property: "properties/123456", displayName: "My site" }] }] }), { status: url.startsWith("https://analyticsadmin.googleapis.com") ? 200 : 404 }),
    );
    const r = await finishSignIn("google_analytics", "code-1", state).finally(() => setWebsiteFetch());
    expect(r.displayName).toBe("me@example.com");
    const secret = await getSecret("google_analytics");
    expect(secret?.refreshToken).toBe("SECRETMARK-refresh");
    expect(secret?.accessToken).toBeUndefined();
    const acc = await getAccount("google_analytics");
    expect(acc?.meta.propertyId).toBe("123456");
    expect(calls[0]!.body).toContain("code_verifier=");
  });

  it("refuses a sign-in without a refresh token", async () => {
    await saveApp("google_analytics", { clientId: "gid", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const state = stateOf(await startUrl("google_analytics"));
    stub(() => ({ body: { access_token: TOKEN, scope: "https://www.googleapis.com/auth/analytics.readonly" } }));
    await expect(finishSignIn("google_analytics", "code-1", state)).rejects.toThrow(/refresh token/);
  });
});

describe("finishSignIn", () => {
  it("saves LinkedIn with the person urn and a 60 day expiry", async () => {
    await saveApp("linkedin", { clientId: "li-id", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const state = stateOf(await startUrl("linkedin"));
    stub((url) =>
      url.includes("accessToken")
        ? { body: { access_token: TOKEN, expires_in: 5184000 } }
        : { body: { sub: "abc123", name: "Alex Rivera" } },
    );
    const r = await finishSignIn("linkedin", "code-1", state);
    expect(r.displayName).toBe("Alex Rivera");
    expect(calls[0]!.body).toContain("grant_type=authorization_code");
    expect(calls[1]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    const acc = await getAccount("linkedin");
    expect(acc?.meta).toMatchObject({ personUrn: "urn:li:person:abc123", connectedVia: "oauth" });
    expect(acc?.status).toBe("ok");
    const days = (acc!.expiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(59);
    expect(await getSecret("linkedin")).toMatchObject({ accessToken: TOKEN, clientId: "li-id" });
  });

  it("saves X with a refresh token and sends the PKCE verifier", async () => {
    await saveApp("x", { clientId: "x-id", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const start = new URL(await startUrl("x"));
    stub((url) =>
      url.endsWith("/oauth2/token")
        ? { body: { access_token: TOKEN, refresh_token: "refresh-1", expires_in: 7200 } }
        : { body: { data: { id: "42", username: "alex" } } },
    );
    const r = await finishSignIn("x", "code-x", start.searchParams.get("state")!);
    expect(r.displayName).toBe("@alex");
    const body = new URLSearchParams(calls[0]!.body);
    expect(body.get("code_verifier")?.length).toBeGreaterThan(40);
    expect(calls[0]!.headers.Authorization).toMatch(/^Basic /);
    expect(await getSecret("x")).toMatchObject({ accessToken: TOKEN, refreshToken: "refresh-1", clientId: "x-id", clientSecret: CLIENT_SECRET });
    expect((await getAccount("x"))?.meta).toMatchObject({ username: "alex", userId: "42" });
  });

  it("marks X as renewing itself only when X gives a refresh token, and records which scopes were granted", async () => {
    await saveApp("x", { clientId: "x-id", redirectBase: BASE });
    let start = new URL(await startUrl("x"));
    stub((url) =>
      url.endsWith("/oauth2/token")
        ? { body: { access_token: TOKEN, refresh_token: "refresh-1", expires_in: 7200, scope: "tweet.read tweet.write users.read media.write offline.access" } }
        : { body: { data: { id: "42", username: "alex" } } },
    );
    await finishSignIn("x", "code-x", start.searchParams.get("state")!);
    const pub = publicAccount((await getAccount("x"))!);
    expect(pub.renews).toBe(true);
    expect(JSON.stringify(pub)).not.toContain("refresh-1");

    // X without offline.access: no refresh token, so the 2 hour token can't renew.
    start = new URL(await startUrl("x"));
    stub((url) =>
      url.endsWith("/oauth2/token")
        ? { body: { access_token: TOKEN, expires_in: 7200, scope: "tweet.read tweet.write users.read" } }
        : { body: { data: { id: "42", username: "alex" } } },
    );
    await finishSignIn("x", "code-x2", start.searchParams.get("state")!);
    expect(publicAccount((await getAccount("x"))!).renews).toBe(false);
    const events = await getDb().select().from(schema.events);
    const connected = events.filter((e) => e.type === "oauth.connected").map((e) => e.data as Record<string, unknown>);
    expect(connected).toEqual([
      { platform: "x", renews: true, grantedScopes: "tweet.read tweet.write users.read media.write offline.access" },
      { platform: "x", renews: false, grantedScopes: "tweet.read tweet.write users.read" },
    ]);
    expect(JSON.stringify(connected)).not.toContain(TOKEN);
  });

  it("swaps Instagram's short token for a long one and saves the user id", async () => {
    await saveApp("instagram", { clientId: "ig-id", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const state = stateOf(await startUrl("instagram"));
    stub((url) => {
      if (url.startsWith("https://api.instagram.com/oauth/access_token")) return { body: { data: [{ access_token: "short", user_id: "777" }] } };
      if (url.includes("ig_exchange_token")) return { body: { access_token: TOKEN, expires_in: 5183944 } };
      return { body: { user_id: "17841", username: "alex.h" } };
    });
    const r = await finishSignIn("instagram", "code-ig", state);
    expect(r.displayName).toBe("@alex.h");
    expect((await getAccount("instagram"))?.meta).toMatchObject({ igUserId: "17841", apiHost: "graph.instagram.com" });
    expect(await getSecret("instagram")).toEqual({ accessToken: TOKEN });
  });

  it("swaps Threads' short token for a long one and saves the user id", async () => {
    await saveApp("threads", { clientId: "th-id", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const state = stateOf(await startUrl("threads"));
    stub((url) => {
      if (url.startsWith("https://graph.threads.net/oauth/access_token")) return { body: { access_token: "short", user_id: 9 } };
      if (url.includes("th_exchange_token")) return { body: { access_token: TOKEN, expires_in: 5183944 } };
      return { body: { id: "9001", username: "alex.h" } };
    });
    await finishSignIn("threads", "code-th", state);
    expect((await getAccount("threads"))?.meta).toMatchObject({ userId: "9001", username: "alex.h" });
    expect(await getSecret("threads")).toEqual({ accessToken: TOKEN });
  });

  it("uses each state once, only for its own platform", async () => {
    await saveApp("linkedin", { clientId: "li-id", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    await saveApp("x", { clientId: "x-id", redirectBase: BASE });
    const xState = stateOf(await startUrl("x"));
    await expect(finishSignIn("linkedin", "c", xState)).rejects.toThrow(/expired or was already used/);
    // The wrong-platform attempt used it up.
    await expect(finishSignIn("x", "c", xState)).rejects.toThrow(/expired or was already used/);
    await expect(finishSignIn("linkedin", "c", "made-up")).rejects.toThrow(/expired or was already used/);
    expect(calls).toHaveLength(0);
  });

  it("keeps secrets out of the error it shows", async () => {
    await saveApp("linkedin", { clientId: "li-id", clientSecret: CLIENT_SECRET, redirectBase: BASE });
    const state = stateOf(await startUrl("linkedin"));
    stub(() => ({ status: 400, body: { error: "invalid_request", error_description: `bad client_secret ${CLIENT_SECRET} for code secret-code` } }));
    const err = await finishSignIn("linkedin", "secret-code", state).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuthError);
    const msg = (err as Error).message;
    expect(msg).toContain("www.linkedin.com answered 400");
    expect(msg).not.toContain("SECRETMARK");
    expect(msg).not.toContain("secret-code");
    expect(await getAccount("linkedin")).toBeUndefined();
  });
});
