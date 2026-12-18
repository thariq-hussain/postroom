import { and, eq, gte } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { recordEvent } from "../../lib/events.js";
import { logger } from "../../lib/logger.js";
import { failActiveSteps, failStep, finishStep, planRun, startStep, type StepDef } from "../../lib/progress.js";
import { getSettings } from "../../lib/settings.js";
import { enqueue, JOBS } from "../../jobs/queue.js";
import { canDescribeMedia, describeMedia } from "../../providers/registry.js";
import type { MediaInput } from "../../providers/types.js";
import { xReadPost } from "../../publishers/x.js";
import { pushPostStopped } from "../../push/notify.js";
import { canonicalizeUrl } from "../ingest/canonical.js";
import { fetchReadable } from "../ingest/readable.js";
import type { FetchFn } from "../ingest/types.js";
import { usableImage } from "../story-images.js";
import { markRetrying, setPostFailed } from "../research.js";
import { BROWSER_UA, readInstagram } from "./instagram.js";
import { instagramShortcode, parseShare, shareKind, xStatusId, type ShareKind } from "./links.js";
import { downloadMedia } from "./media.js";
import { readReddit } from "./reddit.js";

export const READ_STEP: StepDef = { key: "read", label: "Reading what you shared" };

/** The longest text kept from a shared page or post; research reads all of it. */
const MAX_CONTENT = 6000;
/** Pictures sent to the model per share; a carousel past this is described by its first few. */
const MAX_IMAGES = 4;

let shareFetch: FetchFn | undefined;
/** Tests can inject a fetch; defaults to global fetch. */
export function setShareFetch(f: FetchFn | undefined): void {
  shareFetch = f;
}
const doFetch: FetchFn = (...a) => (shareFetch ?? fetch)(...a);

export type ShareInput = { title?: string | null; text?: string | null; url?: string | null };

/** What was read from a shared link: the text research will use and the media to look at. */
export type SharedContent = {
  kind: ShareKind;
  title: string;
  /** Who posted it, as the platform shows it (e.g. "@name on Instagram"). */
  byline: string | null;
  text: string;
  images: string[];
  videos: string[];
  /** A page the post links out to (Reddit link posts). */
  linkUrl: string | null;
  /** Which route gave the answer, for the activity log. */
  via: string;
  /** A video post whose video file couldn't be found (only its cover picture). */
  videoMissing?: boolean;
};

const MEDIA_PROMPT = [
  "You are looking at the pictures or video from a social media post someone shared so it can be written about.",
  "Describe what it shows in plain sentences: the subject, any product, place, chart or screenshot, and what happens in a video.",
  "Write out any speech in the video word for word where you can hear it, and any text shown on screen or in the pictures.",
  "Only report what is actually there. Do not guess names, numbers or claims you can't see or hear; say when something is unclear.",
  "Keep it under 500 words.",
].join(" ");

function clip(s: string, n = MAX_CONTENT): string {
  const t = s.replace(/\s+\n/g, "\n").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function firstLine(s: string, n = 140): string {
  const line = s.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > n ? `${line.slice(0, n - 1)}…` : line;
}

/** X's free embed endpoint: the post text with no sign-in, used when the X API can't read it. */
async function xOembedText(url: string): Promise<{ text: string; author: string | null } | null> {
  try {
    const res = await doFetch(`https://publish.twitter.com/oembed?omit_script=true&dnt=true&url=${encodeURIComponent(url)}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { html?: string; author_name?: string };
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(j.html ?? "")?.[1] ?? "";
    const text = p
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
    return text ? { text, author: j.author_name ?? null } : null;
  } catch {
    return null;
  }
}

async function readX(url: string): Promise<SharedContent | null> {
  const id = xStatusId(url);
  if (!id) return null;
  try {
    const post = await xReadPost(id);
    if (post && post.text) {
      const quoted = post.quoted ? `\n\nQuoting${post.quoted.author ? ` @${post.quoted.author}` : ""}: ${post.quoted.text}` : "";
      return {
        kind: "x",
        title: firstLine(post.text),
        byline: post.author ? `@${post.author.username} on X` : null,
        text: clip(post.text + quoted),
        images: post.media.filter((m) => m.type === "photo").map((m) => m.url),
        videos: post.media.filter((m) => m.type === "video").map((m) => m.url),
        linkUrl: null,
        via: "x-api",
      };
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "x read failed, trying the embed");
  }
  const o = await xOembedText(url);
  if (!o) return null;
  return { kind: "x", title: firstLine(o.text), byline: o.author ? `${o.author} on X` : null, text: clip(o.text), images: [], videos: [], linkUrl: null, via: "x-embed" };
}

async function readRedditShare(url: string): Promise<SharedContent | null> {
  const r = await readReddit(doFetch, url);
  if (!r) return null;
  let text = r.text;
  if (r.linkUrl) {
    const page = await fetchReadable(doFetch, r.linkUrl, 3000).catch(() => null);
    if (page?.text) text += `\n\nThe linked page (${r.linkUrl}):\n${page.title}\n${page.text}`;
  }
  if (r.topComments.length) text += `\n\nTop comments:\n${r.topComments.map((c) => `- ${c}`).join("\n")}`;
  return {
    kind: "reddit",
    title: r.title,
    byline: r.subreddit ? `r/${r.subreddit}` : null,
    text: clip(text || r.title),
    images: r.images,
    videos: r.video ? [r.video] : [],
    linkUrl: r.linkUrl,
    via: "reddit-json",
  };
}

async function readInstagramShare(url: string): Promise<SharedContent | null> {
  const code = instagramShortcode(url);
  if (!code) return null;
  const p = await readInstagram(doFetch, code, { reel: /instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:reel|reels|tv)\//i.test(url) });
  if (!p) return null;
  return {
    kind: "instagram",
    title: firstLine(p.caption) || (p.username ? `A post by @${p.username}` : "An Instagram post"),
    byline: p.username ? `@${p.username} on Instagram` : null,
    text: clip(p.caption),
    images: p.images,
    videos: p.videos,
    linkUrl: null,
    via: `instagram-${p.via}`,
    videoMissing: p.isVideo && p.videos.length === 0,
  };
}

async function readWeb(url: string): Promise<SharedContent | null> {
  const page = await fetchReadable(doFetch, url, MAX_CONTENT);
  if (!page) return null;
  const text = page.text || page.excerpt;
  return {
    kind: "web",
    title: page.title || firstLine(text) || url,
    byline: null,
    text: clip(text),
    // A short page (often a video or app page) gets its preview picture looked at too.
    images: page.image && text.length < 600 ? [page.image] : [],
    videos: [],
    linkUrl: null,
    via: "page",
  };
}

/** Read whatever sits behind a shared link. Returns null when nothing could be read. */
export async function readSharedLink(url: string, opts: { readInstagram: boolean }): Promise<SharedContent | null> {
  const kind = shareKind(url);
  if (kind === "x") return readX(url);
  if (kind === "reddit") return readRedditShare(url);
  if (kind === "instagram") return opts.readInstagram ? readInstagramShare(url) : null;
  return readWeb(url);
}

/** Download the post's pictures and video and have them described. Null when there is nothing to look at. */
export async function describeShared(c: SharedContent): Promise<string | null> {
  if (!canDescribeMedia() || (c.images.length === 0 && c.videos.length === 0)) return null;
  const ua = c.kind === "instagram" ? BROWSER_UA : undefined;
  const media: MediaInput[] = [];
  if (c.videos[0]) {
    const v = await downloadMedia(doFetch, c.videos[0], "video", ua);
    if (v) media.push(v);
  }
  // With a video, its frames already show the content; still add a cover picture when the video was too big.
  const imageCount = media.length ? 1 : MAX_IMAGES;
  for (const u of c.images.slice(0, imageCount)) {
    const img = await downloadMedia(doFetch, u, "image", ua);
    if (img) media.push(img);
  }
  if (!media.length) return null;
  const context = c.text ? `\n\nThe post's own text, for context only: ${c.text.slice(0, 1500)}` : "";
  return describeMedia(MEDIA_PROMPT + context, media, { maxTokens: 1500 });
}

/**
 * The owner shared something to Postroom from their phone. Make a post right away (so the app can open it) and read the
 * shared content in the background. Sharing the same link twice within 15 minutes opens the first post again.
 */
export async function createSharedPost(input: ShareInput): Promise<{ postId: number; reused: boolean }> {
  const share = parseShare(input);
  if (!share.url && !share.note) throw new Error("nothing was shared");
  const db = getDb();
  const seed = [share.note, share.url].filter(Boolean).join("\n").slice(0, 4000);

  if (share.url) {
    const recent = await db
      .select({ id: schema.posts.id, seed: schema.posts.seed })
      .from(schema.posts)
      .where(and(gte(schema.posts.createdAt, new Date(Date.now() - 15 * 60_000)), eq(schema.posts.kind, "article")));
    const same = recent.find((p) => (p.seed ?? "").split("\n").includes(share.url!));
    if (same) return { postId: same.id, reused: true };
  }

  const [post] = await db
    .insert(schema.posts)
    .values({ storyId: null, seed, kind: "article", status: "drafting", title: "" })
    .returning({ id: schema.posts.id });
  const postId = post!.id;
  await planRun(postId, [READ_STEP]);
  if (share.url) {
    await enqueue(JOBS.readShared, { postId });
  } else {
    // Only words came in (a shared note or quote): that is the idea itself, so go straight to research.
    await finishStep(postId, READ_STEP, "Using the text you shared");
    await enqueue(JOBS.researchStory, { postId });
  }
  await recordEvent({ actor: "web", type: "post.shared", entity: "post", entityId: postId, data: { kind: share.kind, hasNote: Boolean(share.note) } });
  return { postId, reused: false };
}

function sharedSeedParts(seed: string): { url: string | null; note: string } {
  const lines = seed.split("\n");
  const last = lines[lines.length - 1]?.trim() ?? "";
  if (/^https?:\/\//i.test(last)) return { url: last, note: lines.slice(0, -1).join("\n").trim() };
  return { url: null, note: seed.trim() };
}

/** Put what was read together as the story research works from. */
export function storyText(c: SharedContent, mediaNotes: string | null, note: string): string {
  const parts = [];
  if (c.byline) parts.push(`Shared from ${c.byline}.`);
  if (c.text) parts.push(c.text);
  if (mediaNotes) parts.push(`What the ${c.videos.length ? "video" : c.images.length > 1 ? "pictures" : "picture"} shows:\n${mediaNotes}`);
  if (note) parts.push(`Note when sharing: ${note}`);
  return clip(parts.join("\n\n"), MAX_CONTENT + 3000);
}

/** The share job: read the link, look at its media, save it as the post's story, then hand over to research. */
export async function readSharedPost(postId: number): Promise<void> {
  try {
    await readSharedPostInner(postId);
  } catch (err) {
    if (await markRetrying(postId, "share", err)) throw err;
    await failActiveSteps(postId, err instanceof Error ? err.message : String(err));
    await setPostFailed(postId, "share", err);
    throw err;
  }
}

async function readSharedPostInner(postId: number): Promise<void> {
  const db = getDb();
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new Error(`post ${postId} not found`);
  const { url, note } = sharedSeedParts(post.seed ?? "");
  if (!url) {
    await enqueue(JOBS.researchStory, { postId });
    return;
  }
  const settings = await getSettings();
  await startStep(postId, READ_STEP);

  let content: SharedContent | null = null;
  try {
    content = await readSharedLink(url, { readInstagram: settings.writing.readInstagram });
  } catch (err) {
    logger.warn({ postId, err: err instanceof Error ? err.message : String(err) }, "reading the shared link failed");
  }

  let mediaNotes: string | null = null;
  if (content) {
    try {
      mediaNotes = await describeShared(content);
    } catch (err) {
      logger.warn({ postId, err: err instanceof Error ? err.message : String(err) }, "describing shared media failed");
      await recordEvent({ type: "share.media_failed", entity: "post", entityId: postId, level: "warn", data: { error: String(err instanceof Error ? err.message : err).slice(0, 300) } });
    }
  }

  if (!content && !note) {
    const kind = shareKind(url);
    const why =
      kind === "instagram" && !settings.writing.readInstagram
        ? "Reading Instagram posts is off in Settings, and nothing else came with the link"
        : `Couldn't read that ${kind === "web" ? "page" : `${kind === "x" ? "X" : kind === "reddit" ? "Reddit" : "Instagram"} post`}, and no text came with the link`;
    await failStep(postId, READ_STEP, why);
    await setPostFailed(postId, "share", new Error(why));
    await pushPostStopped(postId, why);
    return;
  }

  const kind = content?.kind ?? shareKind(url);
  const title = content?.title || firstLine(note) || url;
  const summary = content ? storyText(content, mediaNotes, note) : `Note when sharing: ${note}`;
  const image = content ? [...content.images].map(usableImage).find(Boolean) ?? null : null;
  const canonicalUrl = canonicalizeUrl(url);

  const [known] = await db.select({ storyId: schema.items.storyId }).from(schema.items).where(eq(schema.items.canonicalUrl, canonicalUrl));
  let storyId = known?.storyId ?? null;
  if (storyId) {
    // Already in the feed: keep its story, but give it what was just read (often more than the feed had).
    await db
      .update(schema.stories)
      .set({ status: "picked", pickedAt: new Date(), summary, ...(image ? { imageUrl: image, imageCheckedAt: new Date() } : {}) })
      .where(eq(schema.stories.id, storyId));
  } else {
    const [story] = await db
      .insert(schema.stories)
      .values({ title, summary, status: "picked", pickedAt: new Date(), imageUrl: image, imageCheckedAt: new Date() })
      .returning({ id: schema.stories.id });
    storyId = story!.id;
    await db
      .insert(schema.items)
      .values({ url, canonicalUrl, title, summary: summary.slice(0, 1500), storyId, publishedAt: new Date(), raw: { shared: true, kind, via: content?.via ?? "note", ...(image ? { image } : {}) } })
      .onConflictDoUpdate({ target: schema.items.canonicalUrl, set: { storyId } });
  }
  if (content?.linkUrl) {
    const linkCanonical = canonicalizeUrl(content.linkUrl);
    await db
      .insert(schema.items)
      .values({ url: content.linkUrl, canonicalUrl: linkCanonical, title, summary: "", storyId, publishedAt: new Date(), raw: { shared: true, kind: "web", via: "reddit-link" } })
      .onConflictDoNothing();
  }
  await db.update(schema.posts).set({ storyId, title, updatedAt: new Date() }).where(eq(schema.posts.id, postId));

  const what = content
    ? [content.byline ?? "Page read", mediaNotes ? (content.videos.length ? "video watched" : content.videoMissing ? "only the cover picture, the video couldn't be read" : "pictures looked at") : null].filter(Boolean).join(", ")
    : "Couldn't open the link, using your note";
  await finishStep(postId, READ_STEP, what);
  await recordEvent({ type: "share.read", entity: "post", entityId: postId, data: { kind, via: content?.via ?? "note", media: Boolean(mediaNotes), video: Boolean(content?.videos.length), videoMissing: Boolean(content?.videoMissing), storyId } });
  await enqueue(JOBS.researchStory, { postId });
}

/** Read a link without making anything, to check what Postroom would see. */
export async function previewShare(input: ShareInput): Promise<{ kind: ShareKind | null; read: SharedContent | null; media: string | null }> {
  const share = parseShare(input);
  if (!share.url) return { kind: null, read: null, media: null };
  const settings = await getSettings();
  const read = await readSharedLink(share.url, { readInstagram: settings.writing.readInstagram });
  const media = read ? await describeShared(read).catch(() => null) : null;
  return { kind: share.kind, read, media };
}
