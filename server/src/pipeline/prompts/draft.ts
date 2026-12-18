import { DATA_NOTICE, factsBlock, hardRules, jsonOnly, profileBlock, system, voiceBlock, wrap, type Profile } from "./common.js";
import type { ResearchFact } from "../../db/schema.js";

export const ARTICLE_SHAPE =
  '{"title": string, "bodyMd": string, "seoDescription": string, "tags": string[]}';

export const ARTICLE_FORMAT = [
  "Article format:",
  "- title: plain and specific, under 70 characters, no clickbait.",
  "- bodyMd: Markdown body without the title (no H1). Use ## headings for sections, short paragraphs (1 to 3 sentences), lists where they help. No Markdown tables or raw HTML: the site does not render them, so use a list instead. 600 to 1100 words.",
  "- Open with the news or the problem in the first two sentences. End with one practical takeaway.",
  "- Link sources inline as normal Markdown links using the facts' sourceUrl values. At least one link per section that states facts.",
  "- seoDescription: one sentence, at most 155 characters.",
  "- tags: 3 to 6 short lowercase tags.",
].join("\n");

export function draftSystem(p: Profile, examples: string[]): string {
  return system([
    "Task: article draft. Write the full blog article from the outline and research facts.",
    profileBlock(p),
    voiceBlock(p, examples),
    hardRules(p),
    DATA_NOTICE,
    ARTICLE_FORMAT,
    jsonOnly(ARTICLE_SHAPE),
  ]);
}

export function draftUser(input: { angle: string; outline: unknown; brief: string; facts: ResearchFact[] }): string {
  return [
    `Angle: ${input.angle}`,
    wrap("outline", JSON.stringify(input.outline, null, 2)),
    wrap("sources", input.brief),
    factsBlock(input.facts),
  ].join("\n\n");
}
