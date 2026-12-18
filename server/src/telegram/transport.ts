import { logger } from "../lib/logger.js";

/**
 * The small slice of the Telegram Bot API the bot uses. The real one wraps grammY (bot.ts);
 * tests plug in a fake with setTelegramApi() so nothing touches the network.
 */
export type Button = { text: string; data: string } | { text: string; url: string };
export type Keyboard = Button[][];

export type SendOptions = {
  buttons?: Keyboard;
  /** Ask Telegram to open a reply box on this message (used for "reply to this message" prompts). */
  forceReply?: { placeholder?: string };
};

export type Photo = { path: string } | { buffer: Buffer; filename?: string };

export interface TgApi {
  sendMessage(chatId: string, text: string, opts?: SendOptions): Promise<number>;
  sendPhoto(chatId: string, photo: Photo, caption: string, opts?: SendOptions): Promise<number>;
  deleteMessage(chatId: string, messageId: number): Promise<void>;
  editText(chatId: string, messageId: number, text: string, buttons?: Keyboard): Promise<void>;
  editButtons(chatId: string, messageId: number, buttons?: Keyboard): Promise<void>;
  answerCallback(callbackId: string, text?: string, alert?: boolean): Promise<void>;
}

export type BotState = "off" | "starting" | "running" | "error";

let api: TgApi | undefined;
let chatId = "";
let state: BotState = "off";

export function setTelegramApi(next: TgApi | undefined, allowedChatId: string): void {
  api = next;
  chatId = allowedChatId;
}

export function getTelegramApi(): { api: TgApi; chatId: string } | undefined {
  if (!api || !chatId) return undefined;
  return { api, chatId };
}

export function allowedChatId(): string {
  return chatId;
}

export function setBotState(next: BotState): void {
  state = next;
}

export function botStatus(): BotState {
  return state;
}

/** Long work started from a button (AI edits, new images). Tests await settleBackground(). */
const background = new Set<Promise<void>>();

export function runInBackground(label: string, work: () => Promise<void>, onError?: (err: unknown) => Promise<void>): void {
  const p = (async () => {
    try {
      await work();
    } catch (err) {
      logger.error({ err, task: label }, "telegram background task failed");
      if (onError) await onError(err).catch(() => undefined);
    }
  })();
  background.add(p);
  void p.finally(() => background.delete(p));
}

export async function settleBackground(): Promise<void> {
  while (background.size > 0) await Promise.all([...background]);
}
