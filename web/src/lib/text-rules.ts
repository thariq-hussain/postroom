/**
 * Client mirror of server/src/lib/text-rules.ts so the editor can warn while typing.
 * Keep in step with the server: the server check is the one that counts.
 */
import type { Platform } from "../api/types";

export const PLATFORM_LIMITS: Record<Platform, { maxChars: number; note: string }> = {
  blog: { maxChars: 40000, note: "Markdown article" },
  linkedin: { maxChars: 3000, note: "Hook in first 2 lines; link goes in first comment" },
  x: { maxChars: 280, note: "Per post; threads allowed" },
  threads: { maxChars: 500, note: "Per post" },
  instagram: { maxChars: 2200, note: "Caption; hashtags at the end (max 30)" },
};

export type RuleViolation = { rule: "no_em_dash" | "banned_phrase" | "too_long"; detail: string };

/** Characters as platforms count them (code points). */
export function countChars(text: string): number {
  return [...text].length;
}

const URL_RE = /https?:\/\/[^\s]+/g;
/** X counts every link as 23 characters, whatever its real length. */
export const X_URL_LENGTH = 23;

/** Character count the way a given platform counts it. */
export function platformCount(platform: Platform, text: string): number {
  if (platform === "x") {
    const withoutUrls = text.replace(URL_RE, "");
    const urls = text.match(URL_RE)?.length ?? 0;
    return countChars(withoutUrls) + urls * X_URL_LENGTH;
  }
  return countChars(text);
}

export function checkText(text: string, opts: { bannedPhrases: string[]; maxChars?: number; count?: (t: string) => number }): RuleViolation[] {
  const out: RuleViolation[] = [];
  if (/\u2014/.test(text)) out.push({ rule: "no_em_dash", detail: "Contains an em dash" });
  if (/\s\u2013\s/.test(text)) out.push({ rule: "no_em_dash", detail: "Contains a spaced en dash used as punctuation" });
  const lower = text.toLowerCase();
  for (const p of opts.bannedPhrases) {
    if (p && lower.includes(p.toLowerCase())) out.push({ rule: "banned_phrase", detail: p });
  }
  const n = (opts.count ?? countChars)(text);
  if (opts.maxChars !== undefined && n > opts.maxChars) {
    out.push({ rule: "too_long", detail: `${n} > ${opts.maxChars}` });
  }
  return out;
}

/** Same deterministic fix the server applies: em dash to comma. */
export function autoFixText(text: string): string {
  return text
    .replace(/\s*\u2014\s*/g, ", ")
    .replace(/\s\u2013\s/g, ", ")
    .replace(/,\s*,/g, ",")
    .replace(/ {2,}/g, " ");
}

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

export type CounterState = { count: number; max: number; remaining: number; level: "ok" | "near" | "over" };

/** Live character counter state for one text box. "near" from 90% of the limit. */
export function counterState(platform: Platform, text: string, max = PLATFORM_LIMITS[platform].maxChars): CounterState {
  const count = platformCount(platform, text);
  const remaining = max - count;
  const level = count > max ? "over" : count >= Math.floor(max * 0.9) ? "near" : "ok";
  return { count, max, remaining, level };
}

/** Human line for one violation. */
export function describeViolation(v: RuleViolation): string {
  if (v.rule === "no_em_dash") return v.detail.includes("en dash") ? "Spaced en dash used as a dash" : "Em dash found";
  if (v.rule === "banned_phrase") return `Banned phrase: "${v.detail}"`;
  return `Too long (${v.detail})`;
}
