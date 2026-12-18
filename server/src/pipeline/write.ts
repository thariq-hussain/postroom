import { and, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { PLATFORMS, type Platform, type QualityReport, type ResearchFact, type VariantExtras } from "../db/schema.js";
import { getRawSetting, getSettings, type Settings } from "../lib/settings.js";
import { recordEvent } from "../lib/events.js";
import { autoFixText, checkText, countChars, PLATFORM_LIMITS, slugify } from "../lib/text-rules.js";
import { llmJson } from "../providers/registry.js";
import { failActiveSteps, IMAGE_STEPS, skipStep, track, VARIANT_LABELS, variantKey, WRITING_STEPS } from "../lib/progress.js";
import { makePostBackgrounds, finishPostImages, keepBackgrounds } from "../images/index.js";
import { voiceExamples } from "./learn.js";
import { markRetrying, normalizeUrl, setPostFailed } from "./research.js";
import { stopMessage } from "./retry.js";
import { pushPostStopped } from "../push/notify.js";
import { isStorageError, storageMessage } from "../lib/storage.js";
import { angleSystem, angleUser } from "./prompts/angle.js";
import { outlineSystem, outlineUser } from "./prompts/outline.js";
import { draftSystem, draftUser } from "./prompts/draft.js";
import { CRITIC_CHECKS, criticSystem, criticUser } from "./prompts/critic.js";
import { reviseSystem, reviseUser } from "./prompts/revise.js";
import { variantSystem, variantUser, type SocialPlatform } from "./prompts/variants.js";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export const SEO_MAX = 155;
const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

type Tier = "fast" | "writer" | "flagship";
const WritingSettings = z
  .object({
    draftTier: z.enum(["fast", "writer", "flagship"]).default("flagship"),
    criticTier: z.enum(["fast", "writer", "flagship"]).default("flagship"),
  })
  .prefault({});

/** Optional `writing` settings key (not in SettingsSchema yet; see docs/requests/b.md). */
export async function writingTiers(): Promise<{ draftTier: Tier; criticTier: Tier }> {
  const parsed = WritingSettings.safeParse((await getRawSetting("writing")) ?? {});
  return parsed.success ? parsed.data : { draftTier: "flagship", criticTier: "flagship" };
}

/** Public URL of the article, from settings.blog.articleUrlTemplate. */
export function blogUrl(settings: Settings, slug: string): string {
  return settings.blog.articleUrlTemplate.replaceAll("{siteUrl}", settings.blog.siteUrl.replace(/\/+$/, "")).replaceAll("{slug}", slug);
}

/** X counts every link as 23 characters. */
export function xLength(text: string): number {
  return countChars(text.replace(URL_RE, "x".repeat(23)));
}

function stripUrls(text: string): string {
  return text
    .replace(URL_RE, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/ {2,}/g, " ")
    .trim();
}

function cleanTag(t: string): string {
  return t.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
}

export function truncateAtWord(text: string, max: number): string {
  if (countChars(text) <= max) return text;
  const chars = [...text].slice(0, max - 1).join("");
  const cut = chars.lastIndexOf(" ");
  return `${(cut > max / 2 ? chars.slice(0, cut) : chars).replace(/[\s,;:.]+$/, "")}.`;
}

export function rulesProblems(text: string, banned: string[]): string[] {
  return checkText(text, { bannedPhrases: banned })
    .filter((v) => v.rule !== "too_long")
    .map((v) => (v.rule === "banned_phrase" ? `banned phrase "${v.detail}"` : v.detail));
}

// ---------------------------------------------------------------------------
// Variants
// ---------------------------------------------------------------------------

const LinkedInOut = z.object({ body: z.string().min(1), firstComment: z.string().default(""), hashtags: z.array(z.string()).default([]) });
const XOut = z.object({ posts: z.array(z.string()).min(1) });
const ThreadsOut = z.object({ body: z.string().min(1) });
const InstagramOut = z.object({
  caption: z.string().min(1),
  hashtags: z.array(z.string()).default([]),
  carousel: z.array(z.object({ heading: z.string(), body: z.string() })).default([]),
});

const VARIANT_SCHEMAS = { linkedin: LinkedInOut, x: XOut, threads: ThreadsOut, instagram: InstagramOut } as const;

export type BuiltVariant = { body: string; extras: VariantExtras; problems: string[] };

/**
 * Apply the platform rules from ARCHITECTURE section 7 to a model answer.
 * Deterministic fixes (em dashes, link placement) are made here; anything that needs the model
 * (length, banned phrases, slide count) is returned as a problem so the caller can retry once.
 */
export function buildVariant(platform: SocialPlatform, raw: unknown, link: string, banned: string[]): BuiltVariant {
  const problems: string[] = [];
  const fix = (s: string) => autoFixText(s).trim();

  if (platform === "linkedin") {
    const r = LinkedInOut.parse(raw);
    let body = fix(r.body);
    if (URL_RE.test(body)) {
      problems.push("LinkedIn body must not contain a link (it goes in firstComment)");
      body = stripUrls(body);
    }
    URL_RE.lastIndex = 0;
    const tags = [...new Set(r.hashtags.map(cleanTag).filter(Boolean))];
    if (tags.length > 3) problems.push(`LinkedIn allows at most 3 hashtags, got ${tags.length}`);
    const hashtags = tags.slice(0, 3);
    if (hashtags.length) body = `${body}\n\n${hashtags.map((t) => `#${t}`).join(" ")}`;
    let firstComment = fix(r.firstComment);
    if (!firstComment.includes(link)) firstComment = firstComment ? `${stripUrls(firstComment)} ${link}` : `Full write-up with sources: ${link}`;
    if (countChars(body) > PLATFORM_LIMITS.linkedin.maxChars) problems.push(`LinkedIn body is ${countChars(body)} characters, limit ${PLATFORM_LIMITS.linkedin.maxChars}`);
    problems.push(...rulesProblems(`${body}\n${firstComment}`, banned));
    return { body, extras: { firstComment, hashtags }, problems };
  }

  if (platform === "x") {
    const r = XOut.parse(raw);
    let posts = r.posts.map(fix).filter(Boolean);
    if (posts.length > 6) {
      problems.push(`X thread has ${posts.length} posts, at most 6 allowed`);
      posts = posts.slice(0, 6);
    }
    if (posts.length === 0) {
      problems.push("X answer had no posts");
      posts = [link];
    }
    const linkIdx = posts.findIndex((p) => p.includes(link));
    if (linkIdx >= 0 && linkIdx !== posts.length - 1) {
      posts = posts.map((p, i) => (i === posts.length - 1 ? p : stripUrls(p.split(link).join(""))));
    }
    const last = posts.length - 1;
    if (!posts[last]!.includes(link)) posts[last] = `${posts[last]}\n\n${link}`;
    posts.forEach((p, i) => {
      const n = xLength(p);
      if (n > PLATFORM_LIMITS.x.maxChars) problems.push(`X post ${i + 1} is ${n} characters (links count as 23), limit ${PLATFORM_LIMITS.x.maxChars}`);
    });
    problems.push(...rulesProblems(posts.join("\n"), banned));
    const extras: VariantExtras = posts.length > 1 ? { thread: posts } : {};
    return { body: posts[0]!, extras, problems };
  }

  if (platform === "threads") {
    const r = ThreadsOut.parse(raw);
    let body = fix(r.body);
    if (!body.trimEnd().endsWith(link)) body = `${stripUrls(body.split(link).join(""))}\n\n${link}`;
    const n = countChars(body);
    if (n > PLATFORM_LIMITS.threads.maxChars) problems.push(`Threads post is ${n} characters, limit ${PLATFORM_LIMITS.threads.maxChars}`);
    problems.push(...rulesProblems(body, banned));
    return { body, extras: {}, problems };
  }

  // instagram
  const r = InstagramOut.parse(raw);
  let caption = fix(r.caption);
  if (URL_RE.test(caption)) caption = stripUrls(caption);
  URL_RE.lastIndex = 0;
  const hashtags = [...new Set(r.hashtags.map(cleanTag).filter(Boolean))].slice(0, 30);
  const body = hashtags.length ? `${caption}\n\n${hashtags.map((t) => `#${t}`).join(" ")}` : caption;
  const carousel = r.carousel.map((s) => ({ heading: fix(s.heading), body: fix(s.body) })).filter((s) => s.heading || s.body);
  if (carousel.length < 5 || carousel.length > 7) problems.push(`Instagram carousel needs 5 to 7 slides, got ${carousel.length}`);
  carousel.forEach((s, i) => {
    if (countChars(s.heading) > 60) problems.push(`slide ${i + 1} heading is over 60 characters`);
    if (countChars(s.body) > 220) problems.push(`slide ${i + 1} body is over 220 characters`);
  });
  const n = countChars(body);
  if (n > PLATFORM_LIMITS.instagram.maxChars) problems.push(`Instagram caption is ${n} characters, limit ${PLATFORM_LIMITS.instagram.maxChars}`);
  problems.push(...rulesProblems(`${body}\n${carousel.map((s) => `${s.heading}\n${s.body}`).join("\n")}`, banned));
  return { body, extras: { carousel, hashtags }, problems };
}

/** Plain-text view of a variant, used for edit history and as "current" text for edits. */
export function variantText(v: { body: string; extras: VariantExtras }): string {
  const parts: string[] = [];
  if (v.extras.thread?.length) parts.push(v.extras.thread.map((p, i) => `[${i + 1}] ${p}`).join("\n\n"));
  else parts.push(v.body);
  if (v.extras.firstComment) parts.push(`First comment: ${v.extras.firstComment}`);
  if (v.extras.carousel?.length) parts.push(v.extras.carousel.map((s, i) => `Slide ${i + 1}: ${s.heading} | ${s.body}`).join("\n"));
  return parts.join("\n\n");
}

async function latestResearch(postId: number, storyId: number | null) {
  const db = getDb();
  const [byPost] = await db.select().from(schema.research).where(eq(schema.research.postId, postId)).orderBy(desc(schema.research.id)).limit(1);
  if (byPost || !storyId) return byPost;
  const [byStory] = await db.select().from(schema.research).where(eq(schema.research.storyId, storyId)).orderBy(desc(schema.research.id)).limit(1);
  return byStory;
}

function replaceQualityFor(quality: QualityReport | null, prefix: string, checks: QualityReport["checks"], hard: string[]): QualityReport {
  const base: QualityReport = quality ?? { overall: 0, checks: [], hardFailures: [] };
  const keptChecks = base.checks.filter((c) => !c.name.startsWith(prefix));
  const keptHard = base.hardFailures.filter((h) => !h.startsWith(prefix));
  const all = [...keptChecks, ...checks];
  const overall = all.length ? Math.round(all.reduce((a, c) => a + c.score, 0) / all.length) : base.overall;
  return { overall, checks: all, hardFailures: [...keptHard, ...hard] };
}

export type VariantChange = { platform: Platform; before: string; after: string };

/**
 * Write (or rewrite) the variants for a post. One model call per social platform, validated and retried once.
 * The blog variant mirrors the article body. Returns before/after text per platform.
 */
export async function writeVariantsDetailed(
  postId: number,
  platforms?: Platform[],
  opts: { instruction?: string; useCurrent?: boolean; track?: boolean } = {},
): Promise<VariantChange[]> {
  const db = getDb();
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new Error(`post ${postId} not found`);
  if (!post.slug || !post.bodyMd) throw new Error(`post ${postId} has no article yet`);
  const settings = await getSettings();
  const existing = await db.select().from(schema.variants).where(eq(schema.variants.postId, postId));
  const byPlatform = new Map(existing.map((v) => [v.platform, v]));

  const targets = (platforms ?? PLATFORMS.filter((p) => settings.platforms.enabled[p] !== false && byPlatform.get(p)?.enabled !== false)).filter(
    (p, i, a) => a.indexOf(p) === i,
  );
  if (targets.length === 0) return [];

  const research = await latestResearch(postId, post.storyId);
  const facts: ResearchFact[] = research?.facts ?? [];
  const link = blogUrl(settings, post.slug);
  const examples = await voiceExamples(3, post.title);
  const banned = settings.profile.bannedPhrases;
  // All platforms are written at the same time; each row is saved as soon as its platform is done,
  // so the web view can show every preview the moment it lands.
  const writeOne = async (platform: Platform): Promise<{ change: VariantChange; check: QualityReport["checks"][number]; hard: string[] }> => {
    const prev = byPlatform.get(platform);
    const before = prev ? variantText({ body: prev.body, extras: prev.extras }) : "";
    let built: BuiltVariant;

    if (platform === "blog") {
      built = { body: post.bodyMd, extras: {}, problems: [] };
    } else {
      let problem: string | undefined;
      let attempt = 0;
      for (;;) {
        const raw = await llmJson(
          {
            purpose: opts.instruction ? "edit" : "variant",
            tier: "writer",
            system: variantSystem(platform, settings.profile, examples),
            messages: [
              {
                role: "user",
                content: variantUser({
                  title: post.title,
                  angle: post.angle ?? "",
                  bodyMd: post.bodyMd,
                  facts,
                  link,
                  instruction: opts.instruction,
                  current: opts.useCurrent && prev ? before : undefined,
                  problem,
                }),
              },
            ],
            maxTokens: 3000,
          },
          VARIANT_SCHEMAS[platform] as z.ZodType<unknown>,
        );
        built = buildVariant(platform, raw, link, banned);
        if (built.problems.length === 0 || attempt >= 1) break;
        problem = built.problems.join("; ");
        attempt++;
      }
      if (built.problems.length) {
        await recordEvent({ type: "variant.rule_problems", entity: "post", entityId: postId, level: "warn", data: { platform, problems: built.problems } });
      }
    }

    await db
      .insert(schema.variants)
      .values({ postId, platform, body: built.body, extras: built.extras })
      .onConflictDoUpdate({
        target: [schema.variants.postId, schema.variants.platform],
        set: { body: built.body, extras: built.extras, version: sql`${schema.variants.version} + 1`, updatedAt: new Date() },
      });
    return {
      change: { platform, before, after: variantText({ body: built.body, extras: built.extras }) },
      check: { name: `variant_${platform}`, score: built.problems.length ? 60 : 100, notes: built.problems },
      hard: built.problems.filter((p) => /limit|at most|needs/.test(p)).map((p) => `variant_${platform}: ${p}`),
    };
  };

  const results = await Promise.all(
    targets.map((platform) => {
      if (!opts.track || platform === "blog") return writeOne(platform);
      const def = { key: variantKey(platform), label: VARIANT_LABELS[platform] };
      return track(postId, def, () => writeOne(platform), (r) => variantDetail(platform, r.change.after, r.check.notes.length));
    }),
  );
  const changes = results.map((r) => r.change);
  const checks = results.map((r) => r.check);
  const hard = results.flatMap((r) => r.hard);

  // Keep the quality report in step with the variants just written.
  let quality = post.quality;
  for (const platform of targets) {
    quality = replaceQualityFor(
      quality,
      `variant_${platform}`,
      checks.filter((c) => c.name === `variant_${platform}`),
      hard.filter((h) => h.startsWith(`variant_${platform}`)),
    );
  }
  await db.update(schema.posts).set({ quality, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  return changes;
}

export async function writeVariants(postId: number, platforms?: Platform[], opts: { track?: boolean } = {}): Promise<void> {
  await writeVariantsDetailed(postId, platforms, opts);
}

/** A short fact for the progress view, e.g. "4-post thread" or "6 slides". */
export function variantDetail(platform: Platform, text: string, problems: number): string {
  const warn = problems ? `, ${problems} ${problems === 1 ? "thing" : "things"} to check` : "";
  if (platform === "x") {
    const posts = (text.match(/^\[\d+\] /gm) ?? []).length || 1;
    return `${posts === 1 ? "Single post" : `${posts}-post thread`}${warn}`;
  }
  if (platform === "instagram") {
    const slides = (text.match(/^Slide \d+:/gm) ?? []).length;
    return `${slides} ${slides === 1 ? "slide" : "slides"}${warn}`;
  }
  const body = text.split("\n\nFirst comment:")[0] ?? text;
  return `${countChars(body).toLocaleString("en-US")} characters${warn}`;
}

// ---------------------------------------------------------------------------
// Article
// ---------------------------------------------------------------------------

export const ArticleOut = z.object({
  title: z.string().min(1),
  bodyMd: z.string().min(1),
  seoDescription: z.string().default(""),
  tags: z.array(z.string()).default([]),
});
export type Article = z.infer<typeof ArticleOut>;

const OutlineOut = z.object({
  title: z.string().min(1),
  sections: z.array(z.object({ heading: z.string(), point: z.string() })).min(1),
});

const score = z.coerce.number().transform((n) => Math.max(0, Math.min(100, Math.round(n))));
const notes = z
  .union([z.array(z.string()), z.string()])
  .default([])
  .transform((n) => (Array.isArray(n) ? n : n ? [n] : []));
const CriticCheck = z.object({ score, notes });
const CriticOut = z.object({
  checks: z.object(Object.fromEntries(CRITIC_CHECKS.map((c) => [c, CriticCheck])) as Record<(typeof CRITIC_CHECKS)[number], typeof CriticCheck>),
  hardFailures: z.array(z.string()).default([]),
});
type Critic = z.infer<typeof CriticOut>;

/** Links used in Markdown, as [text](url) or bare. */
export function linksIn(md: string): string[] {
  const out = new Set<string>();
  for (const m of md.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) out.add(m[1]!);
  for (const m of md.match(URL_RE) ?? []) out.add(m.replace(/[.,;:]+$/, ""));
  return [...out];
}

/** Code checks after the model is done: fix what is safe to fix, report the rest. */
export function finalizeArticle(
  a: Article,
  opts: { bannedPhrases: string[]; allowedUrls: string[] },
): { article: Article; check: QualityReport["checks"][number]; hardFailures: string[] } {
  const notesOut: string[] = [];
  const dashCount = (s: string) => (s.match(/\u2014|\s\u2013\s/g) ?? []).length;
  const dashes = dashCount(a.title) + dashCount(a.bodyMd) + dashCount(a.seoDescription);
  if (dashes) notesOut.push(`fixed ${dashes} em dash${dashes === 1 ? "" : "es"}`);

  const title = autoFixText(a.title).trim().replace(/^#\s+/, "");
  const bodyMd = autoFixText(a.bodyMd)
    .trim()
    .replace(/^#\s+[^\n]*\n+/, "");
  let seo = autoFixText(a.seoDescription).trim().replace(/\s+/g, " ");
  if (!seo) seo = truncateAtWord(bodyMd.replace(/[#*_>[\]()`]/g, "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim(), SEO_MAX);
  if (countChars(seo) > SEO_MAX) {
    seo = truncateAtWord(seo, SEO_MAX);
    notesOut.push(`shortened SEO description to ${SEO_MAX} characters`);
  }
  const tags = [...new Set(a.tags.map((t) => t.toLowerCase().replace(/^#/, "").trim()).filter(Boolean))].slice(0, 6);

  const hardFailures: string[] = [];
  for (const v of checkText(`${title}\n${bodyMd}\n${seo}`, { bannedPhrases: opts.bannedPhrases })) {
    if (v.rule === "banned_phrase") hardFailures.push(`banned phrase: ${v.detail}`);
    if (v.rule === "no_em_dash") hardFailures.push(v.detail);
  }
  const allowed = new Set(opts.allowedUrls.map(normalizeUrl));
  for (const url of linksIn(bodyMd)) {
    if (!allowed.has(normalizeUrl(url))) hardFailures.push(`unsourced link: ${url}`);
  }
  const scoreOut = Math.max(0, 100 - hardFailures.length * 20);
  return {
    article: { title, bodyMd, seoDescription: seo, tags },
    check: { name: "code_rules", score: scoreOut, notes: [...notesOut, ...hardFailures] },
    hardFailures,
  };
}

export function buildQuality(critic: Critic, code: { check: QualityReport["checks"][number]; hardFailures: string[] }): QualityReport {
  const checks: QualityReport["checks"] = CRITIC_CHECKS.map((name) => {
    const c = critic.checks[name];
    const n = [...c.notes];
    if (name === "unsupported_claims" && critic.hardFailures.length) n.push(...critic.hardFailures.map((h) => `flagged before revise: ${h}`));
    return { name, score: c.score, notes: n };
  });
  checks.push(code.check);
  const overall = Math.round(checks.reduce((a, c) => a + c.score, 0) / checks.length);
  return { overall, checks, hardFailures: code.hardFailures };
}

async function uniqueSlug(base: string, postId: number): Promise<string> {
  const slug = base || `post-${postId}`;
  const [clash] = await getDb()
    .select({ id: schema.posts.id })
    .from(schema.posts)
    .where(and(eq(schema.posts.slug, slug), ne(schema.posts.id, postId)))
    .limit(1);
  return clash ? `${slug}-${postId}`.slice(0, 90) : slug;
}

function wordCount(md: string): number {
  return md.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

function backgroundDetail(outcome: Record<"wide" | "tall", "new" | "previous" | "fallback">): string {
  const made = Object.values(outcome).filter((o) => o === "new").length;
  if (made === 2) return "Wide and tall art made";
  if (made === 1) return "One of two made, plain fallback for the other";
  return "Art model unavailable, using the plain design";
}

/** Angle -> outline -> draft -> critic -> one revise -> code checks -> variants and art side by side -> cards. */
export async function draftPost(postId: number): Promise<void> {
  const db = getDb();
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new Error(`post ${postId} not found`);

  try {
    const research = await latestResearch(postId, post.storyId);
    if (!research) throw new Error("no research for this post");
    const story = post.storyId ? (await db.select().from(schema.stories).where(eq(schema.stories.id, post.storyId)))[0] : undefined;
    const settings = await getSettings();
    const profile = settings.profile;
    const tiers = await writingTiers();
    const facts = research.facts;
    const topic = story?.title ?? post.seed ?? research.brief.slice(0, 200);
    const examples = await voiceExamples(4, topic);

    let angle = post.angle ?? story?.angle ?? "";
    if (angle) {
      await skipStep(postId, WRITING_STEPS[0]!, "Kept the story's angle");
    } else {
      const a = await track(postId, WRITING_STEPS[0]!, () => llmJson(
        {
          purpose: "outline",
          tier: "writer",
          system: angleSystem(profile),
          messages: [{ role: "user", content: angleUser({ title: topic, brief: research.brief, facts }) }],
          maxTokens: 600,
        },
        z.object({ angle: z.string().min(1) }),
      ));
      angle = autoFixText(a.angle.trim());
    }

    const outline = await track(postId, WRITING_STEPS[1]!, () => llmJson(
      {
        purpose: "outline",
        tier: "writer",
        system: outlineSystem(profile, examples),
        messages: [{ role: "user", content: outlineUser({ title: topic, angle, brief: research.brief, facts }) }],
        maxTokens: 2000,
      },
      OutlineOut,
    ), (o) => `${o.sections.length} sections`);

    const draft = await track(postId, WRITING_STEPS[2]!, () => llmJson(
      {
        purpose: "draft",
        tier: tiers.draftTier,
        system: draftSystem(profile, examples),
        messages: [{ role: "user", content: draftUser({ angle, outline, brief: research.brief, facts }) }],
        maxTokens: 10000,
      },
      ArticleOut,
    ), (d) => `${wordCount(d.bodyMd).toLocaleString("en-US")} words`);

    const critic = await track(postId, WRITING_STEPS[3]!, () => llmJson(
      {
        purpose: "critic",
        tier: tiers.criticTier,
        system: criticSystem(profile),
        messages: [{ role: "user", content: criticUser({ title: draft.title, bodyMd: draft.bodyMd, facts }) }],
        maxTokens: 3000,
      },
      CriticOut,
    ), (c) => {
      const n = c.hardFailures.length + CRITIC_CHECKS.reduce((a, k) => a + c.checks[k].notes.length, 0);
      return `${n} ${n === 1 ? "note" : "notes"} for the rewrite`;
    });

    const criticNotes = [
      ...critic.hardFailures.map((h) => `MUST FIX: ${h}`),
      ...CRITIC_CHECKS.flatMap((c) => critic.checks[c].notes.map((n) => `${c}: ${n}`)),
    ];
    const revised = await track(postId, WRITING_STEPS[4]!, () => llmJson(
      {
        purpose: "revise",
        tier: tiers.draftTier,
        system: reviseSystem(profile, examples),
        messages: [{ role: "user", content: reviseUser({ article: draft, notes: criticNotes, facts }) }],
        maxTokens: 10000,
      },
      ArticleOut,
    ), (r) => `${wordCount(r.bodyMd).toLocaleString("en-US")} words`);

    const allowedUrls = [...facts.map((f) => f.sourceUrl), ...research.sources.map((s) => s.url)];
    const code = finalizeArticle(revised, { bannedPhrases: profile.bannedPhrases, allowedUrls });
    const quality = buildQuality(critic, code);
    const slug = await uniqueSlug(slugify(code.article.title), postId);

    await db
      .update(schema.posts)
      .set({
        angle,
        title: code.article.title,
        slug,
        bodyMd: code.article.bodyMd,
        seoDescription: code.article.seoDescription,
        tags: code.article.tags,
        quality,
        error: null,
        version: sql`${schema.posts.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(schema.posts.id, postId));
    if (story) await db.update(schema.stories).set({ status: "drafted" }).where(eq(schema.stories.id, story.id));

    // The platform versions and the background art only need the finished article, so they run side by side.
    // Art costs money, so by default it waits for the owner's approval or tap (settings.writing.art).
    const artNow = settings.writing.art === "draft";
    const [, backgrounds] = await Promise.all([
      writeVariants(postId, undefined, { track: true }),
      artNow
        ? track(postId, IMAGE_STEPS[0]!, () => makePostBackgrounds(postId), (b) => backgroundDetail(b.outcome))
        : skipStep(postId, IMAGE_STEPS[0]!, settings.writing.art === "approve" ? "Made when you approve, or tap Make art" : "Made when you tap Make art").then(() => keepBackgrounds(postId)),
    ]);

    const [after] = await db.select({ quality: schema.posts.quality }).from(schema.posts).where(eq(schema.posts.id, postId));
    await recordEvent({
      type: "draft.done",
      entity: "post",
      entityId: postId,
      data: { title: code.article.title, overall: after?.quality?.overall ?? quality.overall, hardFailures: after?.quality?.hardFailures ?? [] },
    });
    // Status stays "drafting" until the cards are laid out; review.send moves it to in_review.
    await track(postId, IMAGE_STEPS[1]!, () => finishPostImages(postId, backgrounds, "generate"), (r) => `${r.rendered} images`);
  } catch (err) {
    // A disk that can't be written won't fix itself, and a retry would pay for the whole draft again.
    const storage = isStorageError(err);
    const stop = stopMessage(err);
    const budget = stop !== null;
    if (!storage && !budget && (await markRetrying(postId, "draft", err))) throw err;
    const reason = storage ? new Error(storageMessage(err)) : stop ? new Error(stop) : err;
    await failActiveSteps(postId, reason instanceof Error ? reason.message : String(reason));
    await setPostFailed(postId, storage ? "images" : "draft", reason);
    if (!storage && !budget) throw err;
    await pushPostStopped(postId, (reason as Error).message);
  }
}
