/**
 * "Sign in with ..." for the four social platforms.
 *
 * Postroom is self-hosted, so each platform needs a one-time developer app of the owner's own. Its client id and
 * secret are saved (encrypted) as a separate account kind (linkedin_app, x_app, instagram_app, threads_app),
 * so disconnecting the platform keeps the app and the owner can sign in again with one tap.
 *
 * Flow: GET /api/oauth/:platform/start (needs a session) makes a single-use state (and a PKCE verifier for X),
 * then sends the browser to the platform. The platform sends the browser back to
 * /api/oauth/:platform/callback (no session needed: the unguessable single-use state is the proof), which
 * swaps the code for tokens, reads who signed in, saves the platform account and returns to /accounts.
 *
 * The redirect address is fixed when the app is saved (meta.redirectUri) so it always matches what is
 * registered with the platform. It is https (Meta requires it) and only the owner's browser follows it, so the server
 * does not need to be reachable from the internet.
 *
 * Endpoints, checked 2026-12-16:
 *   LinkedIn  authorize www.linkedin.com/oauth/v2/authorization, token www.linkedin.com/oauth/v2/accessToken,
 *             who api.linkedin.com/v2/userinfo (OpenID Connect). Scopes openid profile w_member_social.
 *             60 day token; personal apps get no refresh token, so the owner signs in again before day 60.
 *   X         authorize x.com/i/oauth2/authorize (PKCE S256), token api.x.com/2/oauth2/token,
 *             who api.x.com/2/users/me. Scopes tweet.read tweet.write users.read media.write offline.access.
 *   Instagram authorize www.instagram.com/oauth/authorize, token api.instagram.com/oauth/access_token, then
 *             graph.instagram.com/access_token?grant_type=ig_exchange_token (60 days, refreshed by the daily check),
 *             who graph.instagram.com/me?fields=user_id,username. Scopes instagram_business_basic,
 *             instagram_business_content_publish.
 *   Threads   authorize threads.net/oauth/authorize, token graph.threads.net/oauth/access_token, then
 *             graph.threads.net/access_token?grant_type=th_exchange_token (60 days, refreshed by the daily check),
 *             who graph.threads.net/v1.0/me?fields=id,username. Scopes threads_basic, threads_content_publish.
 */
import { refreshProfile } from "./profiles.js";
import { createHash } from "node:crypto";
import type { AccountKind } from "../db/schema.js";
import { getAccount, getSecret, saveAccount } from "./accounts.js";
import { randomToken } from "./crypto.js";
import { recordEvent } from "./events.js";
import { recordXCall } from "./x-usage.js";
import { scrub } from "./scrub.js";
import { listGaProperties, pickProperty, type GaProperty } from "./analytics.js";

export const OAUTH_PLATFORMS = ["linkedin", "x", "instagram", "threads", "google_analytics"] as const;
export type OAuthPlatform = (typeof OAUTH_PLATFORMS)[number];

export const APP_KIND: Record<OAuthPlatform, AccountKind> = {
  linkedin: "linkedin_app",
  x: "x_app",
  instagram: "instagram_app",
  threads: "threads_app",
  google_analytics: "google_analytics_app",
};

type Provider = {
  authorizeUrl: string;
  scopes: string[];
  scopeSep: string;
  pkce: boolean;
  /** Extra query parameters for the sign-in address. */
  extra?: Record<string, string>;
};

export const PROVIDERS: Record<OAuthPlatform, Provider> = {
  linkedin: { authorizeUrl: "https://www.linkedin.com/oauth/v2/authorization", scopes: ["openid", "profile", "w_member_social"], scopeSep: " ", pkce: false },
  x: { authorizeUrl: "https://x.com/i/oauth2/authorize", scopes: ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"], scopeSep: " ", pkce: true },
  instagram: { authorizeUrl: "https://www.instagram.com/oauth/authorize", scopes: ["instagram_business_basic", "instagram_business_content_publish"], scopeSep: ",", pkce: false },
  threads: { authorizeUrl: "https://threads.net/oauth/authorize", scopes: ["threads_basic", "threads_content_publish"], scopeSep: ",", pkce: false },
  // offline + consent so Google always returns a refresh token; read-only Analytics access only.
  google_analytics: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    scopes: ["openid", "email", "https://www.googleapis.com/auth/analytics.readonly"],
    scopeSep: " ",
    pkce: true,
    extra: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
  },
};

export class OAuthError extends Error {}

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;
let fetchOverride: FetchLike | undefined;
/** For tests: replace fetch. Pass nothing to go back to the global fetch. */
export function setOAuthFetch(f?: FetchLike): void {
  fetchOverride = f;
}

// ---- pending sign-ins -----------------------------------------------------------------------------------

const STATE_TTL_MS = 15 * 60_000;
type Pending = { platform: OAuthPlatform; verifier?: string; createdAt: number };
const pending = new Map<string, Pending>();

function sweep(now = Date.now()) {
  for (const [k, v] of pending) if (now - v.createdAt > STATE_TTL_MS) pending.delete(k);
}

/** Takes a state once. Unknown, used or expired states return undefined. */
export function takeState(state: string, platform: OAuthPlatform): Pending | undefined {
  sweep();
  const p = pending.get(state);
  if (!p) return undefined;
  pending.delete(state);
  return p.platform === platform ? p : undefined;
}

// ---- the developer app ------------------------------------------------------------------------------------

export type AppInfo = { clientId: string; clientSecret: string; redirectUri: string };

export function redirectUriFor(base: string, platform: OAuthPlatform): string {
  return `${base.replace(/\/+$/, "")}/api/oauth/${platform}/callback`;
}

/** The https origin the redirect goes to: PUBLIC_URL when it is https, else the address the owner is using now. */
export function pickRedirectBase(publicUrl: string, browserOrigin: string | undefined): string {
  const ok = (u: string | undefined) => {
    if (!u) return "";
    try {
      const url = new URL(u);
      return url.protocol === "https:" ? url.origin : "";
    } catch {
      return "";
    }
  };
  const base = ok(publicUrl) || ok(browserOrigin);
  if (!base) throw new OAuthError("Open Postroom at its https address to set this up. Platforms only send you back to an https address.");
  return base;
}

export async function getApp(platform: OAuthPlatform): Promise<AppInfo | undefined> {
  const acc = await getAccount(APP_KIND[platform]);
  const secret = await getSecret(APP_KIND[platform]);
  const clientId = typeof secret?.clientId === "string" ? secret.clientId : "";
  const clientSecret = typeof secret?.clientSecret === "string" ? secret.clientSecret : "";
  const redirectUri = typeof acc?.meta.redirectUri === "string" ? acc.meta.redirectUri : "";
  if (!clientId || !redirectUri) return undefined;
  return { clientId, clientSecret, redirectUri };
}

export async function saveApp(platform: OAuthPlatform, input: { clientId?: string; clientSecret?: string; redirectBase: string }): Promise<void> {
  const secret: Record<string, string> = {};
  if (input.clientId?.trim()) secret.clientId = input.clientId.trim();
  if (input.clientSecret?.trim()) secret.clientSecret = input.clientSecret.trim();
  const existing = await getSecret(APP_KIND[platform]);
  if (!existing?.clientId && !secret.clientId) throw new OAuthError("Enter the app's client id.");
  // X allows public clients (no secret); the others always need the secret.
  if (platform !== "x" && !existing?.clientSecret && !secret.clientSecret) throw new OAuthError("Enter the app's client secret.");
  await saveAccount(APP_KIND[platform], {
    ...(Object.keys(secret).length ? { secret } : {}),
    meta: { redirectUri: redirectUriFor(input.redirectBase, platform) },
    displayName: `${platform} developer app`,
  });
  await recordEvent({ actor: "web", type: "oauth.app_saved", data: { platform, fields: Object.keys(secret) } });
}

// ---- start --------------------------------------------------------------------------------------------------

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The platform's sign-in address for a new single-use state. */
export async function startUrl(platform: OAuthPlatform): Promise<string> {
  const app = await getApp(platform);
  if (!app) throw new OAuthError(`Set up the ${label(platform)} developer app first.`);
  const p = PROVIDERS[platform];
  sweep();
  const state = randomToken(24);
  const entry: Pending = { platform, createdAt: Date.now() };
  const q = new URLSearchParams({
    response_type: "code",
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    scope: p.scopes.join(p.scopeSep),
    state,
    ...(p.extra ?? {}),
  });
  if (p.pkce) {
    entry.verifier = randomToken(48);
    q.set("code_challenge", b64url(createHash("sha256").update(entry.verifier).digest()));
    q.set("code_challenge_method", "S256");
  }
  pending.set(state, entry);
  return `${p.authorizeUrl}?${q.toString()}`;
}

// ---- callback -------------------------------------------------------------------------------------------------

async function call(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, secrets: string[]): Promise<Record<string, unknown>> {
  const f = fetchOverride ?? (globalThis.fetch as unknown as FetchLike);
  const host = new URL(url).host;
  let res: Response;
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new OAuthError(`Could not reach ${host}.`);
  }
  const text = await res.text().catch(() => "");
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  if (!res.ok) {
    const err = json.error as { message?: unknown } | string | undefined;
    const msg =
      (typeof json.error_description === "string" && json.error_description) ||
      (typeof err === "object" && typeof err?.message === "string" && err.message) ||
      (typeof err === "string" && err) ||
      (typeof json.error_message === "string" && json.error_message) ||
      (typeof json.detail === "string" && json.detail) ||
      "";
    throw new OAuthError(`${host} answered ${res.status}${msg ? `: ${scrub(String(msg), secrets).slice(0, 200)}` : ""}`);
  }
  return json;
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

function label(p: OAuthPlatform): string {
  return { linkedin: "LinkedIn", x: "X", instagram: "Instagram", threads: "Threads", google_analytics: "Google" }[p];
}

export type Connected = { platform: OAuthPlatform; displayName: string };

/** Swaps the code for tokens, finds out who signed in and saves the platform account. */
export async function finishSignIn(platform: OAuthPlatform, code: string, state: string): Promise<Connected> {
  const entry = takeState(state, platform);
  if (!entry) throw new OAuthError("This sign-in link has expired or was already used. Tap the button again.");
  const app = await getApp(platform);
  if (!app) throw new OAuthError(`The ${label(platform)} developer app is not set up.`);
  const secrets = [app.clientSecret, code].filter(Boolean);
  const now = new Date();

  if (platform === "linkedin") {
    const t = await call(
      "https://www.linkedin.com/oauth/v2/accessToken",
      { method: "POST", headers: FORM, body: form({ grant_type: "authorization_code", code, redirect_uri: app.redirectUri, client_id: app.clientId, client_secret: app.clientSecret }) },
      secrets,
    );
    const token = str(t.access_token);
    if (!token) throw new OAuthError("LinkedIn did not return a token.");
    secrets.push(token);
    const me = await call("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${token}` } }, secrets);
    const sub = str(me.sub);
    if (!sub) throw new OAuthError("LinkedIn did not say who signed in.");
    const name = str(me.name) || [str(me.given_name), str(me.family_name)].filter(Boolean).join(" ");
    const expiresIn = Number(t.expires_in) || 60 * 86400;
    await saveAccount("linkedin", {
      secret: { accessToken: token, clientId: app.clientId, clientSecret: app.clientSecret, ...(str(t.refresh_token) ? { refreshToken: str(t.refresh_token) } : {}) },
      // Scope names only, never a token: the publisher posts a first comment only when comment access was granted.
      meta: { personUrn: `urn:li:person:${sub}`, grantedScopes: str(t.scope), connectedVia: "oauth", connectedAt: now.toISOString() },
      displayName: name,
      expiresAt: new Date(now.getTime() + expiresIn * 1000),
    });
    await refreshProfile("linkedin", token);
    return done(platform, name);
  }

  if (platform === "x") {
    const headers: Record<string, string> = { ...FORM };
    if (app.clientSecret) headers.Authorization = `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`;
    const t = await call(
      "https://api.x.com/2/oauth2/token",
      { method: "POST", headers, body: form({ grant_type: "authorization_code", code, redirect_uri: app.redirectUri, code_verifier: entry.verifier ?? "", client_id: app.clientId }) },
      secrets,
    );
    const token = str(t.access_token);
    if (!token) throw new OAuthError("X did not return a token.");
    secrets.push(token, str(t.refresh_token));
    const me = await call("https://api.x.com/2/users/me", { headers: { Authorization: `Bearer ${token}` } }, secrets);
    const data = (me.data ?? {}) as Record<string, unknown>;
    const username = str(data.username);
    await recordXCall({ kind: "user-read", id: str(data.id) || username || "me" });
    const expiresIn = Number(t.expires_in) || 7200;
    await saveAccount("x", {
      secret: { accessToken: token, refreshToken: str(t.refresh_token), clientId: app.clientId, ...(app.clientSecret ? { clientSecret: app.clientSecret } : {}) },
      meta: { username, userId: str(data.id), connectedVia: "oauth", connectedAt: now.toISOString() },
      displayName: username ? `@${username}` : str(data.name),
      expiresAt: new Date(now.getTime() + expiresIn * 1000),
    });
    await refreshProfile("x", token);
    // Record whether X gave a refresh token and which scopes it granted (names only, never a token):
    // without offline.access the 2 hour access token can't renew and the account drops after 2 hours.
    return done(platform, username ? `@${username}` : "your X account", {
      renews: Boolean(str(t.refresh_token)),
      grantedScopes: str(t.scope),
    });
  }

  if (platform === "google_analytics") {
    const t = await call(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: FORM,
        body: form({ grant_type: "authorization_code", code, redirect_uri: app.redirectUri, client_id: app.clientId, client_secret: app.clientSecret, code_verifier: entry.verifier ?? "" }),
      },
      secrets,
    );
    const token = str(t.access_token);
    const refreshToken = str(t.refresh_token);
    if (!token) throw new OAuthError("Google did not return a token.");
    if (!refreshToken) throw new OAuthError("Google did not return a refresh token. Remove Postroom under Third-party connections in your Google account, then sign in again.");
    secrets.push(token, refreshToken);
    if (!str(t.scope).includes("analytics.readonly")) throw new OAuthError("Google did not grant Analytics access. Sign in again and tick the Analytics box.");
    const me = await call("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${token}` } }, secrets);
    const email = str(me.email);
    let properties: GaProperty[] = [];
    try {
      properties = await listGaProperties(token);
    } catch {
      properties = [];
    }
    const prop = pickProperty("", properties);
    await saveAccount("google_analytics", {
      secret: { refreshToken, clientId: app.clientId, clientSecret: app.clientSecret },
      meta: {
        email,
        ...(prop ? { propertyId: prop.id, propertyName: prop.name } : {}),
        properties: properties.slice(0, 50).map((p) => ({ id: p.id, name: p.name, account: p.account })),
        connectedVia: "oauth",
        connectedAt: now.toISOString(),
      },
      displayName: email,
    });
    return done(platform, email || "your Google account", { properties: properties.length });
  }

  if (platform === "instagram") {
    const t = await call(
      "https://api.instagram.com/oauth/access_token",
      { method: "POST", headers: FORM, body: form({ client_id: app.clientId, client_secret: app.clientSecret, grant_type: "authorization_code", redirect_uri: app.redirectUri, code }) },
      secrets,
    );
    const first = Array.isArray(t.data) ? ((t.data[0] ?? {}) as Record<string, unknown>) : t;
    const short = str(first.access_token);
    if (!short) throw new OAuthError("Instagram did not return a token.");
    secrets.push(short);
    const long = await call(
      `https://graph.instagram.com/access_token?${form({ grant_type: "ig_exchange_token", client_secret: app.clientSecret, access_token: short })}`,
      {},
      secrets,
    );
    const token = str(long.access_token);
    if (!token) throw new OAuthError("Instagram did not return a long-lived token.");
    secrets.push(token);
    const me = await call("https://graph.instagram.com/me?fields=user_id,username", { headers: { Authorization: `Bearer ${token}` } }, secrets);
    const username = str(me.username);
    const igUserId = str(me.user_id) || str(first.user_id) || str(me.id);
    const expiresIn = Number(long.expires_in) || 60 * 86400;
    await saveAccount("instagram", {
      secret: { accessToken: token },
      meta: { igUserId, username, apiHost: "graph.instagram.com", tokenIssuedAt: now.toISOString(), connectedVia: "oauth", connectedAt: now.toISOString() },
      displayName: username ? `@${username}` : "",
      expiresAt: new Date(now.getTime() + expiresIn * 1000),
    });
    await refreshProfile("instagram", token);
    return done(platform, username ? `@${username}` : "your Instagram account");
  }

  // threads
  const t = await call(
    "https://graph.threads.net/oauth/access_token",
    { method: "POST", headers: FORM, body: form({ client_id: app.clientId, client_secret: app.clientSecret, grant_type: "authorization_code", redirect_uri: app.redirectUri, code }) },
    secrets,
  );
  const short = str(t.access_token);
  if (!short) throw new OAuthError("Threads did not return a token.");
  secrets.push(short);
  const long = await call(
    `https://graph.threads.net/access_token?${form({ grant_type: "th_exchange_token", client_secret: app.clientSecret, access_token: short })}`,
    {},
    secrets,
  );
  const token = str(long.access_token);
  if (!token) throw new OAuthError("Threads did not return a long-lived token.");
  secrets.push(token);
  const me = await call(`https://graph.threads.net/v1.0/me?${form({ fields: "id,username", access_token: token })}`, {}, secrets);
  const username = str(me.username);
  const expiresIn = Number(long.expires_in) || 60 * 86400;
  await saveAccount("threads", {
    secret: { accessToken: token },
    meta: { userId: str(me.id) || str(t.user_id), username, tokenIssuedAt: now.toISOString(), connectedVia: "oauth", connectedAt: now.toISOString() },
    displayName: username ? `@${username}` : "",
    expiresAt: new Date(now.getTime() + expiresIn * 1000),
  });
  await refreshProfile("threads", token);
  return done(platform, username ? `@${username}` : "your Threads account");
}

async function done(platform: OAuthPlatform, who: string, extra: Record<string, unknown> = {}): Promise<Connected> {
  await recordEvent({ actor: "web", type: "oauth.connected", entity: "account", data: { platform, ...extra } });
  return { platform, displayName: who };
}

/** Where the browser goes after the callback: Postroom's Accounts page on the same origin as the redirect. */
export function backToAccounts(redirectUri: string | undefined, q: Record<string, string>): string {
  let origin = "";
  try {
    origin = redirectUri ? new URL(redirectUri).origin : "";
  } catch {
    origin = "";
  }
  return `${origin}/accounts?${new URLSearchParams(q).toString()}#account-${q.connected ?? q.oauth_error ?? ""}`;
}
