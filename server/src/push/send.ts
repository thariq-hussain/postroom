import webpush from "web-push";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { PushType } from "../db/schema.js";
import { logger } from "../lib/logger.js";
import { getVapid } from "./vapid.js";

/** What the service worker receives (web/public/sw.js reads these fields). */
export type PushMessage = {
  type: PushType | "test";
  title: string;
  body: string;
  /** Path inside the app to open, e.g. /posts/12. */
  url: string;
  /** Notifications with the same tag replace each other on the phone. */
  tag?: string;
  actions?: { action: string; title: string; url?: string }[];
  /** "Needs you" count for the app icon badge. */
  badge?: number;
  silent?: boolean;
  requireInteraction?: boolean;
  timestamp?: number;
};

export type PushRequest = { endpoint: string; method: "POST"; headers: Record<string, string>; body: Buffer | null };
export type PushResponse = { status: number; body?: string };
/** Sends one encrypted request to a push service. Tests replace it with setPushTransport(). */
export type PushTransport = (req: PushRequest) => Promise<PushResponse>;

const realTransport: PushTransport = async (req) => {
  if (process.env.VITEST) throw new Error("real Web Push is disabled in tests; call setPushTransport()");
  const res = await fetch(req.endpoint, {
    method: req.method,
    headers: req.headers,
    body: req.body ? new Uint8Array(req.body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, body: (await res.text().catch(() => "")).slice(0, 300) };
};

let transport: PushTransport = realTransport;

export function setPushTransport(next: PushTransport | undefined): void {
  transport = next ?? realTransport;
}

/**
 * Push services Postroom will talk to. A subscription pointing anywhere else is refused, so the
 * subscribe endpoint can't be used to make the server call arbitrary addresses.
 */
const PUSH_HOST_SUFFIXES = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

export function isAllowedEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

type SubRow = typeof schema.pushSubscriptions.$inferSelect;

export type DeliveryResult = "sent" | "removed" | "failed";

/** Topic header: at most 32 URL-safe characters; a newer message with the same topic replaces an undelivered one. */
function topicFor(tag: string | undefined): string | undefined {
  if (!tag) return undefined;
  const t = tag.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 32);
  return t || undefined;
}

/** Encrypt and send one message to one subscription. 404 and 410 mean the phone dropped it: the row is removed. */
export async function deliver(sub: SubRow, message: PushMessage): Promise<DeliveryResult> {
  const db = getDb();
  try {
    const vapid = await getVapid();
    const urgent = message.type === "failure" || message.type === "test";
    const details = webpush.generateRequestDetails(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(message),
      {
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: urgent ? 6 * 3600 : 24 * 3600,
        urgency: urgent || message.type === "review" ? "high" : "normal",
        topic: topicFor(message.tag),
      },
    );
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(details.headers)) if (v !== undefined) headers[k] = String(v);
    const res = await transport({ endpoint: details.endpoint, method: "POST", headers, body: details.body });
    if (res.status === 404 || res.status === 410) {
      await db.delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, sub.id));
      logger.info({ device: sub.id, status: res.status }, "push subscription gone; removed");
      return "removed";
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`push service answered ${res.status}${res.body ? `: ${res.body.slice(0, 120)}` : ""}`);
    await db.update(schema.pushSubscriptions).set({ lastSentAt: new Date(), lastError: null, failures: 0 }).where(eq(schema.pushSubscriptions.id, sub.id));
    return "sent";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ device: sub.id, err: msg }, "push send failed");
    await db
      .update(schema.pushSubscriptions)
      .set({ lastError: msg.slice(0, 300), failures: sql`${schema.pushSubscriptions.failures} + 1` })
      .where(and(eq(schema.pushSubscriptions.id, sub.id)))
      .catch(() => undefined);
    return "failed";
  }
}
