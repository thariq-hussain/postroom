import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "../db/client.js";
import { setConfigForTests } from "../config.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { getAccount, saveAccount } from "./accounts.js";
import { scrub, setAccountCheckFetch, testAndRecord, testAccount } from "./account-checks.js";

const SECRET = "SECRETMARK-token-abcdefghijklmnopqrstuvwxyz";

type Call = { url: string; method: string; headers: Record<string, string> };
let calls: Call[] = [];

function stub(handler: (url: string) => { status: number; body: unknown }) {
  setAccountCheckFetch(async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {} });
    const r = handler(url);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  });
}

beforeEach(async () => {
  await resetTestDb();
  calls = [];
});
afterEach(() => setAccountCheckFetch());
afterAll(async () => {
  await closeDb();
});

describe("testAccount", () => {
  it("uses one read-only GET per kind with the saved key", async () => {
    const answers: Record<string, unknown> = {
      "api.anthropic.com": { data: [{ id: "m" }] },
      "api.openai.com": { data: [{ id: "a" }, { id: "b" }] },
      "generativelanguage.googleapis.com": { models: [] },
      "newsapi.org": { sources: [{}, {}] },
      "api.github.com": { login: "alex" },
      "api.linkedin.com": { sub: "abc123", name: "Alex" },
      "api.x.com": { data: { username: "alex" } },
      "graph.threads.net": { id: "777", username: "alex" },
      "graph.instagram.com": { user_id: "888", username: "alex" },
      "lists.example.com": { data: { total: 3 } },
    };
    stub((url) => ({ status: 200, body: answers[new URL(url).host] ?? {} }));
    await saveAccount("anthropic", { secret: { apiKey: SECRET } });
    await saveAccount("openai", { secret: { apiKey: SECRET } });
    await saveAccount("gemini", { secret: { apiKey: SECRET } });
    await saveAccount("newsapi", { secret: { apiKey: SECRET } });
    await saveAccount("github", { secret: { token: SECRET } });
    await saveAccount("linkedin", { secret: { accessToken: SECRET } });
    await saveAccount("x", { secret: { accessToken: SECRET } });
    await saveAccount("threads", { secret: { accessToken: SECRET } });
    await saveAccount("instagram", { secret: { accessToken: SECRET } });
    await saveAccount("listmonk", { secret: { url: "https://lists.example.com/", username: "api", token: SECRET } });

    for (const kind of ["anthropic", "openai", "gemini", "newsapi", "github", "linkedin", "x", "threads", "instagram", "listmonk"] as const) {
      const r = await testAndRecord(kind);
      expect(r.ok, kind).toBe(true);
      expect(r.detail).not.toContain("SECRETMARK");
      expect((await getAccount(kind))!.status).toBe("ok");
    }
    expect(calls).toHaveLength(10);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    // Keys go in headers, never in the URL.
    expect(calls.every((c) => !c.url.includes("SECRETMARK"))).toBe(true);
    expect(calls.find((c) => c.url.startsWith("https://lists.example.com/api/lists"))!.headers.Authorization).toBe(`token api:${SECRET}`);

    // Non-secret ids the platforms told us are filled in.
    expect((await getAccount("linkedin"))!.meta.personUrn).toBe("urn:li:person:abc123");
    expect((await getAccount("threads"))!.meta.userId).toBe("777");
    expect((await getAccount("instagram"))!.meta.igUserId).toBe("888");
    expect((await getAccount("x"))!.meta.username).toBe("alex");
  });

  it("keeps an X sign-in that renews itself as ok when its 2 hour token is close to expiry", async () => {
    stub(() => ({ status: 200, body: { data: { username: "alex" } } }));
    const soon = new Date(Date.now() + 90 * 60_000);
    // Without a refresh token a short expiry is a real warning.
    await saveAccount("x", { secret: { accessToken: SECRET }, expiresAt: soon });
    await testAndRecord("x");
    expect((await getAccount("x"))!.status).toBe("expiring");
    await saveAccount("x", { secret: { accessToken: SECRET, refreshToken: "r", clientId: "c" }, expiresAt: soon });
    expect((await testAndRecord("x")).ok).toBe(true);
    expect((await getAccount("x"))!.status).toBe("ok");
  });

  it("records an error without the token, even when the provider echoes it", async () => {
    stub(() => ({ status: 401, body: { error: { message: `Incorrect API key provided: ${SECRET}. See https://platform.openai.com/account/api-keys?x=1` } } }));
    await saveAccount("openai", { secret: { apiKey: SECRET } });
    const r = await testAndRecord("openai");
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("401");
    expect(r.detail).not.toContain("SECRETMARK");
    expect(r.detail).not.toContain("api-keys");
    const acc = await getAccount("openai");
    expect(acc!.status).toBe("error");
    expect(acc!.lastError).not.toContain("SECRETMARK");
    const events = await getDb().select().from(schema.events);
    expect(JSON.stringify(events)).not.toContain("SECRETMARK");
  });

  it("reports network failures by host only", async () => {
    setAccountCheckFetch(async () => {
      throw new Error(`connect failed https://api.github.com/?t=${SECRET}`);
    });
    await saveAccount("github", { secret: { token: SECRET } });
    const r = await testAccount("github");
    expect(r).toEqual({ ok: false, detail: "Could not reach api.github.com." });
  });

  it("does not call anything for Perplexity, Reddit or a missing account", async () => {
    stub(() => ({ status: 200, body: {} }));
    await saveAccount("perplexity", { secret: { apiKey: SECRET } });
    expect(await testAndRecord("perplexity")).toMatchObject({ ok: true, skipped: true });
    expect(await testAccount("reddit")).toMatchObject({ ok: false, detail: "Not connected yet." });
    expect(await testAccount("linkedin")).toEqual({ ok: false, detail: "Not connected yet." });
    expect(calls).toHaveLength(0);
  });

  it("checks the Telegram bot from .env and keeps its token out of the detail", async () => {
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, TELEGRAM_BOT_TOKEN: `123:${SECRET}`, TELEGRAM_CHAT_ID: "42" });
    stub((url) => (url.includes("/getMe") ? { status: 200, body: { ok: true, result: { username: "postroom_bot" } } } : { status: 400, body: { description: `chat not found for bot123:${SECRET}` } }));
    const r = await testAndRecord("telegram");
    expect(r).toEqual({ ok: false, detail: "Bot @postroom_bot works, but it can't see your chat yet. Open the bot in Telegram and press Start." });
    stub(() => ({ status: 200, body: { ok: true, result: { username: "postroom_bot" } } }));
    expect(await testAccount("telegram")).toEqual({ ok: true, detail: "Works. Bot @postroom_bot can reach your chat." });
  });
});

describe("scrub", () => {
  it("removes saved values, bearer tokens, bot tokens and long opaque strings", () => {
    const out = scrub(`bad ${SECRET} Bearer abcdefghij123 bot123:AAbbcc https://x.example/a?b=c zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz`, [SECRET]);
    expect(out).toBe("bad [hidden] Bearer [hidden] bot[hidden] x.example [hidden]");
  });
});
