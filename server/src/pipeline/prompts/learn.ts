import { DATA_NOTICE, jsonOnly, system, wrap, type Profile } from "./common.js";

export function learnSystem(p: Profile): string {
  return system([
    "Task: learn voice rules. Compare the before and after text of the author's edits and find patterns in how they change AI drafts.",
    `Current voice rules:\n${p.voiceRules.map((r) => `- ${r}`).join("\n")}`,
    DATA_NOTICE,
    [
      "Rules:",
      "- Propose at most 3 new rules. Each must be concrete and checkable (e.g. 'Cut the first sentence when it restates the headline'), not vague ('be more engaging').",
      "- Each rule must be supported by 2 or more of the listed edits; list their ids in editIds.",
      "- Do not repeat or rephrase an existing rule.",
      "- Never use the em dash character.",
      "- Return an empty list when there is no clear pattern.",
    ].join("\n"),
    jsonOnly('{"rules": [{"rule": string, "editIds": number[]}]}'),
  ]);
}

export function learnUser(edits: { id: number; target: string; instruction: string | null; before: string; after: string }[]): string {
  return edits
    .map((e) =>
      wrap(
        "edit",
        `id: ${e.id}\ntarget: ${e.target}\ninstruction: ${e.instruction ?? "(manual edit)"}\nBEFORE:\n${e.before.slice(0, 2500)}\nAFTER:\n${e.after.slice(0, 2500)}`,
      ),
    )
    .join("\n\n");
}
