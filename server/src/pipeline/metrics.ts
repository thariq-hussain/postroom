/**
 * Metrics pulls and account health checks.
 */
import { and, desc, eq, gte, isNotNull } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getAccount, setAccountStatus } from "../lib/accounts.js";
import { recordEvent } from "../lib/events.js";
import { logger, redact } from "../lib/logger.js";
import { ACCOUNT_CHECKS, getPublisher } from "../publishers/index.js";
import { sendNotice } from "./publish.js";
import { refreshStaleProfiles } from "../lib/profiles.js";

const WINDOW_DAYS = 14;
const MIN_GAP_MS = 60 * 60_000;
const WARN_BEFORE_MS = 7 * 86_400_000;

/** "3 days", "5 hours", "20 minutes": never "0 days" for a token with hours left. */
export function timeLeftText(ms: number): string {
  if (ms >= 86_400_000) {
    const days = Math.round(ms / 86_400_000);
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const mins = Math.max(1, Math.floor(ms / 60_000));
  return `${mins} minute${mins === 1 ? "" : "s"}`;
}

/** Fetch metrics for real (not dry run) publications from the last 14 days. */
export async function pullMetrics(): Promise<{ updated: number }> {
  const db = getDb();
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
  const pubs = await db
    .select()
    .from(schema.publications)
    .where(
      and(
        eq(schema.publications.status, "published"),
        eq(schema.publications.dryRun, false),
        isNotNull(schema.publications.externalId),
        gte(schema.publications.publishedAt, since),
      ),
    );
  let updated = 0;
  for (const pub of pubs) {
    const publisher = getPublisher(pub.platform);
    if (!publisher.metrics || !pub.externalId) continue;
    const [last] = await db
      .select()
      .from(schema.metrics)
      .where(eq(schema.metrics.publicationId, pub.id))
      .orderBy(desc(schema.metrics.capturedAt))
      .limit(1);
    if (last && Date.now() - last.capturedAt.getTime() < MIN_GAP_MS) continue;
    try {
      const m = await publisher.metrics(pub.externalId);
      if (!Object.keys(m).length) continue;
      await db.insert(schema.metrics).values({
        publicationId: pub.id,
        impressions: m.impressions ?? null,
        likes: m.likes ?? null,
        comments: m.comments ?? null,
        reposts: m.reposts ?? null,
        clicks: m.clicks ?? null,
        raw: redact(m.raw ?? null),
      });
      updated++;
    } catch (err) {
      logger.warn({ publicationId: pub.id, platform: pub.platform, err: err instanceof Error ? err.message : String(err) }, "metrics pull failed");
    }
  }
  return { updated };
}

/**
 * Run each connected account's check, update status and expiry, warn 7 days before expiry.
 * Runs daily (accounts.check, 05:00). The checks themselves refresh what can be refreshed before it expires:
 * Threads and Instagram Login long-lived tokens (50 days old or under 10 days left), LinkedIn when the app has
 * programmatic refresh tokens (under 10 days left), and X every run (2 hour access tokens, refresh token).
 */
export async function checkAccounts(): Promise<void> {
  const db = getDb();
  for (const { kind, check } of ACCOUNT_CHECKS) {
    const acc = await getAccount(kind);
    if (!acc?.secretEnc) continue;
    let result: Awaited<ReturnType<typeof check>>;
    try {
      result = await check();
    } catch (err) {
      result = { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
    const fresh = await getAccount(kind);
    const expiresAt = result.expiresAt ?? fresh?.expiresAt ?? null;
    if (expiresAt && (!fresh?.expiresAt || fresh.expiresAt.getTime() !== expiresAt.getTime())) {
      await db.update(schema.accounts).set({ expiresAt }).where(eq(schema.accounts.kind, kind));
    }
    const left = expiresAt ? expiresAt.getTime() - Date.now() : Infinity;
    if (result.ok && result.renewable) {
      // Short-lived access token that the publisher renews itself (X): its expiry is not the account's.
      await setAccountStatus(kind, "ok");
    } else if (left <= 0) {
      await setAccountStatus(kind, "expired", "token has expired; reconnect the account");
      await recordEvent({ type: "account.expired", entity: "account", level: "error", data: { kind } });
      await sendNotice(`${kind} account token has expired. Reconnect it in Accounts.`, { level: "error", kind: "account", account: kind });
    } else if (!result.ok) {
      await setAccountStatus(kind, "error", result.detail);
      await recordEvent({ type: "account.check_failed", entity: "account", level: "warn", data: { kind, detail: result.detail } });
    } else if (left <= WARN_BEFORE_MS) {
      await setAccountStatus(kind, "expiring");
      const days = Math.max(0, Math.ceil(left / 86_400_000));
      await recordEvent({ type: "account.expiring", entity: "account", level: "warn", data: { kind, expiresAt: expiresAt?.toISOString(), days } });
      const text =
        kind === "x"
          ? `X can't renew its sign-in and stops working in ${timeLeftText(left)}. Tap Sign in with X in Accounts to keep it connected.`
          : `${kind} account token expires in ${timeLeftText(left)}. Reconnect it in Accounts.`;
      await sendNotice(text, { level: "warn", kind: "account", account: kind });
    } else {
      await setAccountStatus(kind, "ok");
    }
  }
  // Names and profile pictures for the post previews, after the checks so X has a fresh access token.
  await refreshStaleProfiles();
}
