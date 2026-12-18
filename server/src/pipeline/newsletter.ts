import { and, desc, eq, gte, inArray, isNotNull, lt, lte, notInArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { getSettings, SettingsSchema, type Settings } from "../lib/settings.js";
import { recordEvent } from "../lib/events.js";
import { autoFixText, countChars } from "../lib/text-rules.js";
import { llmJson } from "../providers/registry.js";
import { voiceExamples } from "./learn.js";
import { blogUrl, truncateAtWord } from "./write.js";
import { newsletterSystem, newsletterUser } from "./prompts/newsletter.js";
import { UNSUBSCRIBE_TAG, listmonkLiteral } from "../publishers/listmonk.js";
import { zonedDate, zonedTimeToUtc } from "../publishers/util.js";
import { appTz } from "../lib/tz.js";

// ---------------------------------------------------------------------------
// Week maths (in the app time zone, daylight saving included)
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 3600_000;

/** Monday (YYYY-MM-DD, local date in `tz`) of the week that contains `at`. */
export function localWeekStart(at: Date = new Date(), tz: string = appTz()): string {
  const [y, m, d] = zonedDate(at, tz).split("-").map(Number) as [number, number, number];
  const local = new Date(Date.UTC(y, m - 1, d));
  const dow = (local.getUTCDay() + 6) % 7;
  return new Date(local.getTime() - dow * DAY_MS).toISOString().slice(0, 10);
}

/** UTC instants for Monday 00:00 to next Monday 00:00 in `tz`. Any date is snapped to its week's Monday. */
export function weekRange(weekStart: string, tz: string = appTz()): { weekStart: string; start: Date; end: Date } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) throw new Error(`weekStart must be YYYY-MM-DD, got "${weekStart}"`);
  const [y, m, d] = weekStart.split("-").map(Number) as [number, number, number];
  if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error(`invalid weekStart "${weekStart}"`);
  // Calendar maths on the date alone (an overflowing day such as 02-30 rolls into the next month).
  const day = new Date(Date.UTC(y, m - 1, d));
  const dow = (day.getUTCDay() + 6) % 7;
  const monday = new Date(day.getTime() - dow * DAY_MS);
  const nextMonday = new Date(monday.getTime() + 7 * DAY_MS);
  const at = (x: Date) => zonedTimeToUtc(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), 0, 0, tz);
  return { weekStart: monday.toISOString().slice(0, 10), start: at(monday), end: at(nextMonday) };
}

const BUILD_RE = /\b(i built|i'm building|i've been building|i tried|i set up|side project|my (?:agent|build|project|setup|server|stack))\b/i;

function buildSentences(texts: string[], max = 5): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const s of t.replace(/\n+/g, " ").split(/(?<=[.!?])\s+/)) {
      if (BUILD_RE.test(s) && s.length < 400) out.push(s.trim());
      if (out.length >= max) return out;
    }
  }
  return out;
}

const NewsletterOut = z.object({
  subject: z.string().min(1),
  preheader: z.string().default(""),
  intro: z.string().min(1),
  sections: z.array(z.object({ postId: z.coerce.number().int(), blurb: z.string() })).default([]),
  buildNote: z.string().nullable().optional(),
});

type PublishedPost = { id: number; title: string; seoDescription: string; bodyMd: string; url: string; firstAt: Date };

/**
 * Draft "The Weekly Digest" for the week (Mon to Sun, app time zone). Returns the newsletter id,
 * or null (and an event) when nothing was published that week. Never sends anything.
 */
export async function draftNewsletter(weekStart?: string): Promise<number | null> {
  const db = getDb();
  const settings = await getSettings();
  const range = weekRange(weekStart ?? localWeekStart());

  if (!settings.newsletter.enabled) {
    await recordEvent({ type: "newsletter.disabled", entity: "newsletter", data: { weekStart: range.weekStart } });
    return null;
  }

  const [existing] = await db.select().from(schema.newsletters).where(eq(schema.newsletters.weekStart, range.weekStart)).orderBy(desc(schema.newsletters.id)).limit(1);
  if (existing && (existing.status === "approved" || existing.status === "sent")) {
    await recordEvent({ type: "newsletter.exists", entity: "newsletter", entityId: existing.id, data: { weekStart: range.weekStart, status: existing.status } });
    return existing.id;
  }

  // Posts with at least one live publication this week.
  const pubs = await db
    .select({
      postId: schema.publications.postId,
      platform: schema.publications.platform,
      url: schema.publications.url,
      publishedAt: schema.publications.publishedAt,
    })
    .from(schema.publications)
    .where(
      and(
        eq(schema.publications.status, "published"),
        isNotNull(schema.publications.publishedAt),
        gte(schema.publications.publishedAt, range.start),
        lt(schema.publications.publishedAt, range.end),
      ),
    );

  if (pubs.length === 0) {
    await recordEvent({ type: "newsletter.skipped", entity: "newsletter", data: { weekStart: range.weekStart, reason: "no posts published this week" } });
    return null;
  }

  const postIds = [...new Set(pubs.map((p) => p.postId))];
  const postRows = await db.select().from(schema.posts).where(inArray(schema.posts.id, postIds));
  const published: PublishedPost[] = postRows
    .map((p) => {
      const mine = pubs.filter((x) => x.postId === p.id);
      const blog = mine.find((x) => x.platform === "blog" && x.url);
      const firstAt = new Date(Math.min(...mine.map((x) => x.publishedAt!.getTime())));
      const url = blog?.url ?? (p.slug ? blogUrl(settings, p.slug) : (mine.find((x) => x.url)?.url ?? ""));
      return { id: p.id, title: p.title, seoDescription: p.seoDescription, bodyMd: p.bodyMd, url, firstAt };
    })
    .filter((p) => p.url && p.title)
    .sort((a, b) => a.firstAt.getTime() - b.firstAt.getTime());

  if (published.length === 0) {
    await recordEvent({ type: "newsletter.skipped", entity: "newsletter", data: { weekStart: range.weekStart, reason: "published posts have no links" } });
    return null;
  }

  // Top unpublished stories of the week as quick links.
  const usedStoryIds = postRows.map((p) => p.storyId).filter((x): x is number => x !== null);
  const storyFilter = [
    isNotNull(schema.stories.score),
    notInArray(schema.stories.status, ["published", "archived"]),
    gte(schema.stories.firstSeenAt, range.start),
    lt(schema.stories.firstSeenAt, range.end),
  ];
  if (usedStoryIds.length) storyFilter.push(notInArray(schema.stories.id, usedStoryIds));
  const topStories = await db
    .select()
    .from(schema.stories)
    .where(and(...storyFilter))
    .orderBy(desc(schema.stories.score))
    .limit(10);
  const also: { title: string; summary: string; url: string }[] = [];
  for (const s of topStories) {
    const [item] = await db.select().from(schema.items).where(eq(schema.items.storyId, s.id)).orderBy(desc(schema.items.sourceScore)).limit(1);
    if (!item) continue;
    also.push({ title: s.title, summary: s.summary.slice(0, 300), url: item.url });
    if (also.length >= 5) break;
  }

  // A build note only when the week's material actually mentions something the author built or tried.
  const researchRows = await db.select({ notes: schema.research.notes, brief: schema.research.brief }).from(schema.research).where(inArray(schema.research.postId, postIds));
  const builds = buildSentences([...published.map((p) => p.bodyMd), ...researchRows.flatMap((r) => [r.brief, r.notes])]);

  const name = settings.newsletter.name;
  const examples = await voiceExamples(3, published.map((p) => p.title).join("; "));
  const out = await llmJson(
    {
      purpose: "newsletter",
      tier: "flagship",
      system: newsletterSystem(settings.profile, name, examples),
      messages: [
        {
          role: "user",
          content: newsletterUser({
            weekStart: range.weekStart,
            posts: published.map((p) => ({ postId: p.id, title: p.title, seoDescription: p.seoDescription, excerpt: p.bodyMd.slice(0, 1200) })),
            alsoWorthReading: also,
            buildMaterial: builds.join("\n"),
          }),
        },
      ],
      maxTokens: 3000,
    },
    NewsletterOut,
  );

  const fix = (s: string) => autoFixText(s).trim();
  const blurbs = new Map(out.sections.map((s) => [s.postId, fix(s.blurb)]));
  const parts: string[] = [fix(out.intro)];
  for (const p of published) {
    parts.push(`## ${p.title}\n\n${blurbs.get(p.id) || p.seoDescription}\n\n[Read the post](${p.url})`);
  }
  if (also.length) parts.push(`## Quick links\n\n${also.map((a) => `- [${a.title}](${a.url})`).join("\n")}`);
  const note = out.buildNote ? fix(out.buildNote) : "";
  if (note && builds.length) parts.push(`## Build notes\n\n${note}`);
  const bodyMd = parts.join("\n\n");

  let subject = fix(out.subject).replace(/\s+/g, " ");
  if (countChars(subject) > 80) subject = truncateAtWord(subject, 80).replace(/\.$/, "");
  let preheader = fix(out.preheader).replace(/\s+/g, " ");
  if (countChars(preheader) > 120) preheader = truncateAtWord(preheader, 120);

  let id: number;
  if (existing) {
    await db
      .update(schema.newsletters)
      .set({ subject, preheader, bodyMd, status: "draft", error: null, contentHash: null })
      .where(eq(schema.newsletters.id, existing.id));
    id = existing.id;
  } else {
    const [row] = await db
      .insert(schema.newsletters)
      .values({ weekStart: range.weekStart, subject, preheader, bodyMd, status: "draft" })
      .returning({ id: schema.newsletters.id });
    id = row!.id;
  }
  await recordEvent({
    type: "newsletter.drafted",
    entity: "newsletter",
    entityId: id,
    data: { weekStart: range.weekStart, posts: published.map((p) => p.id), quickLinks: also.length, buildNote: Boolean(note && builds.length) },
  });
  return id;
}

// ---------------------------------------------------------------------------
// Markdown subset -> email-safe HTML
// ---------------------------------------------------------------------------

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

type Brand = Settings["brand"];

function inline(text: string, brand: Brand): string {
  let s = escapeHtml(text);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => `<a href="${url}" style="color:${brand.accent};text-decoration:underline;">${label}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return s;
}

/** Headings (#, ##, ###), paragraphs, links, unordered and ordered lists, bold. */
export function markdownToEmailHtml(md: string, brand: Brand): string {
  const font = `${brand.fontFamily}, -apple-system, Segoe UI, Helvetica, Arial, sans-serif`;
  const pStyle = `margin:0 0 16px 0;font-family:${font};font-size:16px;line-height:1.6;color:${brand.foreground};`;
  const hSizes: Record<number, number> = { 1: 26, 2: 20, 3: 17 };
  const out: string[] = [];
  let para: string[] = [];
  let list: { kind: "ul" | "ol"; items: string[] } | null = null;

  const flushPara = () => {
    if (para.length) out.push(`<p style="${pStyle}">${inline(para.join(" "), brand)}</p>`);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((i) => `<li style="margin:0 0 8px 0;">${inline(i, brand)}</li>`).join("");
    out.push(`<${list.kind} style="margin:0 0 16px 0;padding-left:22px;font-family:${font};font-size:16px;line-height:1.6;color:${brand.foreground};">${items}</${list.kind}>`);
    list = null;
  };

  for (const raw of md.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      const level = h[1]!.length;
      out.push(
        `<h${level} style="margin:24px 0 12px 0;font-family:${font};font-size:${hSizes[level]}px;line-height:1.3;color:${brand.foreground};font-weight:700;">${inline(h[2]!, brand)}</h${level}>`,
      );
      continue;
    }
    const ul = line.match(/^[-*]\s+(.*)$/);
    const ol = line.match(/^\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const kind = ul ? "ul" : "ol";
      if (list && list.kind !== kind) flushList();
      if (!list) list = { kind, items: [] };
      list.items.push((ul ?? ol)![1]!);
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// "Front page" email: Postroom's press room look, built from email-safe tables
// ---------------------------------------------------------------------------

/** Fixed palette from docs/DESIGN.md, so the email looks like Postroom in every inbox. */
export const FRONT_PAGE = {
  paper: "#F2F1EC",
  panel: "#FFFFFF",
  ink: "#0C0C11",
  ink2: "#3A3A44",
  muted: "#6B6B76",
  line: "#D9D8D0",
  cobalt: "#2340FF",
  hi: "#E4FF3B",
} as const;

const FP_BODY_FONT = "'Inter Tight', 'Inter', -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
const FP_DISPLAY_FONT = "'Archivo', 'Arial Black', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const FP_MONO_FONT = "'JetBrains Mono', ui-monospace, Menlo, Consolas, monospace";

export type IssueSection =
  | { kind: "story"; title: string; bodyMd: string; cta: { label: string; url: string } | null }
  | { kind: "links"; title: string; links: { label: string; url: string; note: string }[] }
  | { kind: "notes"; title: string; bodyMd: string };

/** Splits an issue's Markdown into the intro and its "## " sections, and finds each story's closing link. */
export function parseIssue(md: string): { intro: string; sections: IssueSection[] } {
  const text = md.replace(/\r\n/g, "\n").trim();
  const chunks = text.split(/^##\s+/m);
  const intro = (chunks.shift() ?? "").trim();
  const sections: IssueSection[] = [];
  for (const chunk of chunks) {
    const nl = chunk.indexOf("\n");
    const title = (nl === -1 ? chunk : chunk.slice(0, nl)).trim();
    const body = (nl === -1 ? "" : chunk.slice(nl + 1)).trim();
    const key = title.toLowerCase();
    if (/^(quick links|worth your time|links)$/.test(key)) {
      const links: { label: string; url: string; note: string }[] = [];
      for (const line of body.split("\n")) {
        const m = line.trim().match(/^[-*]\s+\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\s*(.*)$/);
        if (m) links.push({ label: m[1]!, url: m[2]!, note: m[3]!.replace(/^[:,.\s]+/, "").trim() });
      }
      if (links.length) {
        sections.push({ kind: "links", title, links });
        continue;
      }
    }
    if (key.startsWith("build notes")) {
      sections.push({ kind: "notes", title, bodyMd: body });
      continue;
    }
    const paras = body.split(/\n\s*\n/);
    const last = paras[paras.length - 1]?.trim() ?? "";
    const cta = last.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    sections.push({
      kind: "story",
      title,
      bodyMd: cta ? paras.slice(0, -1).join("\n\n") : body,
      cta: cta ? { label: cta[1]!, url: cta[2]! } : null,
    });
  }
  return { intro, sections };
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function fpDate(weekStart?: string): string {
  if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return "";
  const d = new Date(`${weekStart}T12:00:00Z`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** Rough reading time at 220 words a minute, at least one minute. */
export function readingMinutes(md: string): number {
  const words = md.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

export type RenderOptions = {
  brand?: Partial<Brand>;
  name?: string;
  /** Listmonk fills these per subscriber. Pass real links (or "#") for a browser preview. */
  unsubscribeUrl?: string;
  manageUrl?: string;
  messageUrl?: string;
  issueNo?: number | string;
  weekStart?: string;
  signoff?: string;
  signature?: string;
};

function sectionLabel(text: string): string {
  return `<div style="font-family:${FP_BODY_FONT};font-size:11px;line-height:1;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${FRONT_PAGE.muted};">${text}</div>`;
}

function fpButton(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 0 0;"><tr><td style="border-radius:999px;background-color:${FRONT_PAGE.cobalt};"><a href="${url}" style="display:inline-block;padding:13px 24px;font-family:${FP_BODY_FONT};font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:999px;">${label}</a></td></tr></table>`;
}

/**
 * The issue as a newspaper front page: cobalt masthead, the week's first post as the lead story, other posts
 * in two columns, quick links as a numbered list and the build notes on a highlighter card.
 * Email-safe: tables, inline styles, 600px, with a small media query that stacks columns on phones.
 * Listmonk fills {{ UnsubscribeURL }}, {{ ManageURL }} and {{ MessageURL }} for each subscriber, and literal
 * "{{" / "}}" in our text are escaped so its Go templates print them as written.
 */
export function renderNewsletterHtml(n: { subject: string; preheader: string; bodyMd: string; weekStart?: string }, opts: RenderOptions = {}): string {
  const defaults = SettingsSchema.parse({});
  const brand: Brand = { ...defaults.brand, ...(opts.brand ?? {}) };
  const name = opts.name ?? defaults.newsletter.name;
  const unsubscribe = opts.unsubscribeUrl ?? UNSUBSCRIBE_TAG;
  const manage = opts.manageUrl ?? "{{ ManageURL }}";
  const webView = opts.messageUrl ?? "{{ MessageURL }}";
  const signoff = opts.signoff ?? defaults.newsletter.signoff;
  const signature = opts.signature ?? defaults.newsletter.signature;
  const safe = (html: string) => listmonkLiteral(html);
  const esc = (s: string) => safe(escapeHtml(s));
  const href = (url: string) => esc(url);
  const P = FRONT_PAGE;
  const mdBrand: Brand = { ...brand, foreground: P.ink2, accent: P.cobalt, muted: P.muted, fontFamily: "'Inter Tight', 'Inter'" };
  const md = (s: string) => safe(markdownToEmailHtml(s, mdBrand));

  const { intro, sections } = parseIssue(n.bodyMd);
  const stories = sections.filter((s): s is Extract<IssueSection, { kind: "story" }> => s.kind === "story");
  const lead = stories[0];
  const more = stories.slice(1);
  const linkCount = sections.reduce((a, s) => a + (s.kind === "links" ? s.links.length : 0), 0);
  const tag = [
    stories.length ? `${stories.length} ${stories.length === 1 ? "post" : "posts"}` : "",
    linkCount ? `${linkCount} ${linkCount === 1 ? "link" : "links"}` : "",
    `${readingMinutes(n.bodyMd)} min read`,
  ]
    .filter(Boolean)
    .join(" &middot; ");
  const date = fpDate(n.weekStart ?? opts.weekStart);
  const no = opts.issueNo !== undefined ? `No. ${esc(String(opts.issueNo))}` : "";

  const rows: string[] = [];

  // Masthead
  rows.push(`<tr><td style="padding:0 0 18px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${P.cobalt};border-radius:28px;">
<tr><td style="padding:22px 28px 26px 28px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${FP_BODY_FONT};font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#FFFFFF;opacity:0.85;">${date ? `Week of ${esc(date)}` : esc(brand.handle)}</td>
<td align="right" style="font-family:${FP_BODY_FONT};font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#FFFFFF;opacity:0.85;">${no}</td>
</tr></table>
<div class="fp-mast" style="margin:16px 0 0 0;font-family:${FP_DISPLAY_FONT};font-size:56px;line-height:0.95;font-weight:900;letter-spacing:-1.5px;text-transform:uppercase;color:#FFFFFF;">${esc(name)}</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 0 0;"><tr><td style="background-color:${P.hi};border-radius:8px;padding:6px 10px;font-family:${FP_BODY_FONT};font-size:12px;font-weight:700;color:${P.ink};">${tag}</td></tr></table>
</td></tr></table>
</td></tr>`);

  // Paper panel with everything else
  const inner: string[] = [];
  inner.push(
    `<div class="fp-h1" style="margin:0;font-family:${FP_DISPLAY_FONT};font-size:34px;line-height:1.08;font-weight:800;letter-spacing:-0.8px;color:${P.ink};">${esc(n.subject || "This week")}</div>`,
  );
  if (intro) {
    inner.push(
      `<div style="margin:18px 0 0 0;padding:2px 0 2px 14px;border-left:4px solid ${P.hi};">${safe(markdownToEmailHtml(intro, { ...mdBrand, foreground: P.ink }))
        .replace(/font-size:16px;line-height:1.6/g, "font-size:18px;line-height:1.55")
        .replace(/margin:0 0 16px 0;font-family/g, "margin:0 0 10px 0;font-family")}</div>`,
    );
  }

  if (lead) {
    inner.push(`<div style="height:30px;line-height:30px;">&nbsp;</div>`);
    inner.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:2px solid ${P.ink};padding:14px 0 0 0;">${sectionLabel("The lead")}</td></tr></table>`);
    inner.push(
      `<div style="margin:12px 0 10px 0;font-family:${FP_DISPLAY_FONT};font-size:26px;line-height:1.12;font-weight:800;letter-spacing:-0.4px;color:${P.ink};">${lead.cta ? `<a href="${href(lead.cta.url)}" style="color:${P.ink};text-decoration:none;">${esc(lead.title)}</a>` : esc(lead.title)}</div>`,
    );
    if (lead.bodyMd) inner.push(md(lead.bodyMd));
    if (lead.cta) inner.push(fpButton(esc(lead.cta.label), href(lead.cta.url)));
  }

  if (more.length) {
    inner.push(`<div style="height:32px;line-height:32px;">&nbsp;</div>`);
    inner.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:2px solid ${P.ink};padding:14px 0 4px 0;">${sectionLabel("Also this week")}</td></tr></table>`);
    for (let i = 0; i < more.length; i += 2) {
      const pair = more.slice(i, i + 2);
      const cells = pair.map((s, j) => {
        const pad = pair.length === 2 ? (j === 0 ? "padding:12px 12px 0 0;" : "padding:12px 0 0 12px;") : "padding:12px 0 0 0;";
        const link = s.cta ? `<a href="${href(s.cta.url)}" style="font-family:${FP_BODY_FONT};font-size:14px;font-weight:700;color:${P.cobalt};text-decoration:none;">${esc(s.cta.label)} &rarr;</a>` : "";
        return `<td class="fp-col" valign="top" width="${pair.length === 2 ? "50%" : "100%"}" style="${pad}">
<div style="font-family:${FP_DISPLAY_FONT};font-size:19px;line-height:1.18;font-weight:800;color:${P.ink};margin:0 0 8px 0;">${esc(s.title)}</div>
${s.bodyMd ? md(s.bodyMd).replace(/font-size:16px/g, "font-size:15px") : ""}${link}</td>`;
      });
      inner.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cells.join("")}</tr></table>`);
    }
  }

  for (const s of sections) {
    if (s.kind === "links") {
      inner.push(`<div style="height:32px;line-height:32px;">&nbsp;</div>`);
      inner.push(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:2px solid ${P.ink};padding:14px 0 4px 0;">${sectionLabel(s.title.toLowerCase() === "quick links" ? "Worth your time" : esc(s.title))}</td></tr></table>`,
      );
      const items = s.links.map((l, i) => {
        const host = hostLabel(l.url);
        return `<tr>
<td valign="top" width="34" style="padding:12px 0;border-bottom:1px solid ${P.line};font-family:${FP_MONO_FONT};font-size:12px;font-weight:700;color:${P.cobalt};">${String(i + 1).padStart(2, "0")}</td>
<td valign="top" style="padding:11px 0;border-bottom:1px solid ${P.line};"><a href="${href(l.url)}" style="font-family:${FP_BODY_FONT};font-size:16px;line-height:1.4;font-weight:600;color:${P.ink};text-decoration:none;">${esc(l.label)}</a>${l.note ? `<div style="margin:3px 0 0 0;font-family:${FP_BODY_FONT};font-size:13.5px;line-height:1.45;color:${P.ink2};">${esc(l.note)}</div>` : ""}${host ? `<div style="margin:3px 0 0 0;font-family:${FP_MONO_FONT};font-size:11px;color:${P.muted};">${esc(host)}</div>` : ""}</td>
</tr>`;
      });
      inner.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items.join("")}</table>`);
    } else if (s.kind === "notes") {
      inner.push(`<div style="height:32px;line-height:32px;">&nbsp;</div>`);
      inner.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${P.hi};border-radius:20px;">
<tr><td style="padding:20px 22px 6px 22px;">
<div style="font-family:${FP_BODY_FONT};font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${P.ink};">${esc(s.title)}</div>
<div style="height:10px;line-height:10px;">&nbsp;</div>
${safe(markdownToEmailHtml(s.bodyMd, { ...mdBrand, foreground: P.ink, accent: P.ink }))}
</td></tr></table>`);
    }
  }

  // Sign-off and footer
  inner.push(`<div style="height:36px;line-height:36px;">&nbsp;</div>`);
  inner.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:2px solid ${P.ink};padding:18px 0 0 0;">
${signoff ? `<div style="font-family:${FP_BODY_FONT};font-size:16px;line-height:1.55;color:${P.ink2};">${esc(signoff)}</div>` : ""}
${signature ? `<div style="margin:8px 0 0 0;font-family:${FP_DISPLAY_FONT};font-size:22px;font-weight:800;color:${P.ink};">${esc(signature)}</div>` : ""}
</td></tr></table>`);

  rows.push(`<tr><td style="background-color:${P.panel};border-radius:28px;padding:30px 28px 28px 28px;" class="fp-panel">
${inner.join("\n")}
</td></tr>`);

  const footer = [
    `${esc(name)} by ${esc(brand.handle)}. You get this email because you subscribed to ${esc(name)}.`,
    `<a href="${manage}" style="color:${P.muted};text-decoration:underline;">Choose your lists</a> &nbsp;&middot;&nbsp; <a href="${unsubscribe}" style="color:${P.muted};text-decoration:underline;">Unsubscribe</a>`,
  ].join("<br>");
  rows.push(`<tr><td style="padding:18px 8px 8px 8px;font-family:${FP_BODY_FONT};font-size:12px;line-height:1.7;color:${P.muted};text-align:center;">${footer}</td></tr>`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light">
<title>${esc(n.subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@112,800;112,900&family=Inter+Tight:wght@400;600;700&family=JetBrains+Mono:wght@700&display=swap" rel="stylesheet">
<style>
@media (max-width: 520px) {
  .fp-col { display:block !important; width:100% !important; padding:12px 0 0 0 !important; }
  .fp-mast { font-size:40px !important; }
  .fp-h1 { font-size:28px !important; }
  .fp-panel { padding:24px 20px 22px 20px !important; }
}
</style>
</head>
<body style="margin:0;padding:0;background-color:${P.paper};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${P.paper};">${esc(n.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${P.paper};">
<tr><td align="center" style="padding:20px 12px 28px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">
<tr><td style="padding:0 6px 12px 6px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${FP_BODY_FONT};font-size:12px;font-weight:600;color:${P.muted};">${esc(brand.handle)}</td>
<td align="right" style="font-family:${FP_BODY_FONT};font-size:12px;"><a href="${webView}" style="color:${P.muted};text-decoration:underline;">View in your browser</a></td>
</tr></table></td></tr>
${rows.join("\n")}
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** Render options from settings, plus the issue's number (its place among issues that were not skipped). */
export async function newsletterRenderOptions(
  settings: Settings,
  n: { id?: number; weekStart: string },
): Promise<RenderOptions> {
  const rows = await getDb()
    .select({ id: schema.newsletters.id })
    .from(schema.newsletters)
    .where(and(lte(schema.newsletters.weekStart, n.weekStart), notInArray(schema.newsletters.status, ["skipped", "drafting"])));
  return {
    brand: settings.brand,
    name: settings.newsletter.name,
    weekStart: n.weekStart,
    issueNo: Math.max(1, rows.length),
    signoff: settings.newsletter.signoff,
    signature: settings.newsletter.signature || settings.profile.name.trim().split(/\s+/)[0] || "",
  };
}

/** Plain text alternative (Listmonk altbody), with the same unsubscribe footer. */
export function renderNewsletterText(n: { subject: string; bodyMd: string }, opts: { name?: string; unsubscribeUrl?: string } = {}): string {
  const name = opts.name ?? SettingsSchema.parse({}).newsletter.name;
  const unsubscribe = opts.unsubscribeUrl ?? UNSUBSCRIBE_TAG;
  const text = n.bodyMd
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,3}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1 ($2)")
    .trim();
  return `${listmonkLiteral(text)}\n\n--\nYou get this email because you subscribed to ${listmonkLiteral(name)}.\nUnsubscribe: ${unsubscribe}\n`;
}
