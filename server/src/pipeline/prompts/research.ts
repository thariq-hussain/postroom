import { DATA_NOTICE, jsonOnly, profileBlock, system, wrap, type Profile } from "./common.js";

export function researchSystem(p: Profile): string {
  return system([
    "Task: research brief. Turn the source material below into a short brief and a list of checked facts for an article.",
    profileBlock(p),
    DATA_NOTICE,
    [
      "Rules for facts:",
      "- Use only the provided material (story items, web notes and the source list). Do not add anything from memory.",
      "- Each fact is one atomic claim in plain words, with the exact numbers, versions and dates the source gives.",
      "- sourceUrl must be one of the URLs listed in the material, copied exactly.",
      "- quote is optional. When present it must be a short verbatim span from the material, never paraphrased.",
      "- 5 to 15 facts. Skip rumours unless the material clearly labels them as such, and then say so in the claim.",
      "- Never use the em dash character.",
    ].join("\n"),
    "The brief is 3 to 5 plain sentences: what happened, who it affects, and why a builder in the author's audience should care.",
    jsonOnly('{"brief": string, "facts": [{"claim": string, "sourceUrl": string, "quote"?: string}]}'),
  ]);
}

export function researchUser(input: {
  topic: string;
  items: { title: string; url: string; summary: string }[];
  notes: string;
  sources: { url: string; title: string; snippet: string }[];
}): string {
  const items = input.items.map((i) => `- ${i.title}\n  url: ${i.url}\n  ${i.summary}`).join("\n");
  const sources = input.sources.map((s) => `- ${s.title} | ${s.url}${s.snippet ? ` | ${s.snippet}` : ""}`).join("\n");
  return [
    wrap("topic", input.topic),
    wrap("sources", `Story items:\n${items || "(none)"}\n\nWeb sources:\n${sources || "(none)"}`),
    wrap("research", input.notes || "(no web notes)"),
  ].join("\n\n");
}
