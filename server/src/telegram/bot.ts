import { Bot, GrammyError, InputFile } from "grammy";
import type { InlineKeyboardMarkup, ForceReply } from "grammy/types";
import { loadConfig } from "../config.js";
import { logger } from "../lib/logger.js";
import { handleUpdate } from "./handlers.js";
import { setBotState, setTelegramApi, type Keyboard, type SendOptions, type TgApi } from "./transport.js";

let bot: Bot | undefined;

function inlineKeyboard(rows: Keyboard): InlineKeyboardMarkup {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((b) => ("url" in b ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.data })),
    ),
  };
}

function markup(opts: SendOptions | undefined): InlineKeyboardMarkup | ForceReply | undefined {
  // Telegram takes one reply_markup: inline buttons win over a forced reply box.
  if (opts?.buttons?.length) return inlineKeyboard(opts.buttons);
  if (opts?.forceReply) {
    return { force_reply: true, ...(opts.forceReply.placeholder ? { input_field_placeholder: opts.forceReply.placeholder } : {}) };
  }
  return undefined;
}

function grammyApi(b: Bot): TgApi {
  return {
    async sendMessage(chatId, text, opts) {
      const reply_markup = markup(opts);
      const m = await b.api.sendMessage(chatId, text, {
        link_preview_options: { is_disabled: true },
        ...(reply_markup ? { reply_markup } : {}),
      });
      return m.message_id;
    },
    async sendPhoto(chatId, photo, caption, opts) {
      const file = "path" in photo ? new InputFile(photo.path) : new InputFile(photo.buffer, photo.filename ?? "image.png");
      const reply_markup = markup(opts);
      const m = await b.api.sendPhoto(chatId, file, { caption, ...(reply_markup ? { reply_markup } : {}) });
      return m.message_id;
    },
    async deleteMessage(chatId, messageId) {
      await b.api.deleteMessage(chatId, messageId);
    },
    async editText(chatId, messageId, text, buttons) {
      try {
        await b.api.editMessageText(chatId, messageId, text, buttons ? { reply_markup: inlineKeyboard(buttons) } : {});
      } catch (err) {
        if (!isNotModified(err)) throw err;
      }
    },
    async editButtons(chatId, messageId, buttons) {
      try {
        await b.api.editMessageReplyMarkup(chatId, messageId, { reply_markup: inlineKeyboard(buttons ?? []) });
      } catch (err) {
        if (!isNotModified(err)) throw err;
      }
    },
    async answerCallback(callbackId, text, alert) {
      await b.api.answerCallbackQuery(callbackId, { ...(text ? { text } : {}), ...(alert ? { show_alert: true } : {}) });
    },
  };
}

function isNotModified(err: unknown): boolean {
  return err instanceof GrammyError && /message is not modified/i.test(err.description);
}

/**
 * Start the bot with long polling. Returns false when no token or chat id is configured.
 * Only TELEGRAM_CHAT_ID is answered; everything else is ignored and logged (handlers.ts).
 */
export async function startBot(): Promise<boolean> {
  const cfg = loadConfig();
  if (!cfg.TELEGRAM_BOT_TOKEN || !cfg.TELEGRAM_CHAT_ID) {
    logger.warn("Telegram bot off: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set");
    setBotState("off");
    return false;
  }
  if (bot) return true;
  const b = new Bot(cfg.TELEGRAM_BOT_TOKEN);
  bot = b;

  b.on("callback_query", async (ctx) => {
    const q = ctx.callbackQuery;
    await handleUpdate({
      chatId: q.message?.chat.id,
      callback: { id: q.id, ...(q.data !== undefined ? { data: q.data } : {}), ...(q.message ? { messageId: q.message.message_id } : {}) },
    });
  });

  b.on("message", async (ctx) => {
    const m = ctx.message;
    const r = m.reply_to_message;
    await handleUpdate({
      chatId: m.chat.id,
      messageId: m.message_id,
      ...(m.text !== undefined ? { text: m.text } : {}),
      ...(r
        ? { replyTo: { messageId: r.message_id, fromBot: r.from?.id === b.botInfo.id, ...(r.text ?? r.caption ? { text: r.text ?? r.caption } : {}) } }
        : {}),
    });
  });

  b.catch((err) => logger.error({ err: err.error }, "telegram update failed"));

  setBotState("starting");
  try {
    await b.init();
  } catch (err) {
    bot = undefined;
    setBotState("error");
    throw err;
  }
  setTelegramApi(grammyApi(b), cfg.TELEGRAM_CHAT_ID);
  await b.api
    .setMyCommands([
      { command: "today", description: "Today's picks, drafts and schedule" },
      { command: "queue", description: "What is scheduled next" },
      { command: "write", description: "Start a post from a link or an idea" },
      { command: "pause", description: "Hold picks and publishing" },
      { command: "resume", description: "Carry on" },
      { command: "status", description: "Health, dry run and kill switch" },
      { command: "budget", description: "AI spend today and this month" },
      { command: "help", description: "What I can do" },
    ])
    .catch((err) => logger.warn({ err }, "setMyCommands failed"));

  void b
    .start({
      allowed_updates: ["message", "callback_query"],
      onStart: (info) => {
        setBotState("running");
        logger.info({ bot: info.username }, "telegram bot polling");
      },
    })
    .catch((err) => {
      setBotState("error");
      logger.error({ err }, "telegram bot stopped with an error");
    });
  return true;
}

export async function stopBot(): Promise<void> {
  const b = bot;
  bot = undefined;
  setTelegramApi(undefined, "");
  setBotState("off");
  if (b?.isRunning()) await b.stop().catch((err) => logger.warn({ err }, "telegram stop failed"));
}
