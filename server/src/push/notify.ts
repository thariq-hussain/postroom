import { currentPublications, isCancelled } from "../pipeline/cancelled.js";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { logger } from "../lib/logger.js";
import { recordEvent } from "../lib/events.js";
import { getSettings, type Settings } from "../lib/settings.js";
import type { NotifyMeta } from "../pipeline/publish.js";
import { deliver, type PushMessage } from "./send.js";
import { appTz } from "../lib/tz.js";

export type PushOutcome = { sent: number; removed: number; failed: number; skipped: number; quiet: boolean };

const NONE: PushOutcome = { sent: 0, removed: 0, failed: 0, skipped: 0, quiet: false };

/** Minutes since midnight in the app time zone. */
function localMinutes(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: appTz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** True inside the quiet window. The window may cross midnight; start == end means no window. */
export function inQuietHours(n: Settings["notifications"], now: Date = new Date()): boolean {
  if (!n.quietHours.enabled) return false;
  const start = toMinutes(n.quietHours.start);
  const end = toMinutes(n.quietHours.end);
  if (start === end) return false;
  const t = localMinutes(now);
  return start < end ? t >= start && t < end : t >= start || t < end;
}

/** What needs the owner: posts waiting for review plus stories on today's shortlist. Shown as the icon badge. */
export async function needsYouCount(): Promise<number> {
  const db = getDb();
  const [posts] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.posts).where(eq(schema.posts.status, "in_review"));
  const [stories] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.stories).where(eq(schema.stories.status, "shortlisted"));
  return (posts?.n ?? 0) + (stories?.n ?? 0);
}

/**
 * Send a notification to every subscribed device that wants this type. Respects quiet hours
 * (failures still arrive, silently, unless the owner turned that off). Never throws.
 * `deviceId` sends to one device only and, with `force`, ignores quiet hours and per-type switches (Send test).
 */
export async function pushNotify(message: PushMessage, opts: { deviceId?: number; force?: boolean; now?: Date } = {}): Promise<PushOutcome> {
  try {
    const db = getDb();
    const subs = await db
      .select()
      .from(schema.pushSubscriptions)
      .where(opts.deviceId ? eq(schema.pushSubscriptions.id, opts.deviceId) : undefined)
      .orderBy(asc(schema.pushSubscriptions.id));
    if (subs.length === 0) return { ...NONE };

    const settings = await getSettings();
    const quiet = !opts.force && inQuietHours(settings.notifications, opts.now);
    if (quiet && !(message.type === "failure" && settings.notifications.urgentDuringQuiet)) {
      logger.info({ type: message.type }, "quiet hours: push held back");
      return { ...NONE, skipped: subs.length, quiet: true };
    }
    const payload: PushMessage = {
      ...message,
      silent: message.silent || quiet,
      timestamp: message.timestamp ?? Date.now(),
      badge: message.badge ?? (await needsYouCount().catch(() => undefined)),
    };

    const out: PushOutcome = { ...NONE, quiet };
    for (const sub of subs) {
      const wants = opts.force || message.type === "test" || sub.prefs[message.type as keyof typeof sub.prefs] !== false;
      if (!wants) {
        out.skipped++;
        continue;
      }
      const r = await deliver(sub, payload);
      out[r]++;
    }
    if (out.sent || out.failed || out.removed) {
      await recordEvent({ type: "push.sent", data: { type: message.type, sent: out.sent, failed: out.failed, removed: out.removed, quiet } });
    }
    return out;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "push notify failed");
    return { ...NONE };
  }
}

// ------------------------------------------------------------------ call sites

const NAMES: Record<Platform | "newsletter", string> = {
  blog: "Blog",
  linkedin: "LinkedIn",
  x: "X",
  threads: "Threads",
  instagram: "Instagram",
  newsletter: "Newsletter",
};

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}...` : t;
}

/** 06:30 shortlist is ready. */
export async function pushShortlist(storyIds: number[]): Promise<void> {
  if (storyIds.length === 0) return;
  const rows = await getDb().select({ id: schema.stories.id, title: schema.stories.title }).from(schema.stories).where(inArray(schema.stories.id, storyIds));
  const top = storyIds.map((id) => rows.find((r) => r.id === id)).find(Boolean);
  await pushNotify({
    type: "shortlist",
    title: `Today's shortlist: ${storyIds.length} ${storyIds.length === 1 ? "story" : "stories"}`,
    body: top ? `Top pick: ${clip(top.title, 120)}. Swipe to pick one.` : "Swipe to pick one.",
    url: "/",
    tag: "shortlist",
    actions: [{ action: "open", title: "Open", url: "/" }],
  });
}

/** A post stopped and won't retry by itself (budget, disk): say why and open it. */
export async function pushPostStopped(postId: number, reason: string): Promise<void> {
  const [p] = await getDb().select({ title: schema.posts.title, seed: schema.posts.seed }).from(schema.posts).where(eq(schema.posts.id, postId));
  const name = p?.title || p?.seed || `Post ${postId}`;
  await pushNotify({
    type: "failure",
    title: `Post stopped: ${clip(name, 60)}`,
    body: clip(reason, 200),
    url: `/posts/${postId}`,
    tag: `post-${postId}`,
    actions: [{ action: "open", title: "Open", url: `/posts/${postId}` }],
  });
}

export async function pushAutoPicked(postId: number): Promise<void> {
  await pushNotify({ type: "general", title: "Picked the top story", body: `No pick came in, so post #${postId} is being written from the top story.`, url: `/posts/${postId}`, tag: `post-${postId}` });
}

/** A post is ready to review. "Approve" opens the post at the approve slider; it never approves by itself. */
export async function pushReview(postId: number): Promise<void> {
  const [p] = await getDb().select({ title: schema.posts.title, seed: schema.posts.seed }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) return;
  const title = p.title || p.seed || `Post ${postId}`;
  await pushNotify({
    type: "review",
    title: "Ready to review",
    body: clip(title, 160),
    url: `/posts/${postId}`,
    tag: `post-${postId}`,
    requireInteraction: true,
    actions: [
      { action: "approve", title: "Approve", url: `/posts/${postId}?approve=1` },
      { action: "open", title: "Open", url: `/posts/${postId}` },
    ],
  });
}

export async function pushNewsletterReview(id: number): Promise<void> {
  const [n] = await getDb().select({ subject: schema.newsletters.subject }).from(schema.newsletters).where(eq(schema.newsletters.id, id));
  if (!n) return;
  await pushNotify({
    type: "newsletter",
    title: "Newsletter ready to review",
    body: clip(n.subject || "This week's issue", 160),
    url: `/newsletter/${id}`,
    tag: `newsletter-${id}`,
    actions: [{ action: "open", title: "Open", url: `/newsletter/${id}` }],
  });
}

/** Once every publication of a post has finished: one summary per set of outcomes, never twice. */
export async function pushPublishReport(postId: number): Promise<void> {
  const db = getDb();
  const all = await db.select().from(schema.publications).where(eq(schema.publications.postId, postId)).orderBy(asc(schema.publications.id));
  // An old row cancelled by a newer approval isn't part of this round of publishing.
  const pubs = currentPublications(all);
  if (pubs.length === 0 || pubs.some((p) => p.status === "pending" || p.status === "publishing")) return;
  if (pubs.every((p) => isCancelled(p))) return;
  const signature = pubs.map((p) => `${p.id}:${p.status}`).join(",");
  const [seen] = await db
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(and(eq(schema.events.type, "push.report_sent"), eq(schema.events.entityId, postId), sql`${schema.events.data}->>'signature' = ${signature}`))
    .limit(1);
  if (seen) return;
  await recordEvent({ type: "push.report_sent", entity: "post", entityId: postId, data: { signature } });

  const bad = pubs.filter((p) => (p.status === "failed" && !isCancelled(p)) || p.status === "unknown");
  const ok = pubs.filter((p) => p.status === "published");
  const dry = ok.length > 0 && ok.every((p) => p.dryRun);
  const [post] = await db.select({ title: schema.posts.title }).from(schema.posts).where(eq(schema.posts.id, postId));
  const names = (list: typeof pubs) => list.map((p) => NAMES[p.platform]).join(", ");
  const parts: string[] = [];
  if (ok.length) parts.push(`${dry ? "Dry run" : "Out"} on ${names(ok)}.`);
  if (bad.length) parts.push(`Needs you: ${names(bad)}.`);
  await pushNotify({
    type: bad.length ? "failure" : "report",
    title: bad.length ? `Publishing needs you: ${clip(post?.title ?? `post ${postId}`, 60)}` : `${dry ? "Dry run done" : "Published"}: ${clip(post?.title ?? `post ${postId}`, 70)}`,
    body: parts.join(" ") || "Publishing finished.",
    url: bad.length ? "/queue" : `/posts/${postId}`,
    tag: `report-${postId}`,
    actions: [{ action: "open", title: bad.length ? "Open queue" : "Open", url: bad.length ? "/queue" : `/posts/${postId}` }],
  });
}

/** Results that pushPublishReport already summarises. */
const COVERED_BY_REPORT = new Set(["published", "dry_run", "failed", "unknown"]);

/** Notifier for publish.ts and metrics.ts notices (failures, token expiry, newsletter). */
export async function pushNotice(text: string, meta?: NotifyMeta): Promise<void> {
  if (!meta) return;
  if (meta.postId !== undefined && meta.publicationId !== undefined && COVERED_BY_REPORT.has(meta.kind)) return;
  if (meta.kind === "account") {
    await pushNotify({ type: "account", title: meta.level === "error" ? "Account needs reconnecting" : "Account token expiring", body: clip(text, 200), url: "/accounts", tag: `account-${meta.account ?? "any"}` });
    return;
  }
  const attention = meta.kind === "attention";
  const failure = attention || meta.level === "error" || meta.kind === "failed" || meta.kind === "unknown";
  const isNewsletter = meta.platform === "newsletter" || meta.newsletterId !== undefined;
  if (!failure && meta.kind === "warning") return; // warnings stay in Telegram and Activity
  await pushNotify({
    type: failure ? "failure" : isNewsletter ? "newsletter" : "general",
    title: attention ? "Needs you" : failure ? "Something failed" : isNewsletter ? "Newsletter" : "Postroom",
    body: clip(text, 200),
    url: isNewsletter ? (meta.newsletterId ? `/newsletter/${meta.newsletterId}` : "/newsletter") : meta.postId ? `/posts/${meta.postId}` : "/activity",
    tag: isNewsletter ? `newsletter-${meta.newsletterId ?? "any"}` : undefined,
  });
}

export async function pushGeneral(title: string, body: string, url: string): Promise<void> {
  await pushNotify({ type: "general", title, body: clip(body, 200), url });
}
