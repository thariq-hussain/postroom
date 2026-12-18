import { DATA_NOTICE, factsBlock, hardRules, jsonOnly, profileBlock, system, wrap, type Profile } from "./common.js";
import type { ResearchFact } from "../../db/schema.js";

export function angleSystem(p: Profile): string {
  return system([
    "Task: angle. Write one sentence on what the author adds to this story that the source articles do not: their hands-on view from their own projects and experience, or a practical takeaway for the reader.",
    profileBlock(p),
    hardRules(p),
    DATA_NOTICE,
    "Do not claim the author has tested something unless their own builds listed above make that plausible; prefer 'how I would use this' framing over invented experience.",
    jsonOnly('{"angle": string}'),
  ]);
}

export function angleUser(input: { title: string; brief: string; facts: ResearchFact[] }): string {
  return [wrap("topic", input.title), wrap("sources", input.brief), factsBlock(input.facts)].join("\n\n");
}
