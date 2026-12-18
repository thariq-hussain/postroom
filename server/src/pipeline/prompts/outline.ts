import { DATA_NOTICE, factsBlock, hardRules, jsonOnly, profileBlock, system, voiceBlock, wrap, type Profile } from "./common.js";
import type { ResearchFact } from "../../db/schema.js";

export function outlineSystem(p: Profile, examples: string[]): string {
  return system([
    "Task: outline. Plan a blog article: a working title and 4 to 6 sections, each with a heading and the one point it makes.",
    profileBlock(p),
    voiceBlock(p, examples),
    hardRules(p),
    DATA_NOTICE,
    "The first section is the hook: lead with the concrete news or the problem, not background. The last section gives the reader one thing to do today. Every point must be supportable from the facts.",
    jsonOnly('{"title": string, "sections": [{"heading": string, "point": string}]}'),
  ]);
}

export function outlineUser(input: { title: string; angle: string; brief: string; facts: ResearchFact[] }): string {
  return [wrap("topic", input.title), `Angle: ${input.angle}`, wrap("sources", input.brief), factsBlock(input.facts)].join("\n\n");
}
