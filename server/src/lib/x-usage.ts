/**
 * X bills each API call (pay per use), so every call Postroom makes to api.x.com lands in the usage table like
 * an AI call: it shows on the Usage screen and counts toward the daily and monthly budgets.
 *
 * Reads are billed per post or user returned, once per UTC day for the same one (X's own deduplication), so
 * repeated reads of one post on one day are recorded once. That memory lives in the process; after a restart
 * the first read of the day is counted again, which errs on the side of a higher total.
 */
import { getDb, schema } from "../db/client.js";
import { logger } from "./logger.js";
import { X_PRICES, hasLink } from "../providers/prices.js";

export type XCall =
  | { kind: "post"; text: string }
  | { kind: "delete" }
  | { kind: "post-read"; id: string }
  | { kind: "user-read"; id: string };

const seen = new Map<string, Set<string>>();

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** True the first time this key is seen on this UTC day. */
function firstToday(key: string, now: Date): boolean {
  const day = utcDay(now);
  for (const d of seen.keys()) if (d !== day) seen.delete(d);
  let set = seen.get(day);
  if (!set) seen.set(day, (set = new Set()));
  if (set.has(key)) return false;
  set.add(key);
  return true;
}

/** What one call costs and how it is filed. Null when X does not charge it again today. */
export function xCallCost(call: XCall, now: Date = new Date()): { purpose: string; model: string; costUsd: number } | null {
  switch (call.kind) {
    case "post":
      return hasLink(call.text)
        ? { purpose: "x_posts", model: "post-create-with-link", costUsd: X_PRICES.postCreateWithLink }
        : { purpose: "x_posts", model: "post-create", costUsd: X_PRICES.postCreate };
    case "delete":
      return { purpose: "x_posts", model: "post-delete", costUsd: X_PRICES.postDelete };
    case "post-read":
      return firstToday(`post:${call.id}`, now) ? { purpose: "x_reads", model: "post-read", costUsd: X_PRICES.postRead } : null;
    case "user-read":
      return firstToday(`user:${call.id}`, now) ? { purpose: "x_reads", model: "user-read", costUsd: X_PRICES.userRead } : null;
  }
}

/** Record a successful X call. Never throws: a failed insert must not fail a post. */
export async function recordXCall(call: XCall, now: Date = new Date()): Promise<void> {
  const c = xCallCost(call, now);
  if (!c) return;
  try {
    await getDb().insert(schema.usage).values({ provider: "x", model: c.model, purpose: c.purpose, costUsd: c.costUsd, at: now });
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "x usage insert failed");
  }
}

/** For tests. */
export function resetXUsageMemory(): void {
  seen.clear();
}
