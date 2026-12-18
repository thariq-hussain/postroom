import { approveWithArt } from "../pipeline/approve-art.js";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { loadConfig } from "../config.js";
import { logger } from "../lib/logger.js";
import { recordEvent } from "../lib/events.js";
import { getSettings } from "../lib/settings.js";
import { pickStory, skipStory, createManualPost } from "../pipeline/pick.js";
import { editPost } from "../pipeline/edit.js";
import { editRunning } from "../lib/edit-runs.js";
import { ApprovalBlockedError, approvePost, setSchedule } from "../pipeline/approve.js";
import { regenerateImages } from "../images/index.js";
import {
  approveNewsletter,
  getPost,
  editBlocked,
  markPublished,
  retryPublication,
  setPlatformEnabled,
  skipPost,
} from "../api/actions.js";
import { isPaused, setPaused } from "../api/runtime.js";
import {
  atLocalTime,
  formatLocal,
  lastIngestAt,
  postsInProgress,
  postsInReview,
  queueHealth,
  shortlistedStories,
  sourcesWithErrors,
  spendSummary,
  upcomingPublications,
} from "../api/queries.js";
import { parseCallback, TARGET_CODES, type Callback } from "./callbacks.js";
import {
  cardButtons,
  editPromptText,
  editTargetButtons,
  HELP_TEXT,
  isWritePrompt,
  label,
  parseEditPrompt,
  platformButtons,
  PLATFORM_ORDER,
  reportButtons,
  scheduledText,
  scheduleButtons,
  truncate,
  WRITE_PROMPT,
} from "./render.js";
import { notify } from "./messages.js";
import { getTelegramApi, runInBackground, type Keyboard, type TgApi } from "./transport.js";

/**
 * Everything the bot does on an incoming update, as plain functions over a TgApi.
 * bot.ts turns grammY updates into `Incoming`; tests call handleUpdate() with a fake TgApi.
 */
export type Incoming = {
  chatId: string | number | undefined;
  messageId?: number;
  text?: string;
  replyTo?: { messageId: number; text?: string; fromBot: boolean };
  callback?: { id: string; data?: string; messageId?: number };
};

type Conn = { api: TgApi; chatId: string };

// --- chat gating -----------------------------------------------------------------------------

const lastWarned = new Map<string, number>();
const WARN_EVERY_MS = 10 * 60_000;

export function isAllowedChat(chatId: string | number | undefined, allowed: string): boolean {
  return Boolean(allowed) && chatId !== undefined && String(chatId) === allowed;
}

async function recordStranger(chatId: string | number | undefined): Promise<void> {
  const key = String(chatId ?? "none");
  const now = Date.now();
  if ((lastWarned.get(key) ?? 0) > now - WARN_EVERY_MS) return;
  lastWarned.set(key, now);
  if (lastWarned.size > 1000) lastWarned.clear();
  await recordEvent({ actor: "telegram", type: "telegram.unauthorized", level: "warn", data: { chatId: key } });
}

/** For tests: forget the warn throttle. */
export function resetGateForTests(): void {
  lastWarned.clear();
}

export async function handleUpdate(u: Incoming): Promise<void> {
  const t = getTelegramApi();
  if (!t) return;
  if (!isAllowedChat(u.chatId, t.chatId)) {
    await recordStranger(u.chatId);
    return;
  }
  if (u.callback) return handleCallback(t, u.callback);
  const text = u.text?.trim();
  if (!text) return;
  if (u.replyTo?.fromBot) {
    const handled = await handleReply(t, u.replyTo, text);
    if (handled) return;
  }
  if (text.startsWith("/")) return handleCommand(t, text);
  await t.api.sendMessage(t.chatId, "Send /help to see what I can do, or /write with a link or an idea.");
}

// --- replies to bot prompts ------------------------------------------------------------------

async function handleReply(t: Conn, replyTo: NonNullable<Incoming["replyTo"]>, text: string): Promise<boolean> {
  const edit = parseEditPrompt(replyTo.text);
  if (edit) {
    await startEdit(t, edit.postId, edit.target, text);
    return true;
  }
  if (isWritePrompt(replyTo.text)) {
    await startManualPost(t, text);
    return true;
  }
  return false;
}

async function startEdit(t: Conn, postId: number, target: Parameters<typeof editPost>[1], instruction: string): Promise<void> {
  const post = await getPost(postId);
  if (!post) return void (await t.api.sendMessage(t.chatId, "That post is gone."));
  const blocked = await editBlocked(postId, `Post #${postId} is already out, so I can't edit it.`);
  if (blocked) return void (await t.api.sendMessage(t.chatId, blocked));
  if (post.status === "skipped") return void (await t.api.sendMessage(t.chatId, `Post #${postId} was skipped.`));
  if (editRunning(postId)) return void (await t.api.sendMessage(t.chatId, `I'm still on your last edit of post #${postId}. Send this one again when its card arrives.`));
  await t.api.sendMessage(t.chatId, "On it. A fresh card follows when the edit is done.");
  runInBackground(
    `edit post ${postId}`,
    async () => {
      // editPost queues review.send, which replaces the card.
      await editPost(postId, target, instruction, "telegram");
    },
    async (err) => notify(`The edit of post #${postId} failed: ${truncate(errorText(err), 300)}`),
  );
}

async function startManualPost(t: Conn, seed: string): Promise<void> {
  const clean = seed.trim();
  if (!clean) return void (await t.api.sendMessage(t.chatId, "Send /write followed by a link or an idea."));
  const postId = await createManualPost(clean.slice(0, 2000), "telegram");
  await t.api.sendMessage(t.chatId, `Got it. Post #${postId} is on its way. I'll send the card when it's ready.`);
}

// --- commands ---------------------------------------------------------------------------------

export function parseCommand(text: string): { name: string; args: string } {
  const [head = "", ...rest] = text.trim().split(/\s+/);
  const name = head.replace(/^\//, "").replace(/@.*$/, "").toLowerCase();
  return { name, args: text.trim().slice(head.length).trim() };
}

async function handleCommand(t: Conn, text: string): Promise<void> {
  const { name, args } = parseCommand(text);
  const say = (msg: string, buttons?: Keyboard) => t.api.sendMessage(t.chatId, msg, buttons ? { buttons } : {});
  switch (name) {
    case "start":
    case "help":
      await say(HELP_TEXT);
      return;
    case "today":
      await say(await todayText());
      return;
    case "queue":
      await say(await queueText());
      return;
    case "write":
      if (!args) {
        await t.api.sendMessage(t.chatId, WRITE_PROMPT, { forceReply: { placeholder: "Link or idea" } });
        return;
      }
      await startManualPost(t, args);
      return;
    case "pause":
      await setPaused(true, "telegram");
      await say("Paused. No picks or posts go out until you send /resume.");
      return;
    case "resume":
      await setPaused(false, "telegram");
      await say("Resumed. Held jobs run within the hour.");
      return;
    case "status":
      await say(await statusText());
      return;
    case "budget":
      await say(await budgetText());
      return;
    default:
      await say("I don't know that one. Send /help.");
  }
}

export async function todayText(): Promise<string> {
  const [stories, drafting, review, upcoming] = await Promise.all([
    shortlistedStories(),
    postsInProgress(),
    postsInReview(),
    upcomingPublications(10),
  ]);
  const lines: string[] = [];
  lines.push(stories.length ? "Shortlist:" : "No stories waiting on a pick.");
  stories.forEach((s, i) => lines.push(`${i + 1}. ${truncate(s.title, 90)} (score ${s.score ?? "?"})`));
  if (drafting.length) {
    lines.push("", "Being written:");
    drafting.forEach((p) => lines.push(`#${p.id} ${truncate(p.title || "Untitled", 80)}`));
  }
  if (review.length) {
    lines.push("", "Waiting for your approval:");
    review.forEach((p) => lines.push(`#${p.id} ${truncate(p.title || "Untitled", 80)}`));
  }
  const soon = upcoming.filter((p) => p.runAt && p.runAt.getTime() < Date.now() + 24 * 3600_000);
  lines.push("", soon.length ? "Next 24 hours:" : "Nothing scheduled in the next 24 hours.");
  soon.forEach((p) => lines.push(`${formatLocal(p.runAt)} ${label(p.platform)}: ${truncate(p.postTitle || "Untitled", 60)}`));
  if (await isPaused()) lines.push("", "Paused. Send /resume to carry on.");
  return lines.join("\n");
}

export async function queueText(): Promise<string> {
  const upcoming = await upcomingPublications(15);
  if (upcoming.length === 0) return "Nothing scheduled.";
  const lines = ["Coming up:"];
  for (const p of upcoming) {
    const dry = p.dryRun ? " (dry run)" : "";
    lines.push(`${formatLocal(p.runAt)} ${label(p.platform)}${dry}: #${p.postId} ${truncate(p.postTitle || "Untitled", 60)}`);
  }
  if (await isPaused()) lines.push("", "Paused, so these wait until /resume.");
  return lines.join("\n");
}

export async function statusText(): Promise<string> {
  const [settings, q, last, broken, paused] = await Promise.all([
    getSettings(),
    queueHealth(),
    lastIngestAt(),
    sourcesWithErrors(),
    isPaused(),
  ]);
  const dry = loadConfig().DRY_RUN;
  const live = Object.entries(settings.platforms.live)
    .filter(([, v]) => v)
    .map(([k]) => k);
  const lines = [
    dry ? "Mode: DRY RUN, nothing is posted." : `Mode: live for ${live.length ? live.join(", ") : "no platforms yet"}.`,
    `Kill switch: ${settings.platforms.killSwitch ? "ON, all publishing stopped" : "off"}`,
    `Paused: ${paused ? "yes" : "no"}`,
    q.state === "running"
      ? `Jobs: running (${q.ready} ready, ${q.active} active, ${q.deferred} waiting, ${q.failed} failed)`
      : q.state === "off"
        ? "Jobs: off"
        : `Jobs: error (${truncate(q.detail, 100)})`,
    `Last ingest: ${last ? formatLocal(last) : "never"}`,
  ];
  if (broken.length) lines.push(`Sources with errors: ${broken.map((s) => s.name).join(", ")}`);
  return lines.join("\n");
}

export async function budgetText(): Promise<string> {
  const s = await spendSummary();
  const usd = (n: number) => `$${n.toFixed(2)}`;
  return [`AI spend today: ${usd(s.day)} of ${usd(s.dailyBudget)}`, `This month: ${usd(s.month)} of ${usd(s.monthlyBudget)}`].join("\n");
}

// --- buttons ----------------------------------------------------------------------------------

type Toast = { text?: string; alert?: boolean };

async function handleCallback(t: Conn, q: NonNullable<Incoming["callback"]>): Promise<void> {
  const c = parseCallback(q.data);
  let toast: Toast;
  if (!c) {
    toast = { text: "That button no longer works." };
  } else {
    try {
      toast = await dispatch(t, c, q.messageId);
    } catch (err) {
      logger.error({ err, op: c.op }, "telegram button failed");
      await recordEvent({ actor: "telegram", type: "telegram.button_failed", level: "error", data: { op: c.op, error: errorText(err) } });
      toast = { text: "Something went wrong. It's in the activity log.", alert: true };
    }
  }
  await t.api.answerCallback(q.id, toast.text, toast.alert).catch(() => undefined);
}

function statusBlock(status: string): string | null {
  switch (status) {
    case "published":
      return "Already published.";
    case "partially_published":
      return "Already published on some platforms. See /queue.";
    case "publishing":
      return "Publishing right now.";
    case "skipped":
      return "This post was skipped.";
    case "drafting":
      return "Still being written. A new card will follow.";
    default:
      return null;
  }
}

/** Loads the post behind a review-card button and refuses stale or finished cards. */
async function cardPost(postId: number, messageId: number | undefined) {
  const post = await getPost(postId);
  if (!post) return { stop: "That post is gone." } as const;
  const blocked = statusBlock(post.status);
  if (blocked) return { stop: blocked } as const;
  if (messageId === undefined || !post.reviewMessageIds.includes(messageId)) {
    return { stop: "This card is out of date. Use the latest one." } as const;
  }
  return { post } as const;
}

async function enabledPlatforms(postId: number): Promise<Platform[]> {
  const rows = await getDb()
    .select({ platform: schema.variants.platform })
    .from(schema.variants)
    .where(and(eq(schema.variants.postId, postId), eq(schema.variants.enabled, true)));
  return rows.map((r) => r.platform).sort((a, b) => PLATFORM_ORDER.indexOf(a) - PLATFORM_ORDER.indexOf(b));
}

async function approveAt(t: Conn, postId: number, at: Date | undefined, status: string): Promise<Toast> {
  if (status === "approved" || status === "scheduled") {
    if (!at) return { text: "Already approved and scheduled." };
    const pending = await getDb()
      .select()
      .from(schema.publications)
      .where(and(eq(schema.publications.postId, postId), eq(schema.publications.status, "pending")));
    for (const p of pending) await setSchedule(postId, p.platform, at);
    await t.api.sendMessage(t.chatId, scheduledText(pending.map((p) => ({ platform: p.platform, runAt: at }))).replace("Approved.", "Moved."));
    return { text: "Moved." };
  }
  if (status !== "in_review") return { text: "This post isn't ready to approve. Check it in the web app." };
  if ((await enabledPlatforms(postId)).length === 0) return { text: "No platforms are on. Turn one on under Platforms.", alert: true };
  let res: Awaited<ReturnType<typeof approveWithArt>>;
  try {
    res = await approveWithArt(postId, { via: "telegram", ...(at ? { at } : {}) });
  } catch (err) {
    // Images still being made, or the post changed while approving: say so plainly.
    if (err instanceof ApprovalBlockedError) return { text: err.message, alert: true };
    throw err;
  }
  if (res.artFirst) {
    await t.api.sendMessage(t.chatId, "Making the art first. The post is approved as soon as it's in, usually within two minutes.");
    return { text: "Making the art, then approving." };
  }
  await t.api.sendMessage(t.chatId, scheduledText(res.scheduled));
  return { text: "Approved." };
}

async function restoreReportButtons(t: Conn, publicationId: number, messageId: number | undefined): Promise<void> {
  if (messageId === undefined) return;
  const [pub] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub) return;
  const all = await getDb().select().from(schema.publications).where(eq(schema.publications.postId, pub.postId));
  const buttons = reportButtons(all);
  await t.api.editButtons(t.chatId, messageId, buttons.length ? buttons : undefined).catch(() => undefined);
}

async function publicationLabel(id: number): Promise<string> {
  const [pub] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, id));
  return pub ? label(pub.platform) : "it";
}

export async function dispatch(t: Conn, c: Callback, messageId: number | undefined): Promise<Toast> {
  switch (c.op) {
    // Shortlist ------------------------------------------------------------------------------
    case "pk": {
      const [story] = await getDb().select().from(schema.stories).where(eq(schema.stories.id, c.id));
      if (!story) return { text: "That story is gone." };
      if (["picked", "drafted", "published"].includes(story.status)) return { text: "Already picked. The draft is on its way." };
      if (story.status === "skipped" || story.status === "archived") return { text: "That one was skipped." };
      const postId = await pickStory(c.id, "telegram");
      if (messageId !== undefined) await t.api.editButtons(t.chatId, messageId, undefined).catch(() => undefined);
      await t.api.sendMessage(t.chatId, `Picked: ${truncate(story.title, 100)}. Post #${postId} is being written.`);
      return { text: "Picked." };
    }
    case "nt": {
      const waiting = await shortlistedStories();
      for (const s of waiting) await skipStory(s.id, "telegram");
      if (messageId !== undefined) await t.api.editButtons(t.chatId, messageId, undefined).catch(() => undefined);
      return { text: waiting.length ? "OK, nothing today." : "Nothing left to skip." };
    }
    case "wa":
      await t.api.sendMessage(t.chatId, WRITE_PROMPT, { forceReply: { placeholder: "Link or idea" } });
      return {};

    // Review card ----------------------------------------------------------------------------
    case "ap":
    case "sn":
    case "ss":
    case "st": {
      const r = await cardPost(c.id, messageId);
      if ("stop" in r) return { text: r.stop };
      const at = c.op === "sn" ? new Date() : c.op === "st" ? atLocalTime(9, 0, 1) : undefined;
      if (c.op !== "ap" && messageId !== undefined) await t.api.editButtons(t.chatId, messageId, cardButtons(c.id)).catch(() => undefined);
      return approveAt(t, c.id, at, r.post.status);
    }
    case "sc":
    case "pl":
    case "bk": {
      const r = await cardPost(c.id, messageId);
      if ("stop" in r) return { text: r.stop };
      let buttons: Keyboard;
      if (c.op === "sc") buttons = scheduleButtons(c.id);
      else if (c.op === "bk") buttons = cardButtons(c.id);
      else {
        const variants = await getDb().select().from(schema.variants).where(eq(schema.variants.postId, c.id));
        if (variants.length === 0) return { text: "No platform drafts yet." };
        buttons = platformButtons(c.id, variants);
      }
      await t.api.editButtons(t.chatId, messageId!, buttons);
      return {};
    }
    case "tg": {
      const r = await cardPost(c.id, messageId);
      if ("stop" in r) return { text: r.stop };
      const platform = TARGET_CODES[c.p] as Platform;
      const { result, enabled } = await setPlatformEnabled(c.id, platform, "toggle", "telegram");
      if (!result.ok) return { text: result.message };
      const variants = await getDb().select().from(schema.variants).where(eq(schema.variants.postId, c.id));
      await t.api.editButtons(t.chatId, messageId!, platformButtons(c.id, variants));
      const wasApproved = r.post.status === "approved" || r.post.status === "scheduled";
      return { text: `${label(platform)} ${enabled ? "on" : "off"}.${wasApproved ? " Approve again when ready." : ""}` };
    }
    case "ed": {
      const r = await cardPost(c.id, messageId);
      if ("stop" in r) return { text: r.stop };
      const platforms = await enabledPlatforms(c.id);
      const promptId = await t.api.sendMessage(t.chatId, editPromptText(c.id, r.post.title, "all"), {
        buttons: editTargetButtons(c.id, platforms),
        forceReply: { placeholder: "What should change?" },
      });
      await getDb()
        .update(schema.posts)
        .set({ reviewMessageIds: [...r.post.reviewMessageIds, promptId] })
        .where(eq(schema.posts.id, c.id));
      return {};
    }
    case "et": {
      const post = await getPost(c.id);
      if (!post) return { text: "That post is gone." };
      const blocked = statusBlock(post.status);
      if (blocked) return { text: blocked };
      if (messageId === undefined) return {};
      const target = TARGET_CODES[c.p];
      const platforms = await enabledPlatforms(c.id);
      await t.api.editText(t.chatId, messageId, editPromptText(c.id, post.title, target), editTargetButtons(c.id, platforms));
      return { text: `Target: ${target === "all" ? "All" : target === "article" ? "Article" : label(target)}. Now reply with the change.` };
    }
    case "ni": {
      const r = await cardPost(c.id, messageId);
      if ("stop" in r) return { text: r.stop };
      runInBackground(
        `new image ${c.id}`,
        async () => {
          // regenerateImages queues review.send, which replaces the card.
          await regenerateImages(c.id);
        },
        async (err) => notify(`New image for post #${c.id} failed: ${truncate(errorText(err), 300)}`),
      );
      return { text: "Making a new image. A fresh card follows." };
    }
    case "sk": {
      const r = await cardPost(c.id, messageId);
      if ("stop" in r) return { text: r.stop };
      const res = await skipPost(c.id, "telegram");
      if (res.ok && messageId !== undefined) await t.api.editText(t.chatId, messageId, `Post #${c.id} skipped.`).catch(() => undefined);
      return { text: res.message };
    }

    // Publishing report ----------------------------------------------------------------------
    case "rt": {
      const res = await retryPublication(c.id, { via: "telegram" });
      if (!res.ok && res.code === "needs_confirm") return { text: res.message, alert: true };
      await restoreReportButtons(t, c.id, messageId);
      return { text: res.message };
    }
    case "ra":
    case "mp": {
      const [pub] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, c.id));
      if (!pub) return { text: "Publication not found." };
      if (pub.status !== "unknown") {
        await restoreReportButtons(t, c.id, messageId);
        return { text: pub.status === "published" ? "Already published." : `It is ${pub.status} now.` };
      }
      const name = label(pub.platform);
      const confirm: Keyboard =
        c.op === "ra"
          ? [[{ text: `Yes, post to ${name} again`, data: `rc:${c.id}` }], [{ text: "Cancel", data: `cx:${c.id}` }]]
          : [[{ text: `Yes, it is live on ${name}`, data: `mc:${c.id}` }], [{ text: "Cancel", data: `cx:${c.id}` }]];
      if (messageId !== undefined) await t.api.editButtons(t.chatId, messageId, confirm);
      return {
        text:
          c.op === "ra"
            ? `Check ${name} first. If it is already there, this posts it twice.`
            : `Only confirm if you can see the post on ${name}.`,
        alert: true,
      };
    }
    case "rc": {
      const res = await retryPublication(c.id, { via: "telegram", confirm: true });
      await restoreReportButtons(t, c.id, messageId);
      return { text: res.message };
    }
    case "mc": {
      const res = await markPublished(c.id, "telegram");
      await restoreReportButtons(t, c.id, messageId);
      return { text: res.message };
    }
    case "cx":
      await restoreReportButtons(t, c.id, messageId);
      return { text: `OK, left ${await publicationLabel(c.id)} as it is.` };

    // Newsletter -----------------------------------------------------------------------------
    case "na": {
      const res = await approveNewsletter(c.id, "telegram");
      if (res.ok && messageId !== undefined) await t.api.editButtons(t.chatId, messageId, undefined).catch(() => undefined);
      return { text: res.message };
    }
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
