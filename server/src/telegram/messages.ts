import { isCancelled } from "../pipeline/cancelled.js";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { stat } from "node:fs/promises";
import { getDb, schema } from "../db/client.js";
import { loadConfig } from "../config.js";
import { logger } from "../lib/logger.js";
import { recordEvent } from "../lib/events.js";
import { contactSheet, mediaPath } from "../images/index.js";
import { getPost } from "../api/actions.js";
import type { NotifyMeta } from "../pipeline/publish.js";
import {
  cardButtons,
  controlText,
  PLATFORM_ORDER,
  reportButtons,
  reportText,
  reviewCaption,
  shortlistButtons,
  shortlistText,
  truncate,
  firstLines,
  variantPreview,
} from "./render.js";
import { cb } from "./callbacks.js";
import { getTelegramApi, type Keyboard, type Photo, type TgApi } from "./transport.js";

/** Outbound messages. Each one is a no-op (logged) when the bot is not running. */

function connection(what: string): { api: TgApi; chatId: string } | undefined {
  const t = getTelegramApi();
  if (!t) logger.info({ what }, "telegram bot not running; message not sent");
  return t;
}

/** Plain message to the owner. Never throws. */
export async function notify(text: string): Promise<void> {
  const t = connection("notify");
  if (!t) return;
  try {
    await t.api.sendMessage(t.chatId, truncate(text, 4000));
  } catch (err) {
    logger.warn({ err }, "telegram notify failed");
  }
}

/** Per-publication results that the publishing report (sendPublishReport) already covers. */
const COVERED_BY_REPORT = new Set(["published", "dry_run", "failed", "unknown"]);

/**
 * Notifier for publish.ts (setNotifier). Results for one post are folded into the single publishing
 * report sent by the publish.variant worker; everything else (warnings, accounts, newsletter) is sent as is.
 */
export async function publishNotice(text: string, meta?: NotifyMeta): Promise<void> {
  if (meta?.postId !== undefined && meta.publicationId !== undefined && COVERED_BY_REPORT.has(meta.kind)) return;
  await notify(text);
}

export async function sendShortlist(storyIds: number[]): Promise<void> {
  const t = connection("shortlist");
  if (!t) return;
  const rows = storyIds.length
    ? await getDb().select().from(schema.stories).where(inArray(schema.stories.id, storyIds))
    : [];
  const stories = storyIds.map((id) => rows.find((r) => r.id === id)).filter((s): s is NonNullable<typeof s> => Boolean(s));
  const buttons: Keyboard = stories.length ? shortlistButtons(stories) : [[{ text: "Write about...", data: cb("wa") }]];
  await t.api.sendMessage(t.chatId, shortlistText(stories), { buttons });
  await recordEvent({ actor: "system", type: "telegram.shortlist_sent", data: { storyIds } });
}

/** Remove (or at least disarm) the messages of an older review card. */
async function clearCard(t: { api: TgApi; chatId: string }, ids: number[]): Promise<void> {
  for (const id of ids) {
    try {
      await t.api.deleteMessage(t.chatId, id);
    } catch {
      // Telegram refuses deletes after 48 hours; drop the buttons instead.
      await t.api.editButtons(t.chatId, id, undefined).catch(() => undefined);
    }
  }
}

/** Contact sheet of the rendered formats, otherwise the selected banner. */
async function reviewImage(postId: number): Promise<Photo | undefined> {
  try {
    const sheet = await contactSheet(postId);
    if (sheet) return { buffer: sheet, filename: `post-${postId}.png` };
  } catch (err) {
    logger.warn({ err, postId }, "contact sheet failed, using the banner");
  }
  const [banner] = await getDb()
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.postId, postId), eq(schema.assets.kind, "banner"), eq(schema.assets.selected, true)))
    .orderBy(desc(schema.assets.createdAt))
    .limit(1);
  if (!banner) return undefined;
  try {
    const file = mediaPath(banner.path);
    await stat(file);
    return { path: file };
  } catch {
    return undefined;
  }
}

/**
 * Review card: picture with title, quality and first lines; one preview per enabled platform;
 * then the control message with the buttons. Replaces the previous card.
 */
export async function sendReview(postId: number): Promise<void> {
  const t = connection("review");
  if (!t) return;
  const post = await getPost(postId);
  if (!post) return;
  await clearCard(t, post.reviewMessageIds);
  const ids: number[] = [];
  try {
    const caption = reviewCaption(post);
    const photo = await reviewImage(postId);
    if (photo) {
      try {
        ids.push(await t.api.sendPhoto(t.chatId, photo, caption));
      } catch (err) {
        logger.warn({ err, postId }, "review photo failed, sending text");
        ids.push(await t.api.sendMessage(t.chatId, caption));
      }
    } else {
      ids.push(await t.api.sendMessage(t.chatId, caption));
    }
    const variants = (await getDb().select().from(schema.variants).where(eq(schema.variants.postId, postId)))
      .filter((v) => v.enabled)
      .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform));
    for (const v of variants) ids.push(await t.api.sendMessage(t.chatId, variantPreview(v)));
    ids.push(
      await t.api.sendMessage(
        t.chatId,
        controlText(
          post,
          variants.map((v) => v.platform),
        ),
        { buttons: cardButtons(postId) },
      ),
    );
  } finally {
    await getDb().update(schema.posts).set({ reviewMessageIds: ids }).where(eq(schema.posts.id, postId));
  }
  await recordEvent({ actor: "system", type: "telegram.review_sent", entity: "post", entityId: postId });
}

export async function sendNewsletterReview(id: number): Promise<void> {
  const t = connection("newsletter review");
  if (!t) return;
  const [n] = await getDb().select().from(schema.newsletters).where(eq(schema.newsletters.id, id));
  if (!n) return;
  const lines = [`Newsletter for the week of ${n.weekStart}`, `Subject: ${n.subject || "(none)"}`];
  if (n.preheader) lines.push(`Preheader: ${n.preheader}`);
  lines.push("", truncate(firstLines(n.bodyMd, 12), 2500));
  const text = lines.join("\n");
  const buttons: Keyboard = [[{ text: "Approve", data: cb("na", id) }]];
  const base = loadConfig().PUBLIC_URL.replace(/\/+$/, "");
  if (/^https?:\/\//.test(base)) buttons.push([{ text: "Edit in web", url: `${base}/newsletter/${id}` }]);
  const body = base ? text : `${text}\n\nTo edit it, open the newsletter in the web app.`;
  await t.api.sendMessage(t.chatId, body, { buttons });
  await recordEvent({ actor: "system", type: "telegram.newsletter_review_sent", entity: "newsletter", entityId: id });
}

/**
 * Publishing report: sent once every publication of the post has finished (or `force`).
 * The same set of outcomes is never reported twice.
 */
export async function sendPublishReport(postId: number, opts: { force?: boolean } = {}): Promise<boolean> {
  const pubs = await getDb()
    .select()
    .from(schema.publications)
    .where(eq(schema.publications.postId, postId))
    .orderBy(asc(schema.publications.id));
  if (pubs.length === 0) return false;
  if (!opts.force && pubs.some((p) => p.status === "pending" || p.status === "publishing")) return false;
  // Nothing to report when every row was only cancelled (the approval was taken back before anything ran).
  if (!opts.force && pubs.every((p) => isCancelled(p))) return false;
  const signature = pubs.map((p) => `${p.id}:${p.status}`).join(",");
  const [seen] = await getDb()
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.type, "telegram.report_sent"),
        eq(schema.events.entityId, postId),
        sql`${schema.events.data}->>'signature' = ${signature}`,
      ),
    )
    .limit(1);
  if (seen && !opts.force) return false;
  const t = connection("publish report");
  if (!t) return false;
  const post = await getPost(postId);
  const buttons = reportButtons(pubs);
  await t.api.sendMessage(t.chatId, reportText({ id: postId, title: post?.title ?? "" }, pubs), buttons.length ? { buttons } : {});
  await recordEvent({ actor: "system", type: "telegram.report_sent", entity: "post", entityId: postId, data: { signature } });
  return true;
}
