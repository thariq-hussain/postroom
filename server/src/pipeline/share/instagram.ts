import { parseHTML } from "linkedom";
import { httpGet } from "../ingest/http.js";
import type { FetchFn } from "../ingest/types.js";

/**
 * Reads a public Instagram post the owner shared, without signing in to anything.
 *
 * Instagram's official APIs can't do this: oEmbed returns only embed HTML since November 2025 (no caption, no
 * thumbnail), and Business Discovery needs Facebook Login, the owner's username and a business account. So
 * Postroom reads the public embed page Instagram serves for every public post (/p/{code}/embed/captioned/),
 * which carries the caption, the pictures and, for most Reels, the video file, and falls back to the post
 * page's preview tags. When Instagram turns the server away, the same pages are read through Jina's reader
 * (r.jina.ai, free without a key at up to 20 reads a minute), which fetches them from Jina's own servers.
 * Nothing is signed in, so no account is involved, but this is automated reading of
 * Instagram's pages, which Instagram's terms don't allow without permission, and it can stop working whenever
 * Instagram changes those pages. settings.writing.readInstagram turns it off.
 */

export type InstagramPost = {
  shortcode: string;
  username: string | null;
  caption: string;
  images: string[];
  videos: string[];
  isVideo: boolean;
  /** Which page gave the answer, for the activity log. */
  via: "embed" | "page" | "jina-embed" | "jina-page";
};

export const BROWSER_UA = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const decode = (s: string): string => {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return s;
  }
};

const httpsOnly = (u: unknown): u is string => typeof u === "string" && /^https:\/\//i.test(u);

/** Walk any JSON Instagram embedded and collect the media and caption fields it uses for posts. */
function walk(v: unknown, out: { images: string[]; videos: string[]; caption: string; username: string | null; isVideo: boolean }, depth = 0): void {
  if (!v || typeof v !== "object" || depth > 14) return;
  if (Array.isArray(v)) {
    for (const x of v) walk(x, out, depth + 1);
    return;
  }
  const o = v as Record<string, unknown>;
  if (httpsOnly(o.video_url) && !out.videos.includes(o.video_url)) out.videos.push(o.video_url);
  if (o.is_video === true) out.isVideo = true;
  if (httpsOnly(o.display_url) && !out.images.includes(o.display_url)) out.images.push(o.display_url);
  const capEdges = (o.edge_media_to_caption as { edges?: { node?: { text?: string } }[] } | undefined)?.edges;
  const cap = capEdges?.[0]?.node?.text ?? (typeof (o.caption as { text?: unknown })?.text === "string" ? (o.caption as { text: string }).text : undefined);
  if (typeof cap === "string" && cap.length > out.caption.length) out.caption = cap;
  const owner = o.owner as { username?: unknown } | undefined;
  if (!out.username && typeof owner?.username === "string") out.username = owner.username;
  for (const [k, x] of Object.entries(o)) if (k !== "display_resources" && k !== "thumbnail_resources") walk(x, out, depth + 1);
}

/** Parse the /embed/captioned/ page. Exported for tests. */
export function parseInstagramEmbed(html: string, shortcode: string): InstagramPost | null {
  const out = { images: [] as string[], videos: [] as string[], caption: "", username: null as string | null, isVideo: false };

  // The page keeps the post's data as a JSON string inside a script ("contextJSON":"{...}").
  const ctx = /"contextJSON"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(html);
  if (ctx) {
    try {
      walk(JSON.parse(decode(ctx[1]!)), out);
    } catch {
      /* fall through to the loose scan */
    }
  }
  // Loose scan for the same fields anywhere else the page embeds them.
  for (const m of html.matchAll(/"video_url"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    const u = decode(decode(m[1]!));
    if (httpsOnly(u) && !out.videos.includes(u)) out.videos.push(u);
  }

  const { document } = parseHTML(html);
  const capEl = document.querySelector(".Caption");
  if (capEl) {
    for (const el of capEl.querySelectorAll(".CaptionUsername, .CaptionComments")) el.remove();
    const text = (capEl.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length > out.caption.length) out.caption = text;
  }
  out.username ??= ((document.querySelector(".UsernameText") ?? document.querySelector(".CaptionUsername"))?.textContent ?? "").trim() || null;
  for (const img of document.querySelectorAll("img.EmbeddedMediaImage")) {
    const src = (img.getAttribute("src") ?? "").replace(/&amp;/g, "&");
    if (httpsOnly(src) && !out.images.includes(src)) out.images.push(src);
  }
  if (document.querySelector(".VideoContainer, video")) out.isVideo = true;
  // A page rendered in a browser (Jina's reader) can carry the file on the video element itself.
  for (const v of document.querySelectorAll("video, video source")) {
    const src = (v.getAttribute("src") ?? "").replace(/&amp;/g, "&");
    if (httpsOnly(src) && !out.videos.includes(src)) out.videos.push(src);
  }

  if (!out.caption && out.images.length === 0 && out.videos.length === 0) return null;
  return { shortcode, username: out.username, caption: out.caption, images: out.images.slice(0, 10), videos: out.videos.slice(0, 2), isVideo: out.isVideo || out.videos.length > 0, via: "embed" };
}

/** Parse the post page's preview tags (og:description is 'N likes, M comments - user on date: "caption"'). */
export function parseInstagramPage(html: string, shortcode: string): InstagramPost | null {
  const { document } = parseHTML(html);
  const meta = (p: string) => document.querySelector(`meta[property="${p}"]`)?.getAttribute("content") ?? document.querySelector(`meta[name="${p}"]`)?.getAttribute("content") ?? "";
  const desc = meta("og:description") || meta("description");
  const image = meta("og:image");
  const video = meta("og:video") || meta("og:video:secure_url");
  if (!desc && !image) return null;
  let caption = desc;
  let username: string | null = null;
  const m = /^[^-]*-\s*([A-Za-z0-9_.]+)\s+on\s+[^:]+:\s*"([\s\S]*)"\s*\.?$/.exec(desc);
  if (m) {
    username = m[1]!;
    caption = m[2]!;
  }
  return {
    shortcode,
    username,
    caption: caption.trim(),
    images: httpsOnly(image) ? [image] : [],
    videos: httpsOnly(video) ? [video] : [],
    isVideo: httpsOnly(video) || /\/reel\//.test(meta("og:url")),
    via: "page",
  };
}

type Attempt = { via: InstagramPost["via"]; url: string; parse: typeof parseInstagramEmbed; jina: boolean };

/** Merge what two reads found, keeping the longer caption and whichever has the media. */
function merge(a: InstagramPost | null, b: InstagramPost | null): InstagramPost | null {
  if (!a) return b;
  if (!b) return a;
  return {
    ...a,
    caption: a.caption.length >= b.caption.length ? a.caption : b.caption,
    username: a.username ?? b.username,
    images: a.images.length ? a.images : b.images,
    videos: a.videos.length ? a.videos : b.videos,
    isVideo: a.isVideo || b.isVideo,
  };
}

/** Enough to write from: a caption or a picture, and the video file when it is a Reel. */
const complete = (p: InstagramPost | null): boolean => Boolean(p && (p.caption || p.images.length) && !(p.isVideo && p.videos.length === 0));

/**
 * Embed page first, then the post page, each fetched straight from the server and then through Jina's reader
 * (r.jina.ai, which loads the page in its own browser from its own servers) when Instagram turns the server away
 * or leaves out the video. Stops at the first read that is complete. Returns null when nothing gives anything
 * (private post, removed, blocked everywhere).
 */
export async function readInstagram(
  fetchFn: FetchFn,
  shortcode: string,
  opts: { jina?: boolean; reel?: boolean } = {},
): Promise<InstagramPost | null> {
  const headers = { "User-Agent": BROWSER_UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" };
  const code = encodeURIComponent(shortcode);
  const embedUrl = `https://www.instagram.com/p/${code}/embed/captioned/`;
  const reelEmbedUrl = `https://www.instagram.com/reel/${code}/embed/captioned/`;
  const pageUrl = `https://www.instagram.com/p/${code}/`;
  const attempts: Attempt[] = [
    { via: "embed", url: embedUrl, parse: parseInstagramEmbed, jina: false },
    { via: "page", url: pageUrl, parse: parseInstagramPage, jina: false },
  ];
  if (opts.jina !== false) {
    attempts.push(
      { via: "jina-embed", url: embedUrl, parse: parseInstagramEmbed, jina: true },
      { via: "jina-page", url: pageUrl, parse: parseInstagramPage, jina: true },
    );
    // A Reel's own embed page sometimes carries the video when the /p/ one only has the cover picture.
    if (opts.reel) attempts.push({ via: "jina-embed", url: reelEmbedUrl, parse: parseInstagramEmbed, jina: true });
  }
  // A shared /reel/ link is a video even when a page only shows its cover picture, so keep looking for the file.
  let best: InstagramPost | null = null;
  const seed = (p: InstagramPost | null): InstagramPost | null => (p && opts.reel ? { ...p, isVideo: true } : p);
  for (const a of attempts) {
    let found: InstagramPost | null = null;
    try {
      const res = a.jina
        ? await httpGet(fetchFn, `https://r.jina.ai/${a.url}`, { Accept: "text/html", "X-Return-Format": "html", "X-Timeout": "30" }, 45_000)
        : await httpGet(fetchFn, a.url, headers);
      found = a.parse((await res.text()).slice(0, 3_000_000), shortcode);
    } catch {
      found = null;
    }
    if (found) found = seed({ ...found, via: a.via });
    best = best ? merge(best, found) : found;
    if (complete(best)) return best;
  }
  return best;
}
