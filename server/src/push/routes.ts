import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { PUSH_TYPES } from "../db/schema.js";
import { recordEvent } from "../lib/events.js";
import { HttpError, IdParams, notFound } from "../api/http.js";
import { getVapid } from "./vapid.js";
import { isAllowedEndpoint } from "./send.js";
import { pushNotify } from "./notify.js";

const b64url = z.string().min(8).max(400).regex(/^[A-Za-z0-9_\-=]+$/, "not base64url");
const Prefs = z.partialRecord(z.enum(PUSH_TYPES), z.boolean());

const SubscribeBody = z.object({
  subscription: z.object({
    endpoint: z.string().max(2000),
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: b64url, auth: b64url }),
  }),
  deviceName: z.string().trim().max(80).optional(),
  prefs: Prefs.optional(),
});
const UnsubscribeBody = z.object({ endpoint: z.string().max(2000) });
const DevicePatch = z
  .object({ deviceName: z.string().trim().max(80).optional(), prefs: Prefs.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");
const TestBody = z.object({ id: z.number().int().positive().optional() }).optional();

type Row = typeof schema.pushSubscriptions.$inferSelect;

/** Public shape of a device: never the endpoint or keys (the endpoint is a bearer address). */
function publicDevice(r: Row) {
  let service = "";
  try {
    service = new URL(r.endpoint).hostname;
  } catch {
    service = "";
  }
  return {
    id: r.id,
    deviceName: r.deviceName,
    userAgent: r.userAgent,
    service,
    prefs: r.prefs,
    createdAt: r.createdAt,
    lastSentAt: r.lastSentAt,
    lastError: r.lastError,
    failures: r.failures,
  };
}

/** A readable name from the browser's user agent, used when the phone doesn't send one. */
export function guessDeviceName(ua: string): string {
  const browser = /SamsungBrowser/i.test(ua) ? "Samsung Internet" : /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const model = ua.match(/Android [\d.]+; ([^;)]+)/)?.[1]?.trim();
  if (model && /^SM-F9/i.test(model)) return `Galaxy Z Fold (${browser})`;
  if (model && model !== "K") return `${model} (${browser})`;
  if (/Android/i.test(ua)) return `Android phone (${browser})`;
  if (/iPhone|iPad/i.test(ua)) return `iPhone (${browser})`;
  if (/Macintosh/i.test(ua)) return `Mac (${browser})`;
  if (/Windows/i.test(ua)) return `Windows (${browser})`;
  return browser;
}

/** /api/push/* (inside the authenticated /api scope). */
export async function pushRoutes(app: FastifyInstance): Promise<void> {
  const db = () => getDb();

  app.get("/push/key", async () => {
    const v = await getVapid();
    return { publicKey: v.publicKey };
  });

  app.get("/push/devices", async () => (await db().select().from(schema.pushSubscriptions).orderBy(schema.pushSubscriptions.id)).map(publicDevice));

  app.post("/push/subscribe", async (req) => {
    const body = SubscribeBody.parse(req.body);
    const { endpoint, keys } = body.subscription;
    if (!isAllowedEndpoint(endpoint)) throw new HttpError(400, "That push address is not from a known push service.");
    const ua = String(req.headers["user-agent"] ?? "").slice(0, 300);
    const deviceName = body.deviceName || guessDeviceName(ua);
    const [existing] = await db().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.endpoint, endpoint));
    const values = {
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      deviceName: existing?.deviceName || deviceName,
      userAgent: ua,
      prefs: { ...(existing?.prefs ?? {}), ...(body.prefs ?? {}) },
      lastError: null,
      failures: 0,
    };
    const [row] = await db()
      .insert(schema.pushSubscriptions)
      .values(values)
      .onConflictDoUpdate({ target: schema.pushSubscriptions.endpoint, set: values })
      .returning();
    if (!existing) await recordEvent({ actor: "web", type: "push.subscribed", entity: "push_device", entityId: row!.id, data: { deviceName: row!.deviceName } });
    return publicDevice(row!);
  });

  app.post("/push/unsubscribe", async (req) => {
    const { endpoint } = UnsubscribeBody.parse(req.body);
    const rows = await db().delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.endpoint, endpoint)).returning({ id: schema.pushSubscriptions.id });
    if (rows.length) await recordEvent({ actor: "web", type: "push.unsubscribed", entity: "push_device", entityId: rows[0]!.id });
    return { ok: true, removed: rows.length };
  });

  app.patch("/push/devices/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = DevicePatch.parse(req.body);
    const [cur] = await db().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, id));
    if (!cur) throw notFound("Device not found");
    const [row] = await db()
      .update(schema.pushSubscriptions)
      .set({
        ...(body.deviceName !== undefined ? { deviceName: body.deviceName } : {}),
        ...(body.prefs ? { prefs: { ...cur.prefs, ...body.prefs } } : {}),
      })
      .where(eq(schema.pushSubscriptions.id, id))
      .returning();
    return publicDevice(row!);
  });

  app.delete("/push/devices/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const rows = await db().delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, id)).returning({ id: schema.pushSubscriptions.id });
    if (!rows.length) throw notFound("Device not found");
    await recordEvent({ actor: "web", type: "push.device_removed", entity: "push_device", entityId: id });
    return { ok: true };
  });

  /** Send a test now. Ignores quiet hours and per-type switches. */
  app.post("/push/test", async (req) => {
    const body = TestBody.parse(req.body);
    if (body?.id) {
      const [row] = await db().select({ id: schema.pushSubscriptions.id }).from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, body.id));
      if (!row) throw notFound("Device not found");
    }
    const r = await pushNotify(
      {
        type: "test",
        title: "Postroom test",
        body: "Notifications work on this device. Tap to open Today.",
        url: "/",
        tag: "test",
        actions: [{ action: "open", title: "Open", url: "/" }],
      },
      { deviceId: body?.id, force: true },
    );
    return { ok: r.sent > 0, sent: r.sent, failed: r.failed, removed: r.removed };
  });
}

/** /.well-known/assetlinks.json for the Android app, so it opens full screen without a URL bar. */
export function assetLinks(packageId: string, fingerprints: string): unknown[] {
  const prints = fingerprints
    .split(/[,\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  if (!prints.length || !packageId) return [];
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: packageId, sha256_cert_fingerprints: prints },
    },
  ];
}
