import { DATA_NOTICE, factsBlock, hardRules, jsonOnly, profileBlock, system, voiceBlock, wrap, type Profile } from "./common.js";
import { ARTICLE_FORMAT, ARTICLE_SHAPE } from "./draft.js";
import type { ResearchFact } from "../../db/schema.js";

export function reviseSystem(p: Profile, examples: string[]): string {
  return system([
    "Task: revise. Rewrite the article once, fixing every problem in the editor notes. Remove any claim the facts do not support rather than softening it. Keep what already works.",
    profileBlock(p),
    voiceBlock(p, examples),
    hardRules(p),
    DATA_NOTICE,
    ARTICLE_FORMAT,
    jsonOnly(ARTICLE_SHAPE),
  ]);
}

export function reviseUser(input: {
  article: { title: string; bodyMd: string; seoDescription: string; tags: string[] };
  notes: string[];
  facts: ResearchFact[];
}): string {
  return [
    wrap("article", JSON.stringify(input.article, null, 2)),
    `Editor notes:\n${input.notes.map((n) => `- ${n}`).join("\n") || "- (none: tighten wording only)"}`,
    factsBlock(input.facts),
  ].join("\n\n");
}
