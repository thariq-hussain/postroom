/**
 * Google Analytics 4, read only: views, visitors and sessions for each page of the site.
 *
 * Two ways in, tried in this order:
 *  - google_analytics: "Sign in with Google" (see oauth.ts). secret.refreshToken plus the app's clientId and
 *    clientSecret; meta.propertyId (filled in by the sign-in when the account can read one property).
 *  - The Search Console service account, when its email has been added as a Viewer in GA4. Then
 *    meta.propertyId is read from the google_analytics account if one is saved, else from the search_console one.
 *
 * Endpoints, checked 2026-12-16:
 *   token       oauth2.googleapis.com/token (grant_type=refresh_token)
 *   properties  analyticsadmin.googleapis.com/v1beta/accountSummaries
 *   report      analyticsdata.googleapis.com/v1beta/properties/{id}:runReport
 * Scope https://www.googleapis.com/auth/analytics.readonly. Nothing here changes anything in Google Analytics.
 */
import { getAccount, getSecret, type AccountSecret } from "./accounts.js";
import { SiteError, call, googleAccessToken, parseServiceAccount, type SiteCheck } from "./website.js";

export const GA_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** A short-lived access token from the saved Google sign-in. */
export async function tokenFromRefresh(secret: AccountSecret): Promise<string> {
  const refreshToken = str(secret.refreshToken);
  const clientId = str(secret.clientId);
  const clientSecret = str(secret.clientSecret);
  if (!refreshToken || !clientId) throw new SiteError("Google Analytics is not signed in. Tap Sign in with Google in Accounts.");
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }).toString();
  let json: unknown;
  try {
    json = await call(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body }, [refreshToken, clientSecret]);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 400 || status === 401) {
      throw new SiteError("Google no longer accepts this sign-in. Sign in with Google again. If it keeps happening after a week, set the Google app's publishing status to In production.");
    }
    throw err;
  }
  const token = str(obj(json).access_token);
  if (!token) throw new SiteError("Google did not return an access token.");
  return token;
}

export type GaProperty = { id: string; name: string; account: string };

/** Every GA4 property this sign-in can read. */
export async function listGaProperties(token: string): Promise<GaProperty[]> {
  const out: GaProperty[] = [];
  let pageToken = "";
  for (let i = 0; i < 10; i++) {
    const q = new URLSearchParams({ pageSize: "200", ...(pageToken ? { pageToken } : {}) });
    const json = obj(await call(`https://analyticsadmin.googleapis.com/v1beta/accountSummaries?${q}`, { headers: { Authorization: `Bearer ${token}` } }, [token]));
    for (const a of arr(json.accountSummaries)) {
      const account = str(obj(a).displayName);
      for (const p of arr(obj(a).propertySummaries)) {
        const id = str(obj(p).property).replace(/^properties\//, "");
        if (id) out.push({ id, name: str(obj(p).displayName), account });
      }
    }
    pageToken = str(json.nextPageToken);
    if (!pageToken) break;
  }
  return out;
}

const PROPERTY_ID = /^\d{4,20}$/;

/** The property to read: the saved one, or the only one this sign-in can see. */
export function pickProperty(saved: string, properties: GaProperty[]): GaProperty | undefined {
  const id = saved.replace(/^properties\//, "").trim();
  if (id) return properties.find((p) => p.id === id) ?? (PROPERTY_ID.test(id) ? { id, name: "", account: "" } : undefined);
  return properties.length === 1 ? properties[0] : undefined;
}

export type GaPageRow = { path: string; views: number; users: number; sessions: number; engagementSeconds: number };

/** Views, users, sessions and engaged time for each page path between two dates (YYYY-MM-DD, inclusive). */
export async function gaPages(token: string, propertyId: string, startDate: string, endDate: string): Promise<GaPageRow[]> {
  if (!PROPERTY_ID.test(propertyId)) throw new SiteError("The Google Analytics property id should be digits only (GA4 Admin, Property details).");
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  const rows: GaPageRow[] = [];
  const limit = 10000;
  for (let offset = 0; offset < 200_000; offset += limit) {
    const body = {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "screenPageViews" }, { name: "totalUsers" }, { name: "sessions" }, { name: "userEngagementDuration" }],
      limit,
      offset,
    };
    const json = obj(await call(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, [token]));
    const page = arr(json.rows);
    for (const r of page) {
      const d = arr(obj(r).dimensionValues).map((x) => str(obj(x).value));
      const m = arr(obj(r).metricValues).map((x) => num(obj(x).value));
      rows.push({ path: d[0] ?? "", views: m[0] ?? 0, users: m[1] ?? 0, sessions: m[2] ?? 0, engagementSeconds: m[3] ?? 0 });
    }
    if (page.length < limit || rows.length >= num(json.rowCount)) break;
  }
  return rows;
}

/** A token and property for reading GA4: the Google sign-in first, else the Search Console service account. */
export async function gaAccess(): Promise<{ token: string; propertyId: string; via: "google" | "service_account" }> {
  const acc = await getAccount("google_analytics");
  const secret = await getSecret("google_analytics");
  const savedId = str(acc?.meta.propertyId);
  if (secret && str(secret.refreshToken)) {
    const token = await tokenFromRefresh(secret);
    const prop = pickProperty(savedId, savedId ? [] : await listGaProperties(token));
    if (!prop) throw new SiteError("This Google account can read more than one Analytics property. Enter the property id in Accounts.");
    return { token, propertyId: prop.id, via: "google" };
  }
  const sc = await getSecret("search_console");
  if (!sc) throw new SiteError("Google Analytics is not connected. Tap Sign in with Google in Accounts.");
  const token = await googleAccessToken(parseServiceAccount(sc.serviceAccountJson), new Date(), GA_SCOPE);
  const scAcc = await getAccount("search_console");
  const prop = pickProperty(savedId || str(scAcc?.meta.gaPropertyId), savedId ? [] : await listGaProperties(token));
  if (!prop) throw new SiteError("The Search Console key can't read a single Analytics property. Add its email as a Viewer in GA4, or sign in with Google.");
  return { token, propertyId: prop.id, via: "service_account" };
}

/** "Test connection" for the google_analytics account: refresh the sign-in and read last week's total. */
export async function checkGoogleAnalytics(secret: AccountSecret, meta: Record<string, unknown>): Promise<SiteCheck> {
  const token = await tokenFromRefresh(secret);
  const properties = await listGaProperties(token);
  const prop = pickProperty(str(meta.propertyId), properties);
  if (!prop) {
    if (!properties.length) throw new SiteError("This Google account can't read any Analytics property. Sign in with the account that owns your site's GA4.");
    const names = properties.slice(0, 5).map((p) => `${p.name || "?"} (${p.id})`).join(", ");
    throw new SiteError(`This Google account can read ${properties.length} properties: ${names}. Enter the one for your site as the property id.`);
  }
  const rows = await gaPages(token, prop.id, "7daysAgo", "yesterday");
  const views = rows.reduce((n, r) => n + r.views, 0);
  const label = prop.name || prop.id;
  const fill: Record<string, string> = {};
  if (str(meta.propertyId) !== prop.id) fill.propertyId = prop.id;
  if (prop.name && str(meta.propertyName) !== prop.name) fill.propertyName = prop.name;
  return { detail: `Works. Reads ${label}: ${views} page views in the last 7 days.`, ...(Object.keys(fill).length ? { meta: fill } : {}) };
}
