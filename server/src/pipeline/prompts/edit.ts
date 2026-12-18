import { DATA_NOTICE, factsBlock, hardRules, jsonOnly, profileBlock, system, voiceBlock, wrap, type Profile } from "./common.js";
import { ARTICLE_FORMAT, ARTICLE_SHAPE } from "./draft.js";
import type { ResearchFact } from "../../db/schema.js";

export function editArticleSystem(p: Profile, examples: string[]): string {
  return system([
    "Task: edit article. Apply the author's edit instruction to the article. Change only what the instruction asks for, plus anything needed to keep the article consistent. Keep all other wording.",
    profileBlock(p),
    voiceBlock(p, examples),
    hardRules(p),
    DATA_NOTICE,
    "If the instruction asks for a fact that is not in the research facts, do not invent it: keep the text general instead.",
    ARTICLE_FORMAT,
    jsonOnly(ARTICLE_SHAPE),
  ]);
}

export function editArticleUser(input: {
  instruction: string;
  article: { title: string; bodyMd: string; seoDescription: string; tags: string[] };
  facts: ResearchFact[];
}): string {
  return [
    `The author's instruction (from them, follow it): ${input.instruction}`,
    wrap("article", JSON.stringify(input.article, null, 2)),
    factsBlock(input.facts),
  ].join("\n\n");
}
