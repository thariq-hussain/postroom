import type { Platform } from "../db/schema.js";
import { PLATFORM_LIMITS, countChars } from "../lib/text-rules.js";
import type { schema } from "../db/client.js";
import { cb, codeFor, TARGET_CODES, type EditTarget } from "./callbacks.js";
import type { Keyboard } from "./transport.js";
import { formatLocal } from "../api/queries.js";
import { currentPublications, failReason, isCancelled, needsReapproval, ranAsDryRun } from "../pipeline/cancelled.js";

/** Pure text and keyboard builders. All bot text is plain (no parse mode), short, and has no em dashes. */

type Story = typeof schema.stories.$inferSelect;
type Post = typeof schema.posts.$inferSelect;
type Variant = typeof schema.variants.$inferSelect;
type Publication = typeof schema.publications.$inferSelect;

export const PLATFORM_ORDER: Platform[] = ["blog", "linkedin", "x", "threads", "instagram"];

export const TARGET_LABEL: Record<EditTarget, string> = {
  all: "All",
  article: "Article",
  blog: "Blog",
  linkedin: "LinkedIn",
  x: "X",
  threads: "Threads",
  instagram: "Instagram",
};

export function label(p: Platform): string {
  return TARGET_LABEL[p];
}

export function truncate(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return chars.slice(0, Math.max(0, max - 1)).join("").trimEnd() + "…";
}

/** Strip frontmatter and markdown noise, keep the first `n` lines with words. */
export function firstLines(md: string, n = 3): string {
  const body = md.replace(/^---\n[\s\S]*?\n---\n?/, "");
  return body
    .split("\n")
    .map((l) =>
      l
        .replace(/^#+\s*/, "")
        .replace(/^[-*>]\s+/, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, n)
    .join("\n");
}

export function shortlistText(stories: Story[]): string {
  if (stories.length === 0) return "No strong stories today. Send /write with a link or an idea to start one yourself.";
  const lines = ["Today's picks:", ""];
  stories.forEach((s, i) => {
    lines.push(`${i + 1}. ${truncate(s.title, 140)}`);
    const sources = s.sourceCount === 1 ? "1 source" : `${s.sourceCount} sources`;
    lines.push(`   Score ${s.score ?? "?"} · ${sources}`);
    if (s.scoreReason) lines.push(`   ${truncate(s.scoreReason, 200)}`);
    lines.push("");
  });
  lines.push("Tap one to write it.");
  return lines.join("\n");
}

export function shortlistButtons(stories: Story[]): Keyboard {
  const picks = stories.map((s, i) => ({ text: `Pick ${i + 1}`, data: cb("pk", s.id) }));
  const rows: Keyboard = [];
  for (let i = 0; i < picks.length; i += 3) rows.push(picks.slice(i, i + 3));
  rows.push([
    { text: "None today", data: cb("nt") },
    { text: "Write about...", data: cb("wa") },
  ]);
  return rows;
}

export const WRITE_PROMPT = "What should I write about? Reply to this message with a link or an idea.";

export function isWritePrompt(text: string | undefined): boolean {
  return Boolean(text?.startsWith(WRITE_PROMPT.slice(0, 30)));
}

export function reviewCaption(post: Post): string {
  const q = post.quality?.overall;
  const head = [`Post #${post.id}: ${post.title || "Untitled"}`, q === undefined ? "Quality: not scored" : `Quality ${q}/100`];
  if (post.quality?.hardFailures?.length) head.push(`Needs a look: ${truncate(post.quality.hardFailures.join("; "), 200)}`);
  const intro = firstLines(post.bodyMd, 3);
  return truncate([...head, "", intro].join("\n").trim(), 1000);
}

function countLine(text: string, max: number): string {
  const n = countChars(text);
  return `${n}/${max} chars${n > max ? " (over the limit)" : ""}`;
}

export function variantPreview(v: Variant): string {
  const max = PLATFORM_LIMITS[v.platform].maxChars;
  const name = label(v.platform);
  if (v.platform === "blog") {
    const words = v.body.trim() ? v.body.trim().split(/\s+/).length : 0;
    return truncate(`${name} · ${words} words\n\n${firstLines(v.body, 6)}`, 1500);
  }
  const thread = v.extras.thread?.filter((t) => t.trim()) ?? [];
  if (v.platform === "x" && thread.length > 1) {
    const parts = thread.map((t, i) => `${i + 1}/${thread.length} (${countLine(t, max)})\n${t}`);
    return truncate(`${name} · thread of ${thread.length}\n\n${parts.join("\n\n")}`, 3900);
  }
  const lines = [`${name} · ${countLine(v.body, max)}`, "", v.body];
  if (v.extras.firstComment) lines.push("", `First comment: ${v.extras.firstComment}`);
  if (v.extras.carousel?.length) lines.push("", `Carousel: ${v.extras.carousel.length} slides`);
  return truncate(lines.join("\n"), 3900);
}

export function controlText(post: Post, enabled: Platform[]): string {
  const on = enabled.length ? enabled.map(label).join(", ") : "none";
  return `Post #${post.id} is ready. Platforms: ${on}.`;
}

export function cardButtons(postId: number): Keyboard {
  return [
    [{ text: "Approve all", data: cb("ap", postId) }],
    [
      { text: "Edit", data: cb("ed", postId) },
      { text: "New image", data: cb("ni", postId) },
    ],
    [
      { text: "Platforms", data: cb("pl", postId) },
      { text: "Schedule", data: cb("sc", postId) },
    ],
    [{ text: "Skip", data: cb("sk", postId) }],
  ];
}

export function scheduleButtons(postId: number): Keyboard {
  return [
    [{ text: "Now", data: cb("sn", postId) }],
    [{ text: "Next slots", data: cb("ss", postId) }],
    [{ text: "Tomorrow 9:00 AM", data: cb("st", postId) }],
    [{ text: "Back", data: cb("bk", postId) }],
  ];
}

export function platformButtons(postId: number, variants: Pick<Variant, "platform" | "enabled">[]): Keyboard {
  const rows: Keyboard = variants
    .slice()
    .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform))
    .map((v) => [{ text: `${v.enabled ? "✅" : "⬜"} ${label(v.platform)}`, data: cb("tg", postId, codeFor(v.platform)) }]);
  rows.push([{ text: "Back", data: cb("bk", postId) }]);
  return rows;
}

export function editPromptText(postId: number, title: string, target: EditTarget): string {
  return `What should change in post #${postId} (${truncate(title || "Untitled", 60)})? Reply to this message.\nTarget: ${TARGET_LABEL[target]}`;
}

/** Recover the post id and target from an edit prompt the bot sent earlier (restart safe). */
export function parseEditPrompt(text: string | undefined): { postId: number; target: EditTarget } | null {
  if (!text?.startsWith("What should change in post #")) return null;
  const m = text.match(/post #(\d+)/);
  const t = text.match(/\nTarget: (\w+)\s*$/);
  if (!m?.[1]) return null;
  const entry = Object.entries(TARGET_LABEL).find(([, v]) => v === t?.[1]);
  return { postId: Number(m[1]), target: (entry?.[0] as EditTarget | undefined) ?? "all" };
}

export function editTargetButtons(postId: number, platforms: Platform[]): Keyboard {
  const targets: EditTarget[] = ["all", "article", ...PLATFORM_ORDER.filter((p) => p !== "blog" && platforms.includes(p))];
  const buttons = targets.map((t) => ({ text: TARGET_LABEL[t], data: cb("et", postId, codeFor(t)) }));
  const rows: Keyboard = [];
  for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
  return rows;
}

export function targetFromCode(code: keyof typeof TARGET_CODES): EditTarget {
  return TARGET_CODES[code];
}

export function scheduledText(scheduled: { platform: Platform; runAt: Date }[]): string {
  if (scheduled.length === 0) return "Approved. Nothing to schedule (no platforms on).";
  const lines = scheduled
    .slice()
    .sort((a, b) => a.runAt.getTime() - b.runAt.getTime())
    .map((s) => `${label(s.platform)}: ${formatLocal(s.runAt)}`);
  return ["Approved. Scheduled:", ...lines].join("\n");
}

export function reportText(post: Pick<Post, "id" | "title">, pubs: Publication[]): string {
  const lines = [`Post #${post.id} report: ${truncate(post.title || "Untitled", 80)}`, ""];
  for (const p of sortPubs(currentPublications(pubs))) {
    const dry = ranAsDryRun(p) ? " (dry run)" : "";
    if (p.status === "published") lines.push(`${label(p.platform)}: published${dry} ${p.url ?? ""}`.trimEnd());
    else if (isCancelled(p)) lines.push(`${label(p.platform)}: cancelled (the approval changed)`);
    else if (needsReapproval(p)) lines.push(`${label(p.platform)}: not sent. The post changed after you approved it, so approve it again in the app.`);
    else if (failReason(p) === "blog_not_out") lines.push(`${label(p.platform)}: not sent. It waits for the blog, which didn't go out. ${truncate(p.error ?? "", 160)}`.trimEnd());
    else if (p.status === "failed") lines.push(`${label(p.platform)}: failed${dry}. ${truncate(p.error ?? "No detail", 200)}`);
    else if (p.status === "unknown")
      lines.push(`${label(p.platform)}: no clear answer from the platform. Check the platform before retrying.`);
    else lines.push(`${label(p.platform)}: ${p.status}`);
  }
  return lines.join("\n");
}

export function reportButtons(pubs: Publication[]): Keyboard {
  const rows: Keyboard = [];
  for (const p of sortPubs(currentPublications(pubs))) {
    // Retrying can't help a post that changed after approval: that needs a fresh approval in the app.
    if (p.status === "failed" && !isCancelled(p) && !needsReapproval(p)) rows.push([{ text: `Retry ${label(p.platform)}`, data: cb("rt", p.id) }]);
    if (p.status === "unknown") {
      rows.push([
        { text: `${label(p.platform)}: Mark as published`, data: cb("mp", p.id) },
        { text: "Retry anyway", data: cb("ra", p.id) },
      ]);
    }
  }
  return rows;
}

function sortPubs(pubs: Publication[]): Publication[] {
  return pubs.slice().sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform));
}

export const HELP_TEXT = [
  "Here is what I can do:",
  "/today: today's picks, drafts and schedule",
  "/queue: what is scheduled next",
  "/write <link or idea>: start a post yourself",
  "/pause: hold picks and publishing",
  "/resume: carry on",
  "/status: health, dry run and kill switch",
  "/budget: AI spend today and this month",
  "/help: this list",
].join("\n");
