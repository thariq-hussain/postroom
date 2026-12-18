import webpush from "web-push";
import { eq } from "drizzle-orm";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import { decryptJson, encryptJson } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";
import { recordEvent } from "../lib/events.js";

/**
 * VAPID keys identify this server to the browsers' push services. No account anywhere is needed.
 * VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY in the environment win; otherwise a pair is made on first use
 * and kept in the settings table, the private half encrypted with APP_SECRET like account keys.
 */
export const VAPID_SETTING_KEY = "push.vapid";

type Stored = { publicKey: string; privateKeyEnc: string; createdAt: string };

export type Vapid = { publicKey: string; privateKey: string; subject: string; source: "env" | "stored" };

function subject(): string {
  const cfg = loadConfig();
  if (cfg.VAPID_SUBJECT && /^(mailto:|https:\/\/)/.test(cfg.VAPID_SUBJECT)) return cfg.VAPID_SUBJECT;
  if (cfg.PUBLIC_URL.startsWith("https://")) return cfg.PUBLIC_URL.replace(/\/+$/, "");
  return "mailto:postroom@localhost.localdomain";
}

async function readStored(): Promise<Stored | undefined> {
  const [row] = await getDb().select().from(schema.settings).where(eq(schema.settings.key, VAPID_SETTING_KEY));
  const v = row?.value as Partial<Stored> | undefined;
  if (v && typeof v.publicKey === "string" && typeof v.privateKeyEnc === "string") return v as Stored;
  return undefined;
}

export async function getVapid(): Promise<Vapid> {
  const cfg = loadConfig();
  if (cfg.VAPID_PUBLIC_KEY && cfg.VAPID_PRIVATE_KEY) {
    return { publicKey: cfg.VAPID_PUBLIC_KEY, privateKey: cfg.VAPID_PRIVATE_KEY, subject: subject(), source: "env" };
  }
  let stored = await readStored();
  if (!stored) {
    const keys = webpush.generateVAPIDKeys();
    const value: Stored = {
      publicKey: keys.publicKey,
      privateKeyEnc: encryptJson({ privateKey: keys.privateKey }).toString("base64"),
      createdAt: new Date().toISOString(),
    };
    // Two first calls at once: only one pair wins, both read it back.
    await getDb().insert(schema.settings).values({ key: VAPID_SETTING_KEY, value }).onConflictDoNothing();
    stored = await readStored();
    if (!stored) throw new Error("could not store the push keys");
    if (stored.publicKey === keys.publicKey) {
      logger.info("made a new Web Push key pair");
      await recordEvent({ type: "push.keys_created" });
    }
  }
  const { privateKey } = decryptJson<{ privateKey: string }>(Buffer.from(stored.privateKeyEnc, "base64"));
  return { publicKey: stored.publicKey, privateKey, subject: subject(), source: "stored" };
}
