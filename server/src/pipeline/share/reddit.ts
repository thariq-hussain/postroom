import { getJson, httpGet } from "../ingest/http.js";
import { redditImage } from "../ingest/reddit.js";
import type { FetchFn } from "../ingest/types.js";

export type RedditPost = {
  id: string;
  title: string;
  subreddit: string | null;
  author: string | null;
  text: string;
  /** The page a link post points to (not Reddit itself). */
  linkUrl: string | null;
  images: string[];
  /** Reddit's video file (picture only; Reddit keeps the sound in a separate file). */
  video: string | null;
  topComments: string[];
};

type Listing = { data?: { children?: { data?: Record<string, unknown> }[] } };

/** The post id from /comments/{id}/ or redd.it/{id}. */
export function redditPostId(url: string): string | null {
  const m = /\/comments\/([a-z0-9]{4,12})/i.exec(url) ?? /redd\.it\/([a-z0-9]{4,12})/i.exec(url);
  return m ? m[1]!.toLowerCase() : null;
}

/** Parse /comments/{id}.json. Exported for tests. */
export function parseRedditThread(json: unknown): RedditPost | null {
  if (!Array.isArray(json)) return null;
  const d = (json[0] as Listing)?.data?.children?.[0]?.data;
  if (!d || typeof d.id !== "string" || typeof d.title !== "string") return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const images: string[] = [];
  const meta = d.media_metadata as Record<string, { s?: { u?: string } }> | undefined;
  const order = (d.gallery_data as { items?: { media_id?: string }[] } | undefined)?.items ?? [];
  for (const it of order) {
    const u = meta?.[it.media_id ?? ""]?.s?.u?.replace(/&amp;/g, "&");
    if (u && /^https:\/\//.test(u)) images.push(u);
  }
  const direct = str(d.url_overridden_by_dest) || str(d.url);
  if (!images.length && /^https:\/\/i\.redd\.it\//.test(direct)) images.push(direct);
  if (!images.length) {
    const p = redditImage(d as never);
    if (p) images.push(p);
  }
  const rv = (d.secure_media as { reddit_video?: { fallback_url?: string } } | null)?.reddit_video?.fallback_url ?? null;
  const external = direct && !/^https?:\/\/([a-z0-9-]+\.)*(reddit\.com|redd\.it)\//i.test(direct) ? direct : null;
  const comments: string[] = [];
  for (const c of (json[1] as Listing)?.data?.children ?? []) {
    const body = str(c.data?.body).trim();
    if (body && body !== "[deleted]" && body !== "[removed]" && !c.data?.stickied) comments.push(body.slice(0, 600));
    if (comments.length >= 4) break;
  }
  return {
    id: d.id,
    title: d.title,
    subreddit: str(d.subreddit) || null,
    author: str(d.author) || null,
    text: str(d.selftext).slice(0, 5000),
    linkUrl: external,
    images: images.slice(0, 6),
    video: rv && /^https:\/\//.test(rv) ? rv.split("?")[0]! : null,
    topComments: comments,
  };
}

/** Resolve share links (reddit.com/r/x/s/abc) to the post, then read it with its top comments. */
export async function readReddit(fetchFn: FetchFn, url: string): Promise<RedditPost | null> {
  let id = redditPostId(url);
  if (!id) {
    try {
      const res = await httpGet(fetchFn, url, { Accept: "text/html" });
      id = redditPostId(res.url || "");
      await res.body?.cancel().catch(() => undefined);
    } catch {
      id = null;
    }
  }
  if (!id) return null;
  try {
    const json = await getJson(fetchFn, `https://www.reddit.com/comments/${id}.json?raw_json=1&limit=6&sort=top`);
    return parseRedditThread(json);
  } catch {
    return null;
  }
}
