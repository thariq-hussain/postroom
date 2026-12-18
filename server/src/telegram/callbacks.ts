import { z } from "zod";
import type { Platform } from "../db/schema.js";

/**
 * Callback data is short ("ap:12", "tg:12:l") so it fits Telegram's 64 byte limit.
 * Every button press is parsed with zod and then re-checked against the database.
 */

export type EditTarget = Platform | "article" | "all";

/** One-letter codes for platforms and edit targets. */
export const TARGET_CODES = {
  a: "all",
  r: "article",
  b: "blog",
  l: "linkedin",
  x: "x",
  t: "threads",
  i: "instagram",
} as const satisfies Record<string, EditTarget>;
export type TargetCode = keyof typeof TARGET_CODES;

export function codeFor(target: EditTarget): TargetCode {
  const hit = (Object.entries(TARGET_CODES) as [TargetCode, EditTarget][]).find(([, v]) => v === target);
  if (!hit) throw new Error(`no code for ${target}`);
  return hit[0];
}

const id = z.coerce.number().int().positive().max(2_147_483_647);
const targetCode = z.enum(Object.keys(TARGET_CODES) as [TargetCode, ...TargetCode[]]);
const platformCode = z.enum(["b", "l", "x", "t", "i"]);

export const CallbackSchema = z.discriminatedUnion("op", [
  // Shortlist
  z.object({ op: z.literal("pk"), id }), // pick story
  z.object({ op: z.literal("nt") }), // none today
  z.object({ op: z.literal("wa") }), // write about...
  // Review card
  z.object({ op: z.literal("ap"), id }), // approve all at the next slots
  z.object({ op: z.literal("ed"), id }), // edit: ask what should change
  z.object({ op: z.literal("et"), id, p: targetCode }), // edit target choice
  z.object({ op: z.literal("ni"), id }), // new image
  z.object({ op: z.literal("pl"), id }), // platforms menu
  z.object({ op: z.literal("tg"), id, p: platformCode }), // toggle a platform
  z.object({ op: z.literal("sc"), id }), // schedule menu
  z.object({ op: z.literal("sn"), id }), // approve and post now
  z.object({ op: z.literal("ss"), id }), // approve at the next slots
  z.object({ op: z.literal("st"), id }), // approve for tomorrow 9:00
  z.object({ op: z.literal("bk"), id }), // back to the main card buttons
  z.object({ op: z.literal("sk"), id }), // skip post
  // Publishing report
  z.object({ op: z.literal("rt"), id }), // retry a failed publication
  z.object({ op: z.literal("ra"), id }), // retry anyway (unknown): ask to confirm
  z.object({ op: z.literal("rc"), id }), // retry anyway: confirmed
  z.object({ op: z.literal("mp"), id }), // mark as published (unknown): ask to confirm
  z.object({ op: z.literal("mc"), id }), // mark as published: confirmed
  z.object({ op: z.literal("cx"), id }), // cancel a confirm step (id: publication)
  // Newsletter
  z.object({ op: z.literal("na"), id }), // approve newsletter
]);
export type Callback = z.infer<typeof CallbackSchema>;

export function parseCallback(data: string | undefined): Callback | null {
  if (!data || data.length > 64) return null;
  const [op, a, b, ...rest] = data.split(":");
  if (rest.length > 0) return null;
  const obj: Record<string, unknown> = { op };
  if (a !== undefined) obj.id = a;
  if (b !== undefined) obj.p = b;
  const parsed = CallbackSchema.safeParse(obj);
  if (!parsed.success) return null;
  // Reject extra parts the schema would silently drop (e.g. "nt:5").
  const expectedParts = 1 + ("id" in parsed.data ? 1 : 0) + ("p" in parsed.data ? 1 : 0);
  if (data.split(":").length !== expectedParts) return null;
  return parsed.data;
}

export function cb(op: Callback["op"], idValue?: number, p?: string): string {
  return [op, idValue, p].filter((x) => x !== undefined).join(":");
}
