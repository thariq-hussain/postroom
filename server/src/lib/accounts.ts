import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { AccountKind } from "../db/schema.js";
import { decryptJson, encryptJson } from "./crypto.js";

export type AccountSecret = Record<string, string | number | undefined>;

export async function getAccount(kind: AccountKind) {
  const [row] = await getDb().select().from(schema.accounts).where(eq(schema.accounts.kind, kind));
  return row;
}

/** Decrypted secret for a provider/platform, or undefined when not connected. */
export async function getSecret<T extends AccountSecret = AccountSecret>(kind: AccountKind): Promise<T | undefined> {
  const row = await getAccount(kind);
  if (!row?.secretEnc) return undefined;
  return decryptJson<T>(row.secretEnc);
}

export async function saveAccount(
  kind: AccountKind,
  input: { secret?: AccountSecret; meta?: Record<string, unknown>; displayName?: string; expiresAt?: Date | null },
): Promise<void> {
  const existing = await getAccount(kind);
  const values = {
    kind,
    displayName: input.displayName ?? existing?.displayName ?? "",
    secretEnc: input.secret ? encryptJson({ ...(existing?.secretEnc ? decryptJson<AccountSecret>(existing.secretEnc) : {}), ...input.secret }) : existing?.secretEnc ?? null,
    meta: { ...(existing?.meta ?? {}), ...(input.meta ?? {}) },
    expiresAt: input.expiresAt === undefined ? existing?.expiresAt ?? null : input.expiresAt,
    status: "ok" as const,
    updatedAt: new Date(),
  };
  await getDb()
    .insert(schema.accounts)
    .values(values)
    .onConflictDoUpdate({ target: schema.accounts.kind, set: values });
}

export async function setAccountStatus(kind: AccountKind, status: "ok" | "expiring" | "expired" | "error", lastError?: string) {
  await getDb()
    .update(schema.accounts)
    .set({ status, lastError: lastError ?? null, lastCheckedAt: new Date() })
    .where(eq(schema.accounts.kind, kind));
}

/**
 * Whether the account keeps itself signed in, so its saved expiry is only the current short access token's.
 * X: 2 hour access tokens renewed with the refresh token (needs the refresh token and the app's client ID).
 * Returns only a yes or no, never anything from the secret.
 */
export function renewsItself(row: Pick<typeof schema.accounts.$inferSelect, "kind" | "secretEnc">): boolean {
  if (row.kind !== "x" || !row.secretEnc) return false;
  try {
    const s = decryptJson<AccountSecret>(row.secretEnc);
    return Boolean(s.refreshToken && s.clientId);
  } catch {
    return false;
  }
}

/** Public shape: never includes secrets. */
export function publicAccount(row: typeof schema.accounts.$inferSelect) {
  return {
    kind: row.kind,
    displayName: row.displayName,
    connected: Boolean(row.secretEnc),
    meta: row.meta,
    expiresAt: row.expiresAt,
    status: row.status,
    lastCheckedAt: row.lastCheckedAt,
    lastError: row.lastError,
    renews: renewsItself(row),
  };
}

/** Merge non-secret meta fields into an account without touching its secret, status or expiry. */
export async function mergeAccountMeta(kind: AccountKind, meta: Record<string, unknown>): Promise<void> {
  const row = await getAccount(kind);
  if (!row) return;
  await getDb()
    .update(schema.accounts)
    .set({ meta: { ...(row.meta ?? {}), ...meta } })
    .where(eq(schema.accounts.kind, kind));
}
