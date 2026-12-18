import type { Platform, ResearchFact } from "../../db/schema.js";
import { DATA_NOTICE, factsBlock, hardRules, jsonOnly, profileBlock, system, voiceBlock, wrap, type Profile } from "./common.js";

export type SocialPlatform = Exclude<Platform, "blog">;

export const PLATFORM_RULES: Record<SocialPlatform, string> = {
  linkedin: [
    "Platform: LinkedIn.",
    "- body: hook in the first 2 lines (they show before 'see more'). Short paragraphs, 1 to 2 sentences each, blank line between them. 600 to 1300 characters, never over 3000.",
    "- No link anywhere in body. The link goes in firstComment.",
    "- firstComment: one short line plus the article link, e.g. 'Full write-up with sources: <link>'.",
    "- hashtags: at most 3, relevant, without spaces; they are added at the end of the body by code, so do not put hashtags in body.",
  ].join("\n"),
  x: [
    "Platform: X.",
    "- posts: either one post (single) or a thread of 2 to 6 posts when the story needs it.",
    "- Each post at most 280 characters (a link counts as 23). Aim for 240 to leave room.",
    "- The article link goes in the last post only. Put it at the end of that post.",
    "- First post must stand alone: the news plus why it matters. No hashtags unless one is essential. No '1/' numbering.",
  ].join("\n"),
  threads: [
    "Platform: Threads.",
    "- body: conversational, at most 500 characters including the link. Two or three short paragraphs.",
    "- End with the article link on its own line.",
  ].join("\n"),
  instagram: [
    "Platform: Instagram.",
    "- caption: at most 2000 characters before hashtags. Hook in the first line. No links (they are not clickable): say 'Full article, link in bio.' near the end.",
    "- hashtags: 5 to 15 relevant hashtags without the # sign; code appends them at the end of the caption.",
    "- carousel: 5 to 7 slides. Slide 1 is the title, middle slides are the key points (one per slide), the second to last is the takeaway, and the last says 'Full article, link in bio'.",
    "- Each slide heading at most 60 characters, body at most 220 characters.",
  ].join("\n"),
};

export const PLATFORM_SHAPES: Record<SocialPlatform, string> = {
  linkedin: '{"body": string, "firstComment": string, "hashtags": string[]}',
  x: '{"posts": string[]}',
  threads: '{"body": string}',
  instagram: '{"caption": string, "hashtags": string[], "carousel": [{"heading": string, "body": string}]}',
};

export function variantSystem(platform: SocialPlatform, p: Profile, examples: string[]): string {
  return system([
    `Task: ${platform} post. Write the ${platform} version of the author's article. It must read as written for this platform, not as a summary of the article.`,
    profileBlock(p),
    voiceBlock(p, examples),
    hardRules(p),
    DATA_NOTICE,
    PLATFORM_RULES[platform],
    jsonOnly(PLATFORM_SHAPES[platform]),
  ]);
}

export function variantUser(input: {
  title: string;
  angle: string;
  bodyMd: string;
  facts: ResearchFact[];
  link: string;
  instruction?: string;
  current?: string;
  problem?: string;
}): string {
  return [
    `Article link: ${input.link}`,
    `Angle: ${input.angle}`,
    input.instruction ? `The author's instruction for this version (from them, follow it): ${input.instruction}` : "",
    input.current ? wrap("current", input.current) : "",
    wrap("article", `# ${input.title}\n\n${input.bodyMd}`),
    factsBlock(input.facts),
    input.problem ? `Your previous answer broke a rule: ${input.problem}. Fix it and reply again.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
