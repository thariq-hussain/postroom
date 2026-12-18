/**
 * "Test connection" for each account: one harmless, read-only request per kind.
 *
 * Nothing here ever posts, sends or changes anything on the remote side. The only local writes are the
 * account's status (setAccountStatus) and, when empty, a non-secret meta field the platform tells us
 * (LinkedIn person URN, Threads user id, Instagram user id, X username) so the account is fully set up.
 *
 * The request runs even while DRY_RUN is on, because it is a read. Tests inject fetch with
 * setAccountCheckFetch() (or vi.stubGlobal("fetch")). Details returned to the caller never contain a key,
 * a token or a full URL: they are built from status codes and short, scrubbed provider messages.
 */
import { ACCOUNT_KINDS, type AccountKind } from "../db/schema.js";
import { loadConfig } from "../config.js";
import { PROFILE_KINDS, refreshProfile, type ProfileKind } from "./profiles.js";
import { getAccount, getSecret, renewsItself, saveAccount, setAccountStatus, type AccountSecret } from "./accounts.js";
import { recordEvent } from "./events.js";
import { recordXCall } from "./x-usage.js";
import { scrub } from "./scrub.js";
import { checkCloudflare, checkSearchConsole, checkVercel, SiteError } from "./website.js";
import { checkGoogleAnalytics } from "./analytics.js";
import { checkBrevo } from "./brevo.js";

export { scrub };

export const TESTABLE_KINDS = [...ACCOUNT_KINDS, "telegram"] as const;
export type TestableKind = (typeof TESTABLE_KINDS)[number];

export type AccountTestResult = {
  ok: boolean;
  detail: string;
  /** True when no live check exists for this kind; the status is left as it was. */
  skipped?: boolean;
  /** Non-secret meta fields filled in from the platform's answer. */
  filled?: string[];
};

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

let fetchOverride: FetchLike | undefined;

/** For tests: replace fetch. Pass nothing to go back to the global fetch. */
export function setAccountCheckFetch(f?: FetchLike): void {
  fetchOverride = f;
}

const TIMEOUT_MS = 15_000;
const WARN_BEFORE_MS = 7 * 86_400_000;

class CheckError extends Error {}
class SkippedCheck extends Error {}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

type Got = { status: number; json: unknown };

/** GET a URL. Throws CheckError with a safe message (host and status only) on failure. */
async function get(url: string, headers: Record<string, string>, secrets: string[]): Promise<Got> {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return "the server";
    }
  })();
  const f = fetchOverride ?? (globalThis.fetch as unknown as FetchLike);
  let res: Response;
  try {
    res = await f(url, { method: "GET", headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new CheckError(`Could not reach ${host}.`);
  }
  let json: unknown = null;
  try {
    const text = await res.text();
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const why = res.status === 401 || res.status === 403 ? "the key or token was refused" : `the server answered ${res.status}`;
    const msg = providerMessage(json);
    throw new CheckError(`${host}: ${why} (HTTP ${res.status})${msg ? `: ${scrub(msg, secrets)}` : ""}.`);
  }
  return { status: res.status, json };
}

function providerMessage(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const j = json as Record<string, unknown>;
  const e = j.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  if (typeof j.message === "string") return j.message;
  if (typeof j.description === "string") return j.description;
  if (typeof j.detail === "string") return j.detail;
  if (typeof j.title === "string") return j.title;
  return "";
}

function obj(json: unknown): Record<string, unknown> {
  return json && typeof json === "object" ? (json as Record<string, unknown>) : {};
}

type Runner = (secret: AccountSecret, meta: Record<string, unknown>) => Promise<{ detail: string; meta?: Record<string, string> }>;

function need(secret: AccountSecret, ...fields: string[]): string[] {
  const missing = fields.filter((f) => !str(secret[f]));
  if (missing.length) throw new CheckError(`Missing ${missing.join(", ")}. Enter it in Accounts.`);
  return fields.map((f) => str(secret[f]));
}

const RUNNERS: Partial<Record<AccountKind, Runner>> = {
  async anthropic(s) {
    const [key] = need(s, "apiKey");
    const r = await get("https://api.anthropic.com/v1/models?limit=1", { "x-api-key": key!, "anthropic-version": "2023-06-01" }, [key!]);
    return { detail: `Works. Anthropic answered with ${(obj(r.json).data as unknown[] | undefined)?.length ?? 0} model(s).` };
  },
  async openai(s) {
    const [key] = need(s, "apiKey");
    const r = await get("https://api.openai.com/v1/models", { Authorization: `Bearer ${key}` }, [key!]);
    return { detail: `Works. OpenAI lists ${(obj(r.json).data as unknown[] | undefined)?.length ?? 0} models.` };
  },
  async gemini(s) {
    const [key] = need(s, "apiKey");
    await get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { "x-goog-api-key": key! }, [key!]);
    return { detail: "Works. Gemini answered." };
  },
  async perplexity(s) {
    need(s, "apiKey");
    // Perplexity has no free read-only endpoint; every chat call costs money. Leave it to the first research run.
    throw new SkippedCheck("Key is saved. Perplexity has no free test call, so it is checked on the first research run.");
  },
  async newsapi(s) {
    const [key] = need(s, "apiKey");
    const r = await get("https://newsapi.org/v2/top-headlines/sources?language=en", { "X-Api-Key": key! }, [key!]);
    return { detail: `Works. NewsAPI lists ${(obj(r.json).sources as unknown[] | undefined)?.length ?? 0} sources.` };
  },
  async github(s) {
    const token = str(s.token) || str(s.apiKey);
    if (!token) throw new CheckError("Missing token. Enter it in Accounts.");
    const r = await get("https://api.github.com/user", { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "postroom" }, [token]);
    return { detail: `Works. Signed in to GitHub as ${str(obj(r.json).login) || "?"}.` };
  },
  async linkedin(s, meta) {
    const [token] = need(s, "accessToken");
    const r = await get("https://api.linkedin.com/v2/userinfo", { Authorization: `Bearer ${token}` }, [token!]);
    const sub = str(obj(r.json).sub);
    const name = str(obj(r.json).name);
    const fill = sub && !str(meta.personUrn) ? { personUrn: `urn:li:person:${sub}` } : undefined;
    return { detail: `Works. Signed in to LinkedIn${name ? ` as ${name}` : ""}.`, meta: fill };
  },
  async x(s, meta) {
    const token = str(s.accessToken);
    if (!token) throw new CheckError(str(s.refreshToken) ? "No access token saved yet. Postroom gets one with the refresh token before the first post." : "Missing accessToken. Connect X in Accounts.");
    const r = await get("https://api.x.com/2/users/me", { Authorization: `Bearer ${token}` }, [token, str(s.refreshToken), str(s.clientSecret)]);
    const username = str(obj(obj(r.json).data).username);
    await recordXCall({ kind: "user-read", id: str(obj(obj(r.json).data).id) || username || "me" });
    return { detail: `Works. Signed in to X as @${username || "?"}.`, meta: username && str(meta.username) !== username ? { username } : undefined };
  },
  async threads(s, meta) {
    const [token] = need(s, "accessToken");
    const r = await get("https://graph.threads.net/v1.0/me?fields=id,username", { Authorization: `Bearer ${token}` }, [token!]);
    const id = str(obj(r.json).id);
    return { detail: `Works. Signed in to Threads as @${str(obj(r.json).username) || "?"}.`, meta: id && !str(meta.userId) ? { userId: id } : undefined };
  },
  async instagram(s, meta) {
    const [token] = need(s, "accessToken");
    const host = /^graph\.(instagram|facebook)\.com$/.test(str(meta.apiHost)) ? str(meta.apiHost) : "graph.instagram.com";
    const version = /^v\d+\.\d+$/.test(str(meta.graphVersion)) ? `/${str(meta.graphVersion)}` : "";
    if (host === "graph.instagram.com") {
      const r = await get(`https://${host}${version}/me?fields=user_id,username`, { Authorization: `Bearer ${token}` }, [token!]);
      const id = str(obj(r.json).user_id) || str(obj(r.json).id);
      return { detail: `Works. Signed in to Instagram as @${str(obj(r.json).username) || "?"}.`, meta: id && !str(meta.igUserId) ? { igUserId: id } : undefined };
    }
    const r = await get(`https://${host}${version}/me?fields=id,name`, { Authorization: `Bearer ${token}` }, [token!]);
    const note = str(meta.igUserId) ? "" : " Set igUserId (your Instagram business account id) in Accounts.";
    return { detail: `Works. Facebook token for ${str(obj(r.json).name) || "?"}.${note}` };
  },
  async listmonk(s) {
    const [url, username, token] = need(s, "url", "username", "token");
    if (!/^https?:\/\//i.test(url!)) throw new CheckError("The Listmonk url must start with http:// or https://.");
    const base = url!.replace(/\/+$/, "");
    const r = await get(`${base}/api/lists?per_page=1`, { Authorization: `token ${username}:${token}` }, [token!, username!]);
    const total = obj(obj(r.json).data).total;
    return { detail: `Works. Listmonk has ${typeof total === "number" ? total : "?"} list(s).` };
  },
  async reddit() {
    throw new SkippedCheck("Reddit sources read public pages, so no login is needed.");
  },
  async imap() {
    throw new SkippedCheck("There is no test for mail sources yet.");
  },
  search_console: (s, meta) => site(() => checkSearchConsole(s, meta)),
  cloudflare: (s, meta) => site(() => checkCloudflare(s, meta)),
  vercel: (s, meta) => site(() => checkVercel(s, meta)),
  google_analytics: (s, meta) => site(() => checkGoogleAnalytics(s, meta)),
  brevo: (s) => site(() => checkBrevo(s)),
};

/** The website checks throw SiteError; turn it into the same safe CheckError the others use. */
async function site(run: () => Promise<{ detail: string; meta?: Record<string, string> }>) {
  try {
    return await run();
  } catch (err) {
    throw new CheckError(err instanceof SiteError ? err.message : "The test failed.");
  }
}

async function testTelegram(): Promise<AccountTestResult> {
  const cfg = loadConfig();
  const token = cfg.TELEGRAM_BOT_TOKEN.trim();
  if (!token) return { ok: false, detail: "TELEGRAM_BOT_TOKEN is not set in .env." };
  try {
    const me = await get(`https://api.telegram.org/bot${token}/getMe`, {}, [token]);
    const username = str(obj(obj(me.json).result).username);
    if (!cfg.TELEGRAM_CHAT_ID.trim()) return { ok: false, detail: `Bot @${username || "?"} works, but TELEGRAM_CHAT_ID is not set in .env.` };
    try {
      await get(`https://api.telegram.org/bot${token}/getChat?chat_id=${encodeURIComponent(cfg.TELEGRAM_CHAT_ID.trim())}`, {}, [token]);
    } catch {
      return { ok: false, detail: `Bot @${username || "?"} works, but it can't see your chat yet. Open the bot in Telegram and press Start.` };
    }
    return { ok: true, detail: `Works. Bot @${username || "?"} can reach your chat.` };
  } catch (err) {
    return { ok: false, detail: err instanceof CheckError ? scrub(err.message, [token]) : "The test failed." };
  }
}

/** Run the read-only check for one account. Does not change anything. */
export async function testAccount(kind: TestableKind): Promise<AccountTestResult & { meta?: Record<string, string> }> {
  if (kind === "telegram") return testTelegram();
  const runner = RUNNERS[kind];
  if (!runner) return { ok: false, skipped: true, detail: "There is no test for this account yet." };
  let secret: AccountSecret | undefined;
  try {
    secret = await getSecret(kind);
  } catch {
    return { ok: false, detail: "The saved key could not be read. Was APP_SECRET changed? Enter the key again." };
  }
  if (!secret) return { ok: false, detail: "Not connected yet." };
  const acc = await getAccount(kind);
  const secrets = Object.values(secret).map((v) => str(v));
  try {
    const r = await runner(secret, acc?.meta ?? {});
    return { ok: true, detail: scrub(r.detail, secrets), meta: r.meta };
  } catch (err) {
    if (err instanceof SkippedCheck) return { ok: true, skipped: true, detail: err.message };
    if (err instanceof CheckError) return { ok: false, detail: scrub(err.message, secrets) };
    return { ok: false, detail: "The test failed for an unexpected reason." };
  }
}

/** Test, record the status (and any meta the platform told us), and log an event. Never posts. */
export async function testAndRecord(kind: TestableKind): Promise<AccountTestResult> {
  const result = await testAccount(kind);
  const filled = result.meta ? Object.keys(result.meta) : [];
  if (kind !== "telegram") {
    const acc = await getAccount(kind);
    if (acc?.secretEnc) {
      if (result.meta && filled.length) await saveAccount(kind, { meta: result.meta });
      if (!result.skipped) {
        const left = acc.expiresAt ? acc.expiresAt.getTime() - Date.now() : Infinity;
        if (!result.ok) await setAccountStatus(kind, "error", result.detail);
        // X keeps itself signed in with its refresh token: the short access token's expiry is not the account's.
        else if (renewsItself(acc)) await setAccountStatus(kind, "ok");
        else if (left <= 0) await setAccountStatus(kind, "expired", "The token works now, but its saved expiry date has passed. Update it.");
        else if (left <= WARN_BEFORE_MS) await setAccountStatus(kind, "expiring");
        else await setAccountStatus(kind, "ok");
      } else if (result.ok) {
        await setAccountStatus(kind, acc.status === "error" || acc.status === "unset" ? "ok" : (acc.status as "ok" | "expiring" | "expired"));
      }
      // A working social sign-in: refresh the name and picture the post previews show.
      if (result.ok && !result.skipped && (PROFILE_KINDS as readonly string[]).includes(kind)) await refreshProfile(kind as ProfileKind);
    }
  }
  await recordEvent({ actor: "web", type: "account.tested", entity: "account", level: result.ok ? "info" : "warn", data: { kind, ok: result.ok, skipped: Boolean(result.skipped), filled } });
  return { ok: result.ok, detail: result.detail, ...(result.skipped ? { skipped: true } : {}), ...(filled.length ? { filled } : {}) };
}
