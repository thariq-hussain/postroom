/**
 * How Postroom tells the user about results: one notifier (Telegram and push, wired in index.ts). Kept apart from
 * publish.ts so approval code can send notices without importing the publisher.
 */
import type { Platform } from "../db/schema.js";
import { logger } from "../lib/logger.js";

export type NotifyMeta = {
  level: "info" | "warn" | "error";
  /** attention: something the owner has to act on that no publish report covers (an approval voided, socials on hold). */
  kind: "published" | "dry_run" | "failed" | "unknown" | "warning" | "newsletter" | "account" | "attention";
  account?: string;
  postId?: number;
  publicationId?: number;
  newsletterId?: number;
  platform?: Platform | "newsletter";
  url?: string;
};
export type Notifier = (text: string, meta?: NotifyMeta) => unknown;

let notifier: Notifier | undefined;

/** Set the function that tells the user about results (Telegram). Pass undefined to remove it. */
export function setNotifier(fn: Notifier | undefined): void {
  notifier = fn;
}

/** Send a notice through the configured notifier. Never throws. */
export async function sendNotice(text: string, meta: NotifyMeta): Promise<void> {
  try {
    await notifier?.(text, meta);
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "notifier failed");
  }
}

export const PLATFORM_NAMES: Record<Platform | "newsletter", string> = {
  blog: "Blog",
  linkedin: "LinkedIn",
  x: "X",
  threads: "Threads",
  instagram: "Instagram",
  newsletter: "Newsletter",
};

/** "LinkedIn", "LinkedIn and X", "LinkedIn, X and Threads". */
export function listNames(platforms: (Platform | "newsletter")[]): string {
  const names = platforms.map((p) => PLATFORM_NAMES[p]);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
