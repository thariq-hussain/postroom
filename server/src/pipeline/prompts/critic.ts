import { DATA_NOTICE, factsBlock, jsonOnly, profileBlock, system, voiceBlock, wrap, type Profile } from "./common.js";
import type { ResearchFact } from "../../db/schema.js";

export const CRITIC_CHECKS = ["unsupported_claims", "voice", "hook", "structure", "rules"] as const;

export function criticSystem(p: Profile): string {
  return system([
    "Task: critic. You are a strict editor. Review the article against the research facts and the author's voice. Do not rewrite it.",
    profileBlock(p),
    voiceBlock(p),
    DATA_NOTICE,
    [
      "Score each check from 0 to 100 and give short, concrete notes (quote the offending sentence when you can):",
      "- unsupported_claims: any number, date, name, quote or claim not backed by a listed fact, and any link to a URL not in the facts.",
      "- voice: first person builder voice, plain and specific, no hype, short paragraphs.",
      "- hook: do the first two sentences state the news or problem concretely?",
      "- structure: clear sections, logical flow, ends with one practical takeaway, sensible length.",
      `- rules: em dashes, banned phrases (${p.bannedPhrases.join(", ")}), mentions of the author's employer or client work, hashtags or emojis in the article.`,
      "hardFailures lists only problems that must be fixed before publishing (invented facts, wrong numbers, employer mentions, links to unlisted URLs). Empty list when there are none.",
    ].join("\n"),
    jsonOnly(
      '{"checks": {"unsupported_claims": {"score": number, "notes": string[]}, "voice": {"score": number, "notes": string[]}, "hook": {"score": number, "notes": string[]}, "structure": {"score": number, "notes": string[]}, "rules": {"score": number, "notes": string[]}}, "hardFailures": string[]}',
    ),
  ]);
}

export function criticUser(input: { title: string; bodyMd: string; facts: ResearchFact[] }): string {
  return [wrap("article", `# ${input.title}\n\n${input.bodyMd}`), factsBlock(input.facts)].join("\n\n");
}
