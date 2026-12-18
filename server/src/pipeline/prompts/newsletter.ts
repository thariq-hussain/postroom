import { DATA_NOTICE, hardRules, jsonOnly, profileBlock, system, voiceBlock, wrap, type Profile } from "./common.js";

export function newsletterSystem(p: Profile, name: string, examples: string[]): string {
  return system([
    `Task: newsletter. Write this week's issue of "${name}", the author's weekly email.`,
    profileBlock(p),
    voiceBlock(p, examples),
    hardRules(p),
    DATA_NOTICE,
    [
      "Format:",
      "- subject: under 60 characters, specific to this week, no clickbait.",
      "- preheader: one line under 100 characters that adds to the subject.",
      "- intro: 2 to 4 short sentences in the author's voice about the week.",
      "- sections: one per published post, in the given order, each a 2 to 3 line blurb that says what the post covers and why it is worth reading. Do not add links; code adds them.",
      "- buildNote: one or two sentences about something the author built or tried this week, only if the material below mentions it. Otherwise null.",
      "Use only what the material says. No new facts.",
    ].join("\n"),
    jsonOnly('{"subject": string, "preheader": string, "intro": string, "sections": [{"postId": number, "blurb": string}], "buildNote": string | null}'),
  ]);
}

export function newsletterUser(input: {
  weekStart: string;
  posts: { postId: number; title: string; seoDescription: string; excerpt: string }[];
  alsoWorthReading: { title: string; summary: string }[];
  buildMaterial: string;
}): string {
  const posts = input.posts.map((p) => `postId ${p.postId}: ${p.title}\n${p.seoDescription}\n${p.excerpt}`).join("\n\n");
  const also = input.alsoWorthReading.map((s) => `- ${s.title}: ${s.summary}`).join("\n");
  return [
    `Week starting ${input.weekStart}.`,
    wrap("article", posts),
    wrap("sources", `Also worth reading (listed by code as quick links):\n${also || "(none)"}`),
    input.buildMaterial ? wrap("research", `Things the author built or tried this week:\n${input.buildMaterial}`) : "Nothing built or tried this week: buildNote must be null.",
  ].join("\n\n");
}
