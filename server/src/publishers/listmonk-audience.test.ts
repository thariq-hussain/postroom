import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { setConfigForTests } from "../config.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { saveAccount } from "../lib/accounts.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { errorHandler } from "../api/http.js";
import { newsletterRoutes } from "../api/routes-newsletter.js";
import { json, mockFetch } from "./testkit.js";
import { cleanSearch, getLists, getSubscriber, sendTest, subscriberQuery } from "./listmonk-audience.js";

const TOKEN = "LM-AUDIENCE-SECRET-999";

beforeEach(async () => {
  await resetTestDb();
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media", DRY_RUN: "false" });
  await saveAccount("listmonk", { secret: { url: "https://news.example.com/", username: "api", token: TOKEN } });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => closeDb());

describe("Listmonk audience", () => {
  it("search terms can't add SQL to Listmonk's query", () => {
    expect(cleanSearch("maya'; drop table subscribers; --")).toBe("maya drop table subscribers --");
    const params = (path: string) => new URL(path, "https://x.test").searchParams;
    const p = params(subscriberQuery({ q: "o'brien+news@x.com", status: "confirmed", listId: 4, page: 2 }));
    expect(p.get("query")).toBe("(subscribers.email ILIKE '%obrien+news@x.com%' OR subscribers.name ILIKE '%obrien+news@x.com%')");
    expect(p.get("subscription_status")).toBe("confirmed");
    expect(p.get("list_id")).toBe("4");
    expect(p.get("page")).toBe("2");
    expect(params(subscriberQuery({ status: "blocklisted" })).get("query")).toBe("subscribers.status = 'blocklisted'");
  });

  it("maps lists and a subscriber with activity", async () => {
    const m = mockFetch([
      {
        method: "GET",
        match: "/api/lists",
        reply: () =>
          json({
            data: {
              results: [
                { id: 1, name: "Small", type: "private", optin: "single", subscriber_count: 2, subscriber_statuses: { confirmed: 2 } },
                { id: 2, name: "The Weekly Digest", type: "public", optin: "double", tags: ["main"], subscriber_count: 90, subscriber_statuses: { confirmed: 80, unconfirmed: 7, unsubscribed: 3 } },
              ],
            },
          }),
      },
      { method: "GET", match: "/api/subscribers/5/export", reply: () => json({ campaign_views: [{ subject: "Issue 1", created_at: "2026-12-01T08:00:00Z" }], link_clicks: [] }) },
      {
        method: "GET",
        match: "/api/subscribers/5",
        reply: () => json({ data: { id: 5, email: "a@b.co", name: "A", status: "enabled", lists: [{ id: 2, name: "The Weekly Digest", subscription_status: "confirmed" }] } }),
      },
    ]);
    vi.stubGlobal("fetch", m.fn);
    const lists = await getLists();
    expect(lists.map((l) => l.name)).toEqual(["The Weekly Digest", "Small"]);
    expect(lists[0]).toMatchObject({ optin: "double", confirmed: 80, unconfirmed: 7, unsubscribed: 3, tags: ["main"] });
    const s = await getSubscriber(5);
    expect(s).toMatchObject({ email: "a@b.co", tracked: true, lists: [{ id: 2, status: "confirmed" }], views: [{ subject: "Issue 1" }] });
    expect(m.calls[0]!.headers.Authorization).toBe(`token api:${TOKEN}`);
    expect(m.calls[0]!.url.startsWith("https://news.example.com/api/")).toBe(true);
  });

  it("a test goes to one address through a draft that is deleted, and never starts a campaign", async () => {
    const m = mockFetch([
      { method: "GET", match: "/api/templates", reply: () => json({ data: [{ id: 7, name: "Postroom raw", type: "campaign" }] }) },
      { method: "POST", match: /\/api\/campaigns$/, reply: () => json({ data: { id: 77, status: "draft" } }) },
      { method: "GET", match: "/api/campaigns/77", reply: () => json({ data: { id: 77, template_id: 7 } }) },
      { method: "POST", match: "/api/campaigns/77/test", reply: () => json({ data: true }) },
      { method: "DELETE", match: "/api/campaigns/77", reply: () => json({ data: true }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    await sendTest({ newsletterId: 1, name: "The Weekly Digest", subject: "Hi {{x}}", preheader: "", html: "<p>x {{ UnsubscribeURL }}</p>", listIds: [3], fromEmail: "" }, "me@example.com");
    const test = m.calls.find((c) => c.url.endsWith("/test"))!;
    expect(test.body).toMatchObject({ subscribers: ["me@example.com"], template_id: 7, lists: [3], messenger: "email" });
    expect(m.calls.some((c) => c.url.endsWith("/status"))).toBe(false);
    expect(m.calls.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("a test always names a messenger, the draft's own when it has one", async () => {
    const m = mockFetch([
      { method: "GET", match: "/api/templates", reply: () => json({ data: [{ id: 7, name: "Postroom raw", type: "campaign" }] }) },
      { method: "POST", match: /\/api\/campaigns$/, reply: () => json({ data: { id: 79, status: "draft" } }) },
      { method: "GET", match: "/api/campaigns/79", reply: () => json({ data: { id: 79, template_id: 7, messenger: "postal", headers: [{ "X-Test": "1" }] } }) },
      { method: "POST", match: "/api/campaigns/79/test", reply: () => json({ data: true }) },
      { method: "DELETE", match: "/api/campaigns/79", reply: () => json({ data: true }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    await sendTest({ newsletterId: 1, name: "N", subject: "S", preheader: "", html: "<p>x</p>", listIds: [3], fromEmail: "" }, "me@example.com");
    const test = m.calls.find((c) => c.url.endsWith("/test"))!;
    expect(test.body).toMatchObject({ messenger: "postal", headers: [{ "X-Test": "1" }] });
  });

  it("the draft is deleted even when Listmonk refuses the test", async () => {
    const m = mockFetch([
      { method: "GET", match: "/api/templates", reply: () => json({ data: [{ id: 7, name: "Postroom raw", type: "campaign" }] }) },
      { method: "POST", match: /\/api\/campaigns$/, reply: () => json({ data: { id: 78, status: "draft" } }) },
      { method: "GET", match: "/api/campaigns/78", reply: () => json({ data: { id: 78, template_id: 7 } }) },
      { method: "POST", match: "/api/campaigns/78/test", reply: () => json({ message: "subscriber not found" }, 400) },
      { method: "DELETE", match: "/api/campaigns/78", reply: () => json({ data: true }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    await expect(sendTest({ newsletterId: 1, name: "N", subject: "S", preheader: "", html: "<p>x</p>", listIds: [3], fromEmail: "" }, "me@example.com")).rejects.toThrow();
    expect(m.calls.at(-1)).toMatchObject({ method: "DELETE" });
  });
});

describe("newsletter routes", () => {
  async function app() {
    const a = Fastify();
    a.setErrorHandler(errorHandler);
    await a.register(newsletterRoutes);
    return a;
  }
  async function issue() {
    const [n] = await getDb()
      .insert(schema.newsletters)
      .values({ weekStart: "2026-12-14", subject: "Issue", preheader: "p", bodyMd: "## Post\n\nHi.\n\n[Read the post](https://a.example/p)", status: "draft", listIds: [3] })
      .returning();
    return n!;
  }

  it("a test send needs the owner's own address, and goes only there", async () => {
    const a = await app();
    const n = await issue();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    let r = await a.inject({ method: "POST", url: `/newsletters/${n.id}/test`, payload: { to: "someone@else.com" } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ needsTestEmail: true });
    expect(fetchSpy).not.toHaveBeenCalled();

    const s = await getSettings();
    await updateSetting("newsletter", { ...s.newsletter, testEmail: "me@example.com" });
    await updateSetting("platforms", { ...s.platforms, killSwitch: true });
    r = await a.inject({ method: "POST", url: `/newsletters/${n.id}/test` });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/kill switch/);
    await updateSetting("platforms", { ...s.platforms, killSwitch: false });

    const m = mockFetch([
      { method: "GET", match: "/api/templates", reply: () => json({ data: [{ id: 7, name: "Postroom raw", type: "campaign" }] }) },
      { method: "POST", match: /\/api\/campaigns$/, reply: () => json({ data: { id: 90, status: "draft" } }) },
      { method: "GET", match: "/api/campaigns/90", reply: () => json({ data: { id: 90, template_id: 7 } }) },
      { method: "POST", match: "/api/campaigns/90/test", reply: () => json({ data: true }) },
      { method: "DELETE", match: "/api/campaigns/90", reply: () => json({ data: true }) },
    ]);
    vi.stubGlobal("fetch", m.fn);
    r = await a.inject({ method: "POST", url: `/newsletters/${n.id}/test`, payload: { to: "someone@else.com" } });
    expect(r.statusCode).toBe(200);
    const test = m.calls.find((c) => c.url.endsWith("/test"))!;
    expect((test.body as { subscribers: string[] }).subscribers).toEqual(["me@example.com"]);
    expect((test.body as { subject: string }).subject).toBe("[Test] Issue");
    const [row] = await getDb().select().from(schema.newsletters);
    expect(row!.status).toBe("draft");
    await a.close();
  });

  it("explains when Listmonk is not connected", async () => {
    await getDb().delete(schema.accounts);
    const a = await app();
    const r = await a.inject({ method: "GET", url: "/listmonk/lists" });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ notConnected: true });
    await a.close();
  });
});
