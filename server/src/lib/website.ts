/**
 * Website numbers for the command hub: Google Search Console, Cloudflare and Vercel Web Analytics.
 *
 * Everything here is a read. Each source is optional: a source that is not connected, or that fails, is
 * reported with a short, safe reason and the others still show. Details never contain a key, a token or a
 * full URL. Results are cached in memory for a while so opening the page does not hit three APIs each time.
 *
 * Credentials are entered by the user in Accounts:
 *  - search_console: secret.serviceAccountJson (a Google service account key file), meta.siteUrl
 *  - cloudflare: secret.apiToken (Analytics read), meta.zoneId (zone id, or the domain name)
 *  - vercel: secret.token, meta.teamId (optional), meta.projectIds (optional, comma separated)
 */
import { createSign } from "node:crypto";
import { getSecret, getAccount, type AccountSecret } from "./accounts.js";
import { scrub } from "./scrub.js";
import { appTz } from "./tz.js";

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

let fetchOverride: FetchLike | undefined;

/** For tests: replace fetch. Pass nothing to go back to the global fetch. */
export function setWebsiteFetch(f?: FetchLike): void {
  fetchOverride = f;
}

const TIMEOUT_MS = 20_000;
const CACHE_MS = 20 * 60_000;

export class SiteError extends Error {}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}
function num(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
}
function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function providerMessage(json: unknown): string {
  const j = obj(json);
  const e = j.error;
  if (typeof e === "string") return str(j.error_description) || e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  const errors = arr(j.errors);
  if (errors.length && typeof obj(errors[0]).message === "string") return str(obj(errors[0]).message);
  if (typeof j.message === "string") return j.message;
  return "";
}

/** One HTTP call. Throws SiteError with host and status only, plus a scrubbed provider message. */
export async function call(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, secrets: string[]): Promise<unknown> {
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
    res = await f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new SiteError(`Could not reach ${host}.`);
  }
  let json: unknown = null;
  try {
    const text = await res.text();
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const why = res.status === 401 || res.status === 403 ? "access was refused" : res.status === 404 ? "it was not found" : `the server answered ${res.status}`;
    const msg = providerMessage(json);
    const err = new SiteError(`${host}: ${why} (HTTP ${res.status})${msg ? `: ${scrub(msg, secrets)}` : ""}.`);
    (err as SiteError & { status?: number }).status = res.status;
    throw err;
  }
  return json;
}

// --- dates ------------------------------------------------------------------------------------------

/** YYYY-MM-DD in the app time zone for an instant. */
export function localDate(d: Date, tz: string = appTz()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function addDays(date: string, n: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export type Range = { start: string; end: string; prevStart: string; prevEnd: string };

/** The last `days` days ending today (app time zone), and the same number of days before that. */
export function rangeFor(days: number, now: Date = new Date()): Range {
  const end = localDate(now);
  const start = addDays(end, -(days - 1));
  return { start, end, prevStart: addDays(start, -days), prevEnd: addDays(start, -1) };
}

// --- Google Search Console ---------------------------------------------------------------------------

type ServiceAccount = { client_email: string; private_key: string };

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** Read the key file the user pasted or picked. Only the two fields we need are kept. */
export function parseServiceAccount(raw: unknown): ServiceAccount {
  let j: Record<string, unknown>;
  try {
    j = obj(typeof raw === "string" ? JSON.parse(raw) : raw);
  } catch {
    throw new SiteError("The Search Console key file is not valid JSON. Pick the .json key file again in Accounts.");
  }
  const client_email = str(j.client_email);
  const private_key = str(j.private_key);
  if (!client_email || !private_key.includes("PRIVATE KEY")) {
    throw new SiteError("The key file has no client_email or private_key. Use a service account key (JSON) from Google Cloud.");
  }
  return { client_email, private_key };
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

/** Swap a signed JWT for a short-lived, read-only access token. */
export async function googleAccessToken(sa: ServiceAccount, now: Date = new Date(), scope: string = GSC_SCOPE): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600 }));
  let signature: string;
  try {
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${claim}`);
    signature = b64url(signer.sign(sa.private_key));
  } catch {
    throw new SiteError("The private key in the Search Console key file could not be used. Download a new key file.");
  }
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claim}.${signature}` }).toString();
  const json = await call(GOOGLE_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body }, [sa.private_key]);
  const token = str(obj(json).access_token);
  if (!token) throw new SiteError("Google did not return an access token.");
  return token;
}

/** The properties this service account can read in Search Console. */
export async function listSearchConsoleSites(token: string): Promise<{ siteUrl: string; permissionLevel: string }[]> {
  const json = await call("https://www.googleapis.com/webmasters/v3/sites", { headers: { Authorization: `Bearer ${token}` } }, [token]);
  return arr(obj(json).siteEntry)
    .map((e) => ({ siteUrl: str(obj(e).siteUrl), permissionLevel: str(obj(e).permissionLevel) }))
    .filter((e) => e.siteUrl && e.permissionLevel !== "siteUnverifiedUser");
}

type GscRow = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number };

async function gscQuery(token: string, siteUrl: string, body: Record<string, unknown>): Promise<GscRow[]> {
  const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const json = await call(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, [token]);
  return arr(obj(json).rows).map((r) => {
    const o = obj(r);
    return { keys: arr(o.keys).map(str), clicks: num(o.clicks), impressions: num(o.impressions), ctr: num(o.ctr), position: num(o.position) };
  });
}

// --- Cloudflare --------------------------------------------------------------------------------------

const CF_QUERY = `query ($zone: String!, $since: Date!, $until: Date!) {
  viewer {
    zones(filter: { zoneTag: $zone }) {
      httpRequests1dGroups(limit: 400, filter: { date_geq: $since, date_leq: $until }, orderBy: [date_ASC]) {
        dimensions { date }
        sum { requests pageViews }
        uniq { uniques }
      }
    }
  }
}`;

const ZONE_ID = /^[a-f0-9]{32}$/i;

/** A zone id as given, or looked up from a domain name (needs Zone read on the token). */
export async function cloudflareZoneId(token: string, zone: string): Promise<{ id: string; name?: string }> {
  const z = zone.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!z) throw new SiteError("Missing the Cloudflare zone. Enter the zone id or your domain in Accounts.");
  if (ZONE_ID.test(z)) return { id: z };
  const json = await call(`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(z)}`, { headers: { Authorization: `Bearer ${token}` } }, [token]);
  const first = obj(arr(obj(json).result)[0]);
  const id = str(first.id);
  if (!id) throw new SiteError(`Cloudflare has no zone named ${z} for this token. Enter the zone id instead (Overview page, right side).`);
  return { id, name: str(first.name) || z };
}

export type CfDay = { date: string; requests: number; pageViews: number; visitors: number };

export async function cloudflareDays(token: string, zoneId: string, since: string, until: string): Promise<CfDay[]> {
  const json = await call(
    "https://api.cloudflare.com/client/v4/graphql",
    { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ query: CF_QUERY, variables: { zone: zoneId, since, until } }) },
    [token],
  );
  const errors = arr(obj(json).errors);
  if (errors.length) throw new SiteError(`Cloudflare: ${scrub(str(obj(errors[0]).message) || "the query was refused", [token])}.`);
  const zones = arr(obj(obj(obj(json).data).viewer).zones);
  if (!zones.length) throw new SiteError("Cloudflare returned no data for this zone. Check that the token can read analytics for it.");
  return arr(obj(zones[0]).httpRequests1dGroups).map((g) => {
    const o = obj(g);
    return { date: str(obj(o.dimensions).date), requests: num(obj(o.sum).requests), pageViews: num(obj(o.sum).pageViews), visitors: num(obj(o.uniq).uniques) };
  });
}

// --- Vercel ------------------------------------------------------------------------------------------

function teamQs(teamId: string): string {
  return teamId ? `&teamId=${encodeURIComponent(teamId)}` : "";
}

export async function vercelProjects(token: string, teamId: string): Promise<{ id: string; name: string }[]> {
  const json = await call(`https://api.vercel.com/v9/projects?limit=100${teamQs(teamId)}`, { headers: { Authorization: `Bearer ${token}` } }, [token]);
  return arr(obj(json).projects)
    .map((p) => ({ id: str(obj(p).id), name: str(obj(p).name) }))
    .filter((p) => p.id);
}

/** Vercel names the count fields differently across versions; take the first one that is there. */
function rowViews(r: Record<string, unknown>): number {
  for (const k of ["pageviews", "pageViews", "visits", "count", "total", "value"]) if (typeof r[k] === "number" || (typeof r[k] === "string" && r[k] !== "" && Number.isFinite(Number(r[k])))) return num(r[k]);
  return 0;
}
function rowVisitors(r: Record<string, unknown>): number {
  for (const k of ["visitors", "uniqueVisitors", "devices", "uniques"]) if (r[k] !== undefined) return num(r[k]);
  return 0;
}

export type VercelDay = { date: string; pageViews: number; visitors: number };

/** Daily page views for one project. Returns null when Web Analytics is not turned on for it. */
export async function vercelDays(token: string, teamId: string, projectId: string, since: string, until: string): Promise<VercelDay[] | null> {
  const qs = `projectId=${encodeURIComponent(projectId)}&by=day&since=${since}T00:00:00Z&until=${until}T23:59:59Z&limit=400${teamQs(teamId)}`;
  try {
    const json = await call(`https://api.vercel.com/v1/query/web-analytics/visits/aggregate?${qs}`, { headers: { Authorization: `Bearer ${token}` } }, [token]);
    return arr(obj(json).data).map((r) => {
      const o = obj(r);
      const date = (str(o.timestamp) || str(o.day) || str(o.date)).slice(0, 10);
      return { date, pageViews: rowViews(o), visitors: rowVisitors(o) };
    });
  } catch (err) {
    if ((err as { status?: number }).status === 404) return null;
    throw err;
  }
}

// --- the report --------------------------------------------------------------------------------------

export type SourceState = { connected: boolean; ok: boolean; detail: string };

export type SiteTotals = {
  visitors: number;
  pageViews: number;
  requests: number;
  vercelViews: number;
  vercelVisitors: number;
  searchClicks: number;
  searchImpressions: number;
  /** Click rate from search, 0-1. */
  searchCtr: number;
  /** Average position, weighted by impressions. 0 when unknown. */
  searchPosition: number;
};

export type SiteDayRow = { date: string } & Omit<SiteTotals, "searchCtr" | "searchPosition">;

export type SearchQueryRow = { query: string; clicks: number; impressions: number; ctr: number; position: number };
export type SearchPageRow = { page: string; path: string; clicks: number; impressions: number; position: number; postId?: number };

export type WebsiteReport = {
  days: number;
  range: Range;
  generatedAt: string;
  sources: { search_console: SourceState & { site?: string }; cloudflare: SourceState & { zone?: string }; vercel: SourceState & { projects?: { name: string; pageViews: number; visitors: number; on: boolean }[] } };
  current: SiteTotals;
  previous: SiteTotals;
  series: SiteDayRow[];
  topQueries: SearchQueryRow[];
  topPages: SearchPageRow[];
  /** Searches where you show up on page one or two but few people click: good topics for a post or a better title. */
  opportunities: SearchQueryRow[];
};

function emptyTotals(): SiteTotals {
  return { visitors: 0, pageViews: 0, requests: 0, vercelViews: 0, vercelVisitors: 0, searchClicks: 0, searchImpressions: 0, searchCtr: 0, searchPosition: 0 };
}

function emptyDay(date: string): SiteDayRow {
  return { date, visitors: 0, pageViews: 0, requests: 0, vercelViews: 0, vercelVisitors: 0, searchClicks: 0, searchImpressions: 0 };
}

async function secretAndMeta(kind: "search_console" | "cloudflare" | "vercel"): Promise<{ secret?: AccountSecret; meta: Record<string, unknown> }> {
  let secret: AccountSecret | undefined;
  try {
    secret = await getSecret(kind);
  } catch {
    throw new SiteError("The saved key could not be read. Was APP_SECRET changed? Enter the key again in Accounts.");
  }
  const acc = await getAccount(kind);
  return { secret, meta: (acc?.meta ?? {}) as Record<string, unknown> };
}

function failText(err: unknown): string {
  return err instanceof SiteError ? err.message : "It failed for an unexpected reason.";
}

/** Pick out search terms worth writing about: seen often, ranked 4 to 20, clicked rarely. */
export function findOpportunities(rows: SearchQueryRow[], limit = 5): SearchQueryRow[] {
  return rows
    .filter((r) => r.impressions >= 20 && r.position >= 4 && r.position <= 20 && r.ctr < 0.05)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, limit);
}

export type PostSlugs = Map<string, number>;

/** Build the report. `slugs` maps blog slugs to post ids, so top pages can link back to their post. */
export async function buildWebsiteReport(days: number, slugs: PostSlugs = new Map(), now: Date = new Date()): Promise<WebsiteReport> {
  const range = rangeFor(days, now);
  const inCurrent = (d: string) => d >= range.start && d <= range.end;
  const inPrevious = (d: string) => d >= range.prevStart && d <= range.prevEnd;

  const byDate = new Map<string, SiteDayRow>();
  for (let d = range.start; d <= range.end; d = addDays(d, 1)) byDate.set(d, emptyDay(d));
  const current = emptyTotals();
  const previous = emptyTotals();
  const report: WebsiteReport = {
    days,
    range,
    generatedAt: now.toISOString(),
    sources: {
      search_console: { connected: false, ok: false, detail: "Not connected yet." },
      cloudflare: { connected: false, ok: false, detail: "Not connected yet." },
      vercel: { connected: false, ok: false, detail: "Not connected yet." },
    },
    current,
    previous,
    series: [],
    topQueries: [],
    topPages: [],
    opportunities: [],
  };

  const add = (date: string, f: (row: SiteDayRow | SiteTotals) => void) => {
    if (inCurrent(date)) {
      f(current);
      const row = byDate.get(date);
      if (row) f(row);
    } else if (inPrevious(date)) f(previous);
  };

  const gsc = (async () => {
    const st = report.sources.search_console;
    try {
      const { secret, meta } = await secretAndMeta("search_console");
      if (!secret) return;
      st.connected = true;
      const sa = parseServiceAccount(secret.serviceAccountJson);
      const token = await googleAccessToken(sa, now);
      let siteUrl = str(meta.siteUrl);
      if (!siteUrl) {
        const sites = await listSearchConsoleSites(token);
        if (sites.length !== 1) throw new SiteError(sites.length ? "This key can read more than one site. Enter the site in Accounts." : "This key can't read any site yet. Add its email as a user in Search Console.");
        siteUrl = sites[0]!.siteUrl;
      }
      st.site = siteUrl;
      const base = { dataState: "all", type: "web" };
      const [daysRows, queries, pages, prevAll] = await Promise.all([
        gscQuery(token, siteUrl, { ...base, startDate: range.prevStart, endDate: range.end, dimensions: ["date"], rowLimit: 1000 }),
        gscQuery(token, siteUrl, { ...base, startDate: range.start, endDate: range.end, dimensions: ["query"], rowLimit: 250 }),
        gscQuery(token, siteUrl, { ...base, startDate: range.start, endDate: range.end, dimensions: ["page"], rowLimit: 25 }),
        gscQuery(token, siteUrl, { ...base, startDate: range.prevStart, endDate: range.prevEnd, rowLimit: 1 }),
      ]);
      let posW = 0;
      for (const r of daysRows) {
        const date = r.keys[0] ?? "";
        add(date, (t) => {
          t.searchClicks += r.clicks;
          t.searchImpressions += r.impressions;
        });
        if (inCurrent(date)) posW += r.position * r.impressions;
      }
      current.searchCtr = current.searchImpressions ? current.searchClicks / current.searchImpressions : 0;
      current.searchPosition = current.searchImpressions ? posW / current.searchImpressions : 0;
      const p = prevAll[0];
      if (p) {
        previous.searchCtr = p.ctr;
        previous.searchPosition = p.position;
      }
      const qRows: SearchQueryRow[] = queries.map((r) => ({ query: r.keys[0] ?? "", clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })).filter((r) => r.query);
      report.topQueries = [...qRows].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 10);
      report.opportunities = findOpportunities(qRows);
      report.topPages = pages.slice(0, 10).map((r) => {
        const page = r.keys[0] ?? "";
        let path = page;
        try {
          path = new URL(page).pathname;
        } catch {
          /* keep as is */
        }
        const last = path.replace(/\/+$/, "").split("/").pop() ?? "";
        const postId = slugs.get(last);
        return { page, path: path || "/", clicks: r.clicks, impressions: r.impressions, position: r.position, ...(postId ? { postId } : {}) };
      });
      st.ok = true;
      st.detail = "Search data can be two or three days behind.";
    } catch (err) {
      st.ok = false;
      st.detail = failText(err);
    }
  })();

  const cf = (async () => {
    const st = report.sources.cloudflare;
    try {
      const { secret, meta } = await secretAndMeta("cloudflare");
      if (!secret) return;
      st.connected = true;
      const token = str(secret.apiToken);
      if (!token) throw new SiteError("Missing the API token. Enter it in Accounts.");
      const zone = await cloudflareZoneId(token, str(meta.zoneId));
      st.zone = zone.name ?? str(meta.zoneId);
      const rows = await cloudflareDays(token, zone.id, range.prevStart, range.end);
      for (const r of rows) {
        add(r.date, (t) => {
          t.visitors += r.visitors;
          t.pageViews += r.pageViews;
          t.requests += r.requests;
        });
      }
      st.ok = true;
      st.detail = "Visitors are unique IP addresses, so bots are included.";
    } catch (err) {
      st.ok = false;
      st.detail = failText(err);
    }
  })();

  const vc = (async () => {
    const st = report.sources.vercel;
    try {
      const { secret, meta } = await secretAndMeta("vercel");
      if (!secret) return;
      st.connected = true;
      const token = str(secret.token);
      if (!token) throw new SiteError("Missing the token. Enter it in Accounts.");
      const teamId = str(meta.teamId);
      const wanted = str(meta.projectIds)
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const all = await vercelProjects(token, teamId);
      const projects = (wanted.length ? all.filter((p) => wanted.includes(p.id) || wanted.includes(p.name)) : all).slice(0, 12);
      const results = await Promise.all(
        projects.map(async (p) => {
          const rows = await vercelDays(token, teamId, p.id, range.prevStart, range.end);
          return { p, rows };
        }),
      );
      st.projects = [];
      for (const { p, rows } of results) {
        let views = 0;
        let visitors = 0;
        for (const r of rows ?? []) {
          add(r.date, (t) => {
            t.vercelViews += r.pageViews;
            t.vercelVisitors += r.visitors;
          });
          if (inCurrent(r.date)) {
            views += r.pageViews;
            visitors += r.visitors;
          }
        }
        st.projects.push({ name: p.name, pageViews: views, visitors, on: rows !== null });
      }
      st.projects.sort((a, b) => Number(b.on) - Number(a.on) || b.pageViews - a.pageViews);
      const on = st.projects.filter((p) => p.on).length;
      st.ok = true;
      st.detail = on
        ? `Web Analytics is on for ${on} of ${st.projects.length} project${st.projects.length === 1 ? "" : "s"}.`
        : `Web Analytics is not turned on for any of your ${st.projects.length} project${st.projects.length === 1 ? "" : "s"} yet. Turn it on in each project's Analytics tab on Vercel.`;
    } catch (err) {
      st.ok = false;
      st.detail = failText(err);
    }
  })();

  await Promise.all([gsc, cf, vc]);
  report.series = [...byDate.values()];
  return report;
}

const cache = new Map<string, { at: number; report: WebsiteReport }>();

/** Cached report. `fresh` skips the cache. */
export async function websiteReport(days: number, slugs: PostSlugs, fresh = false): Promise<WebsiteReport> {
  // Keyed on when each source's account last changed, so a login saved from outside this process
  // (an import script, another container) shows up at once instead of after the cache runs out.
  const stamps = await Promise.all(
    (["search_console", "cloudflare", "vercel"] as const).map(async (k) => {
      try {
        const a = await getAccount(k);
        return a?.secretEnc ? new Date(a.updatedAt ?? 0).getTime() : 0;
      } catch {
        return -1;
      }
    }),
  );
  const key = `${days}:${stamps.join(",")}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.report;
  const report = await buildWebsiteReport(days, slugs);
  cache.set(key, { at: Date.now(), report });
  return report;
}

/** Forget cached reports, e.g. after an account changes. */
export function clearWebsiteCache(): void {
  cache.clear();
}

// --- read-only checks for Accounts ---------------------------------------------------------------------

export type SiteCheck = { detail: string; meta?: Record<string, string> };

export async function checkSearchConsole(secret: AccountSecret, meta: Record<string, unknown>): Promise<SiteCheck> {
  const sa = parseServiceAccount(secret.serviceAccountJson);
  const token = await googleAccessToken(sa);
  const sites = await listSearchConsoleSites(token);
  const want = str(meta.siteUrl);
  if (!sites.length) throw new SiteError(`The key works, but it can't read any site. In Search Console, Settings, Users and permissions, add ${sa.client_email} with Restricted access.`);
  if (want) {
    if (!sites.some((s) => s.siteUrl === want)) throw new SiteError(`The key works, but it can't read ${want}. It can read: ${sites.map((s) => s.siteUrl).join(", ")}.`);
    return { detail: `Works. Reading Search Console for ${want}.` };
  }
  if (sites.length === 1) return { detail: `Works. Reading Search Console for ${sites[0]!.siteUrl}.`, meta: { siteUrl: sites[0]!.siteUrl } };
  return { detail: `Works. It can read ${sites.length} sites. Enter the one to use: ${sites.map((s) => s.siteUrl).join(", ")}.` };
}

export async function checkCloudflare(secret: AccountSecret, meta: Record<string, unknown>): Promise<SiteCheck> {
  const token = str(secret.apiToken);
  if (!token) throw new SiteError("Missing apiToken. Enter it in Accounts.");
  const zone = await cloudflareZoneId(token, str(meta.zoneId));
  const today = localDate(new Date());
  const rows = await cloudflareDays(token, zone.id, addDays(today, -6), today);
  const views = rows.reduce((s, r) => s + r.pageViews, 0);
  const fill = zone.name && str(meta.zoneId) !== zone.id ? { zoneId: zone.id } : undefined;
  return { detail: `Works. ${zone.name ?? "The zone"} had ${views.toLocaleString("en-US")} page views in the last 7 days.`, meta: fill };
}

export async function checkVercel(secret: AccountSecret, meta: Record<string, unknown>): Promise<SiteCheck> {
  const token = str(secret.token);
  if (!token) throw new SiteError("Missing token. Enter it in Accounts.");
  const projects = await vercelProjects(token, str(meta.teamId));
  if (!projects.length) throw new SiteError("The token works, but it sees no projects. If they are in a team, enter the team id.");
  return { detail: `Works. Vercel lists ${projects.length} project${projects.length === 1 ? "" : "s"}.` };
}
