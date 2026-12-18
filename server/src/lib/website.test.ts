import { generateKeyPairSync, createVerify } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { getAccount, saveAccount } from "./accounts.js";
import { testAndRecord } from "./account-checks.js";
import { buildWebsiteReport, findOpportunities, rangeFor, setWebsiteFetch } from "./website.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SA = JSON.stringify({ type: "service_account", client_email: "postroom@demo.iam.gserviceaccount.com", private_key: PEM });
const CF_TOKEN = "SECRETMARK-cf-abcdefghijklmnopqrstuvwxyz";
const VC_TOKEN = "SECRETMARK-vc-abcdefghijklmnopqrstuvwxyz";
const NOW = new Date("2026-12-15T12:00:00Z");

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
let calls: Call[] = [];
type Handler = (url: string, body: string | undefined) => { status: number; body: unknown } | undefined;

function stub(handler: Handler) {
  setWebsiteFetch(async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body });
    const r = handler(url, init?.body) ?? { status: 404, body: { error: { message: "nope" } } };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  });
}

/** Days from start to end inclusive. */
function datesBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

function happyPath(): Handler {
  const r = rangeFor(7, NOW);
  return (url, body) => {
    const u = new URL(url);
    if (u.host === "oauth2.googleapis.com") return { status: 200, body: { access_token: "ya29.SECRETMARK-google-abcdefghijklmnop", expires_in: 3600 } };
    if (u.pathname === "/webmasters/v3/sites") return { status: 200, body: { siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteRestrictedUser" }] } };
    if (u.pathname.endsWith("/searchAnalytics/query")) {
      const q = JSON.parse(body ?? "{}");
      const dims = q.dimensions ?? [];
      if (dims[0] === "date") return { status: 200, body: { rows: datesBetween(r.prevStart, r.end).map((d) => ({ keys: [d], clicks: d >= r.start ? 10 : 5, impressions: 100, ctr: 0.1, position: 8 })) } };
      if (dims[0] === "query")
        return {
          status: 200,
          body: {
            rows: [
              { keys: ["claude opus 4.7 review"], clicks: 30, impressions: 400, ctr: 0.075, position: 3.2 },
              { keys: ["ai employees small business"], clicks: 2, impressions: 220, ctr: 0.009, position: 9.4 },
              { keys: ["home server ai"], clicks: 1, impressions: 12, ctr: 0.08, position: 11 },
            ],
          },
        };
      if (dims[0] === "page") return { status: 200, body: { rows: [{ keys: ["https://example.com/articles/nine-ai-employees"], clicks: 40, impressions: 600, ctr: 0.07, position: 5 }] } };
      return { status: 200, body: { rows: [{ keys: [], clicks: 35, impressions: 700, ctr: 0.05, position: 9 }] } };
    }
    if (u.host === "api.cloudflare.com" && u.pathname === "/client/v4/zones") return { status: 200, body: { result: [{ id: "a".repeat(32), name: "example.com" }] } };
    if (u.host === "api.cloudflare.com" && u.pathname === "/client/v4/graphql") {
      const groups = datesBetween(r.prevStart, r.end).map((d) => ({ dimensions: { date: d }, sum: { requests: 1000, pageViews: d >= r.start ? 200 : 100 }, uniq: { uniques: d >= r.start ? 50 : 40 } }));
      return { status: 200, body: { data: { viewer: { zones: [{ httpRequests1dGroups: groups }] } }, errors: null } };
    }
    if (u.host === "api.vercel.com" && u.pathname === "/v9/projects") return { status: 200, body: { projects: [{ id: "prj_on", name: "solum" }, { id: "prj_off", name: "vicer" }] } };
    if (u.host === "api.vercel.com" && u.pathname.includes("web-analytics")) {
      if (u.searchParams.get("projectId") === "prj_off") return { status: 404, body: { error: { code: "not_found", message: "Web Analytics not found." } } };
      return { status: 200, body: { data: datesBetween(r.start, r.end).map((d) => ({ timestamp: `${d}T00:00:00Z`, pageviews: 3, visitors: 2 })) } };
    }
    return undefined;
  };
}

beforeEach(async () => {
  await resetTestDb();
  calls = [];
});
afterEach(() => setWebsiteFetch());
afterAll(async () => {
  await closeDb();
});

describe("website report", () => {
  it("shows every source as not connected when nothing is saved, without calling anything", async () => {
    stub(() => undefined);
    const r = await buildWebsiteReport(7, new Map(), NOW);
    expect(calls).toHaveLength(0);
    expect(r.sources.search_console).toMatchObject({ connected: false, ok: false });
    expect(r.sources.cloudflare.connected).toBe(false);
    expect(r.sources.vercel.connected).toBe(false);
    expect(r.series).toHaveLength(7);
  });

  it("joins Search Console, Cloudflare and Vercel into one week, with the week before", async () => {
    stub(happyPath());
    await saveAccount("search_console", { secret: { serviceAccountJson: SA } });
    await saveAccount("cloudflare", { secret: { apiToken: CF_TOKEN }, meta: { zoneId: "example.com" } });
    await saveAccount("vercel", { secret: { token: VC_TOKEN }, meta: { teamId: "team_1" } });
    const r = await buildWebsiteReport(7, new Map([["nine-ai-employees", 42]]), NOW);

    expect(r.sources.search_console).toMatchObject({ connected: true, ok: true, site: "sc-domain:example.com" });
    expect(r.sources.cloudflare).toMatchObject({ connected: true, ok: true, zone: "example.com" });
    expect(r.sources.vercel.ok).toBe(true);
    expect(r.sources.vercel.detail).toContain("1 of 2");

    expect(r.current.searchClicks).toBe(70);
    expect(r.previous.searchClicks).toBe(35);
    expect(r.current.searchCtr).toBeCloseTo(0.1);
    expect(r.current.searchPosition).toBeCloseTo(8);
    expect(r.current.pageViews).toBe(1400);
    expect(r.previous.pageViews).toBe(700);
    expect(r.current.visitors).toBe(350);
    expect(r.current.vercelViews).toBe(21);
    expect(r.series).toHaveLength(7);
    expect(r.series.at(-1)).toMatchObject({ date: "2026-12-15", pageViews: 200, searchClicks: 10, vercelViews: 3 });

    expect(r.topQueries[0]!.query).toBe("claude opus 4.7 review");
    expect(r.opportunities.map((o) => o.query)).toEqual(["ai employees small business"]);
    expect(r.topPages[0]).toMatchObject({ path: "/articles/nine-ai-employees", postId: 42 });

    // The JWT is signed with the key from the file and asks only for read access.
    const tokenCall = calls.find((c) => c.url.startsWith("https://oauth2.googleapis.com"))!;
    const assertion = new URLSearchParams(tokenCall.body).get("assertion")!;
    const [h, c, sig] = assertion.split(".");
    const claim = JSON.parse(Buffer.from(c!, "base64url").toString());
    expect(claim.scope).toBe("https://www.googleapis.com/auth/webmasters.readonly");
    expect(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);

    // Reads only: the only POSTs are the Google token swap, Search Console queries and the Cloudflare GraphQL read.
    for (const call of calls.filter((x) => x.method !== "GET")) {
      expect(call.url).toMatch(/oauth2\.googleapis\.com\/token|searchAnalytics\/query|client\/v4\/graphql/);
    }
  });

  it("keeps the other sources when one fails, and never shows a token", async () => {
    stub((url, body) => {
      if (new URL(url).host === "api.cloudflare.com") return { status: 403, body: { errors: [{ message: `bad token ${CF_TOKEN}` }] } };
      return happyPath()(url, body);
    });
    await saveAccount("search_console", { secret: { serviceAccountJson: SA }, meta: { siteUrl: "sc-domain:example.com" } });
    await saveAccount("cloudflare", { secret: { apiToken: CF_TOKEN }, meta: { zoneId: "b".repeat(32) } });
    const r = await buildWebsiteReport(7, new Map(), NOW);
    expect(r.sources.search_console.ok).toBe(true);
    expect(r.sources.cloudflare).toMatchObject({ connected: true, ok: false });
    expect(r.sources.cloudflare.detail).toContain("403");
    expect(JSON.stringify(r)).not.toContain("SECRETMARK");
    expect(JSON.stringify(r)).not.toContain("PRIVATE KEY");
  });

  it("says plainly when the key file is not a service account key", async () => {
    stub(() => undefined);
    await saveAccount("search_console", { secret: { serviceAccountJson: '{"installed":{}}' } });
    const r = await buildWebsiteReport(7, new Map(), NOW);
    expect(r.sources.search_console.ok).toBe(false);
    expect(r.sources.search_console.detail).toMatch(/client_email/);
    expect(calls).toHaveLength(0);
  });
});

describe("account tests for the website sources", () => {
  it("fills the site and zone id it finds, and checks Vercel", async () => {
    stub(happyPath());
    await saveAccount("search_console", { secret: { serviceAccountJson: SA } });
    await saveAccount("cloudflare", { secret: { apiToken: CF_TOKEN }, meta: { zoneId: "example.com" } });
    await saveAccount("vercel", { secret: { token: VC_TOKEN } });

    const sc = await testAndRecord("search_console");
    expect(sc).toMatchObject({ ok: true, filled: ["siteUrl"] });
    expect((await getAccount("search_console"))!.meta).toMatchObject({ siteUrl: "sc-domain:example.com" });

    const cf = await testAndRecord("cloudflare");
    expect(cf.ok).toBe(true);
    expect(cf.detail).toContain("page views");
    expect((await getAccount("cloudflare"))!.meta).toMatchObject({ zoneId: "a".repeat(32) });

    const vc = await testAndRecord("vercel");
    expect(vc).toMatchObject({ ok: true });
    expect(vc.detail).toContain("2 projects");
    for (const r of [sc, cf, vc]) expect(r.detail).not.toContain("SECRETMARK");
  });

  it("explains how to give the key access when it sees no site", async () => {
    stub((url, body) => (new URL(url).pathname === "/webmasters/v3/sites" ? { status: 200, body: {} } : happyPath()(url, body)));
    await saveAccount("search_console", { secret: { serviceAccountJson: SA } });
    const sc = await testAndRecord("search_console");
    expect(sc.ok).toBe(false);
    expect(sc.detail).toContain("postroom@demo.iam.gserviceaccount.com");
  });
});

describe("findOpportunities", () => {
  it("keeps searches you rank for but rarely get clicks on", () => {
    const rows = [
      { query: "a", clicks: 1, impressions: 300, ctr: 0.003, position: 7 },
      { query: "b", clicks: 50, impressions: 300, ctr: 0.16, position: 2 },
      { query: "c", clicks: 0, impressions: 5, ctr: 0, position: 9 },
      { query: "d", clicks: 0, impressions: 80, ctr: 0, position: 35 },
    ];
    expect(findOpportunities(rows).map((r) => r.query)).toEqual(["a"]);
  });
});
