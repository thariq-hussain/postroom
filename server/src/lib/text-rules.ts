import type { Platform } from "../db/schema.js";

export const PLATFORM_LIMITS: Record<Platform, { maxChars: number; note: string }> = {
  blog: { maxChars: 40000, note: "Markdown article" },
  linkedin: { maxChars: 3000, note: "Hook in first 2 lines; link goes in first comment" },
  x: { maxChars: 280, note: "Per post; threads allowed" },
  threads: { maxChars: 500, note: "Per post" },
  instagram: { maxChars: 2200, note: "Caption; hashtags at the end (max 30)" },
};

export type RuleViolation = { rule: string; detail: string };

const EM_DASH = /—/g;
const EN_DASH_AS_PUNCT = /\s–\s/g;

/** Hard checks run by code on every generated text. */
export function checkText(text: string, opts: { bannedPhrases: string[]; maxChars?: number }): RuleViolation[] {
  const out: RuleViolation[] = [];
  if (EM_DASH.test(text)) out.push({ rule: "no_em_dash", detail: "Contains an em dash" });
  if (EN_DASH_AS_PUNCT.test(text)) out.push({ rule: "no_em_dash", detail: "Contains a spaced en dash used as punctuation" });
  const lower = text.toLowerCase();
  for (const p of opts.bannedPhrases) {
    if (p && lower.includes(p.toLowerCase())) out.push({ rule: "banned_phrase", detail: p });
  }
  if (opts.maxChars !== undefined && countChars(text) > opts.maxChars) {
    out.push({ rule: "too_long", detail: `${countChars(text)} > ${opts.maxChars}` });
  }
  return out;
}

/** Deterministic fixes that never change meaning. */
export function autoFixText(text: string): string {
  return text
    .replace(/\s*—\s*/g, ", ")
    .replace(/\s–\s/g, ", ")
    .replace(/,\s*,/g, ",")
    .replace(/ {2,}/g, " ");
}

/** Characters as platforms count them (code points). X counts URLs as 23; handled in the X adapter. */
export function countChars(text: string): number {
  return [...text].length;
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
