import { createECDH, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import webpush from "web-push";
import { eq } from "drizzle-orm";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { setConfigForTests } from "../config.js";
import { updateSetting, getSettings } from "../lib/settings.js";
import { buildServer } from "../api/server.js";
import { resetLoginLimiter } from "../api/auth.js";
import { getVapid, VAPID_SETTING_KEY } from "./vapid.js";
import { isAllowedEndpoint, setPushTransport, type PushRequest } from "./send.js";
import { inQuietHours, pushNotice, pushNotify, pushPublishReport, pushReview } from "./notify.js";
import { assetLinks, guessDeviceName } from "./routes.js";

const PASSWORD = "push test password";
const H = { "x-postroom": "1" };
const FCM = "https://fcm.googleapis.com/fcm/send/";

function useConfig(extra: Record<string, string> = {}) {
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, ADMIN_PASSWORD: PASSWORD, ...extra });
}

/** A subscription a real browser would make: an EC P-256 key and a 16 byte auth secret. */
function fakeSubscription(id = randomBytes(6).toString("hex")) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `${FCM}${id}`,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") },
  };
}

let sent: PushRequest[] = [];
let answer = 201;

/** 23:00 local (TZ is pinned to UTC+4 in vitest.config.ts) on a fixed day. */
const NIGHT = new Date("2026-12-15T19:00:00Z");
const NOON = new Date("2026-12-15T08:00:00Z");

async function addDevice(prefs: Record<string, boolean> = {}) {
  const s = fakeSubscription();
  const [row] = await getDb()
    .insert(schema.pushSubscriptions)
    .values({ endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, deviceName: "Fold", prefs })
    .returning();
  return row!;
}

describe("Web Push", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await resetTestDb();
    useConfig();
    app = await buildServer({ webDist: null });
  });
  beforeEach(async () => {
    await resetTestDb();
    useConfig();
    resetLoginLimiter();
    sent = [];
    answer = 201;
    setPushTransport(async (req) => {
      sent.push(req);
      return { status: answer };
    });
    await updateSetting("notifications", { quietHours: { enabled: false, start: "22:00", end: "07:00" }, urgentDuringQuiet: true });
  });
  afterAll(async () => {
    setPushTransport(undefined);
    await app.close();
    await closeDb();
  });

  async function login(): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { password: PASSWORD } });
    expect(res.statusCode).toBe(200);
    const c = res.cookies.find((x) => x.name === "postroom_session")!;
    return `postroom_session=${c.value}`;
  }

  it("makes one key pair on first use, keeps it, and never stores the private key in the clear", async () => {
    const a = await getVapid();
    const b = await getVapid();
    expect(a.publicKey).toBe(b.publicKey);
    expect(a.privateKey).toBe(b.privateKey);
    expect(a.source).toBe("stored");
    const [row] = await getDb().select().from(schema.settings).where(eq(schema.settings.key, VAPID_SETTING_KEY));
    expect(JSON.stringify(row!.value)).not.toContain(a.privateKey);
    // Concurrent first calls agree on one pair.
    await resetTestDb();
    useConfig();
    const [x, y] = await Promise.all([getVapid(), getVapid()]);
    expect(x.publicKey).toBe(y.publicKey);
  });

  it("uses VAPID keys from the environment when both are set", async () => {
    const keys = webpush.generateVAPIDKeys();
    useConfig({ VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:me@example.com" });
    const v = await getVapid();
    expect(v).toMatchObject({ publicKey: keys.publicKey, source: "env", subject: "mailto:me@example.com" });
  });

  it("only accepts endpoints of known push services", () => {
    expect(isAllowedEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isAllowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(isAllowedEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isAllowedEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedEndpoint("https://evil.example.com/fcm.googleapis.com")).toBe(false);
    expect(isAllowedEndpoint("https://fcm.googleapis.com.evil.example/x")).toBe(false);
    expect(isAllowedEndpoint("https://192.168.1.10/x")).toBe(false);
  });

  it("subscribes, lists, renames, filters by type, sends a test and unsubscribes over the API", async () => {
    const cookie = await login();
    const key = await app.inject({ method: "GET", url: "/api/push/key", headers: { cookie } });
    expect(key.statusCode).toBe(200);
    expect(key.json().publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);

    expect((await app.inject({ method: "GET", url: "/api/push/devices" })).statusCode).toBe(401);

    const bad = await app.inject({
      method: "POST",
      url: "/api/push/subscribe",
      headers: { cookie, ...H },
      payload: { subscription: { ...fakeSubscription(), endpoint: "https://example.com/hook" } },
    });
    expect(bad.statusCode).toBe(400);

    const sub = fakeSubscription();
    const foldUa = "Mozilla/5.0 (Linux; Android 16; SM-F966B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
    const ok = await app.inject({ method: "POST", url: "/api/push/subscribe", headers: { cookie, ...H, "user-agent": foldUa }, payload: { subscription: sub } });
    expect(ok.statusCode).toBe(200);
    const dev = ok.json();
    expect(dev.deviceName).toBe("Galaxy Z Fold (Chrome)");
    expect(dev.service).toBe("fcm.googleapis.com");
    expect(JSON.stringify(dev)).not.toContain(sub.endpoint);
    expect(JSON.stringify(dev)).not.toContain(sub.keys.auth);

    // Subscribing again with the same endpoint updates the row instead of adding one.
    await app.inject({ method: "POST", url: "/api/push/subscribe", headers: { cookie, ...H }, payload: { subscription: sub } });
    const list = (await app.inject({ method: "GET", url: "/api/push/devices", headers: { cookie } })).json();
    expect(list).toHaveLength(1);

    const patched = await app.inject({ method: "PATCH", url: `/api/push/devices/${dev.id}`, headers: { cookie, ...H }, payload: { deviceName: "Fold", prefs: { review: false } } });
    expect(patched.json()).toMatchObject({ deviceName: "Fold", prefs: { review: false } });

    const test = await app.inject({ method: "POST", url: "/api/push/test", headers: { cookie, ...H }, payload: { id: dev.id } });
    expect(test.json()).toMatchObject({ ok: true, sent: 1 });
    expect(sent).toHaveLength(1);
    const req = sent[0]!;
    expect(req.endpoint).toBe(sub.endpoint);
    expect(req.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(req.headers.Authorization).toMatch(/^vapid t=.+, k=.+/);
    expect(Number(req.headers.TTL)).toBeGreaterThan(0);
    expect(req.body?.length).toBeGreaterThan(100);

    const gone = await app.inject({ method: "POST", url: "/api/push/unsubscribe", headers: { cookie, ...H }, payload: { endpoint: sub.endpoint } });
    expect(gone.json()).toMatchObject({ ok: true, removed: 1 });
    expect((await app.inject({ method: "GET", url: "/api/push/devices", headers: { cookie } })).json()).toHaveLength(0);
  });

  it("sends the review notification with Approve and Open actions and the badge count", async () => {
    await addDevice();
    const spy = vi.spyOn(webpush, "generateRequestDetails");
    const [post] = await getDb().insert(schema.posts).values({ title: "Local agents on a mini PC", bodyMd: "x", status: "in_review" }).returning();
    await pushReview(post!.id);
    expect(sent).toHaveLength(1);
    const payload = JSON.parse(String(spy.mock.calls[0]![1]));
    expect(payload).toMatchObject({
      type: "review",
      body: "Local agents on a mini PC",
      url: `/posts/${post!.id}`,
      tag: `post-${post!.id}`,
      badge: 1,
      actions: [
        { action: "approve", url: `/posts/${post!.id}?approve=1` },
        { action: "open", url: `/posts/${post!.id}` },
      ],
    });
    spy.mockRestore();
  });

  it("respects per-device type switches", async () => {
    await addDevice({ review: false });
    await addDevice();
    const r = await pushNotify({ type: "review", title: "t", body: "b", url: "/" });
    expect(r).toMatchObject({ sent: 1, skipped: 1 });
  });

  it("holds notifications in quiet hours, but lets failures through silently", async () => {
    await addDevice();
    await updateSetting("notifications", { quietHours: { enabled: true, start: "22:00", end: "07:00" }, urgentDuringQuiet: true });
    const s = await getSettings();
    expect(inQuietHours(s.notifications, NIGHT)).toBe(true);
    expect(inQuietHours(s.notifications, NOON)).toBe(false);

    const spy = vi.spyOn(webpush, "generateRequestDetails");
    expect(await pushNotify({ type: "review", title: "t", body: "b", url: "/" }, { now: NIGHT })).toMatchObject({ sent: 0, skipped: 1, quiet: true });
    expect(await pushNotify({ type: "failure", title: "t", body: "b", url: "/" }, { now: NIGHT })).toMatchObject({ sent: 1 });
    expect(JSON.parse(String(spy.mock.calls[0]![1])).silent).toBe(true);
    expect(await pushNotify({ type: "review", title: "t", body: "b", url: "/" }, { now: NOON })).toMatchObject({ sent: 1 });
    spy.mockRestore();

    await updateSetting("notifications", { quietHours: { enabled: true, start: "22:00", end: "07:00" }, urgentDuringQuiet: false });
    expect(await pushNotify({ type: "failure", title: "t", body: "b", url: "/" }, { now: NIGHT })).toMatchObject({ sent: 0, quiet: true });
    // Send test ignores quiet hours.
    expect(await pushNotify({ type: "test", title: "t", body: "b", url: "/" }, { now: NIGHT, force: true })).toMatchObject({ sent: 1 });
  });

  it("removes subscriptions the push service says are gone, and records other errors", async () => {
    const a = await addDevice();
    answer = 410;
    expect(await pushNotify({ type: "general", title: "t", body: "b", url: "/" })).toMatchObject({ removed: 1 });
    expect(await getDb().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, a.id))).toHaveLength(0);

    const b = await addDevice();
    answer = 500;
    expect(await pushNotify({ type: "general", title: "t", body: "b", url: "/" })).toMatchObject({ failed: 1 });
    const [row] = await getDb().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, b.id));
    expect(row).toMatchObject({ failures: 1 });
    expect(row!.lastError).toContain("500");
  });

  it("does nothing (and makes no keys) when no device is subscribed", async () => {
    expect(await pushNotify({ type: "general", title: "t", body: "b", url: "/" })).toMatchObject({ sent: 0 });
    const [row] = await getDb().select().from(schema.settings).where(eq(schema.settings.key, VAPID_SETTING_KEY));
    expect(row).toBeUndefined();
  });

  it("sends one publishing report per outcome and leaves per-publication notices to it", async () => {
    await addDevice();
    const [post] = await getDb().insert(schema.posts).values({ title: "Agents", bodyMd: "x", status: "publishing" }).returning();
    const [v] = await getDb().insert(schema.variants).values({ postId: post!.id, platform: "linkedin", body: "Hi" }).returning();
    const [pub] = await getDb()
      .insert(schema.publications)
      .values({ postId: post!.id, variantId: v!.id, platform: "linkedin", idempotencyKey: "k1", contentHash: "h", status: "pending" })
      .returning();
    await pushPublishReport(post!.id);
    expect(sent).toHaveLength(0); // still running

    await getDb().update(schema.publications).set({ status: "failed" }).where(eq(schema.publications.id, pub!.id));
    const spy = vi.spyOn(webpush, "generateRequestDetails");
    await pushPublishReport(post!.id);
    await pushPublishReport(post!.id);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(spy.mock.calls[0]![1]))).toMatchObject({ type: "failure", url: "/queue" });
    spy.mockRestore();

    await pushNotice("LinkedIn not published", { level: "error", kind: "failed", postId: post!.id, publicationId: pub!.id, platform: "linkedin" });
    expect(sent).toHaveLength(1);
    await pushNotice("x account token expires in 3 days", { level: "warn", kind: "account", account: "x" });
    expect(sent).toHaveLength(2);
  });

  it("doesn't call a re-approved post's old cancelled row a failure", async () => {
    await addDevice();
    const [post] = await getDb().insert(schema.posts).values({ title: "Reapproved", bodyMd: "x", status: "publishing" }).returning();
    const [v] = await getDb().insert(schema.variants).values({ postId: post!.id, platform: "blog", body: "b" }).returning();
    const row = { postId: post!.id, variantId: v!.id, platform: "blog" as const, contentHash: "h" };
    await getDb().insert(schema.publications).values({ ...row, idempotencyKey: "old", status: "failed", error: "approval revoked" });
    // Only cancelled so far: nothing to report.
    await pushPublishReport(post!.id);
    expect(sent).toHaveLength(0);
    await getDb().insert(schema.publications).values({ ...row, idempotencyKey: "new", status: "published", dryRun: true });
    const spy = vi.spyOn(webpush, "generateRequestDetails");
    await pushPublishReport(post!.id);
    expect(sent).toHaveLength(1);
    const payload = JSON.parse(String(spy.mock.calls[0]![1]));
    expect(payload).toMatchObject({ type: "report" });
    expect(payload.body).not.toMatch(/Needs you/);
    spy.mockRestore();
  });

  it("serves assetlinks.json from ANDROID_CERT_SHA256", async () => {
    const print = Array.from({ length: 32 }, (_, i) => (i * 7).toString(16).padStart(2, "0").toUpperCase()).join(":");
    expect(assetLinks("com.example.app", "")).toEqual([]);
    expect(assetLinks("com.example.app", `${print.toLowerCase()}, not-a-print`)).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: "com.example.app", sha256_cert_fingerprints: [print] },
      },
    ]);
    const res = await app.inject({ method: "GET", url: "/.well-known/assetlinks.json" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it("names devices from their user agent", () => {
    expect(guessDeviceName("Mozilla/5.0 (Linux; Android 16; SM-F966B) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36")).toBe("Galaxy Z Fold (Chrome)");
    expect(guessDeviceName("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36")).toBe("Android phone (Chrome)");
    expect(guessDeviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15")).toBe("Mac (Safari)");
  });
});
