import { getJson } from "./http.js";
import { parseDate, plainText } from "./text.js";
import { cfgNumber, cfgString, type Adapter, type RawItem, type SourceRow } from "./types.js";

type RedditListing = {
  data?: {
    children?: {
      data?: {
        id?: string;
        title?: string;
        url?: string;
        url_overridden_by_dest?: string;
        permalink?: string;
        selftext?: string;
        author?: string;
        score?: number;
        num_comments?: number;
        created_utc?: number;
        stickied?: boolean;
        over_18?: boolean;
        is_self?: boolean;
        domain?: string;
        link_flair_text?: string | null;
        subreddit?: string;
        thumbnail?: string;
        preview?: { images?: { source?: { url?: string } }[] };
      };
    }[];
  };
};

/** Subreddit from config.subreddit or from a URL like https://www.reddit.com/r/LocalLLaMA/. */
export function subredditOf(source: Pick<SourceRow, "url" | "config">): string {
  const fromCfg = cfgString(source as SourceRow, "subreddit");
  if (fromCfg) return fromCfg.replace(/^\/?r\//, "");
  const m = source.url.match(/\/r\/([A-Za-z0-9_]+)/);
  if (m?.[1]) return m[1];
  if (/^[A-Za-z0-9_]+$/.test(source.url.trim())) return source.url.trim();
  throw new Error("reddit source needs a /r/<name> URL or config.subreddit");
}

export function redditTopUrl(sub: string, limit = 25): string {
  return `https://www.reddit.com/r/${encodeURIComponent(sub)}/top.json?t=day&limit=${limit}`;
}

/** Parse Reddit listing JSON. Link posts keep the linked article URL; self posts use the permalink. */
export function parseRedditListing(json: RedditListing, minScore = 0): RawItem[] {
  const out: RawItem[] = [];
  for (const child of json.data?.children ?? []) {
    const d = child.data;
    if (!d?.title || d.stickied || d.over_18) continue;
    const score = typeof d.score === "number" ? d.score : 0;
    if (score < minScore) continue;
    const permalink = d.permalink ? `https://www.reddit.com${d.permalink}` : undefined;
    const linked = d.url_overridden_by_dest ?? d.url;
    const isSelf = d.is_self || !linked || /(^|\.)reddit\.com$|^redd\.it$|^i\.redd\.it$|^v\.redd\.it$/.test(d.domain ?? "");
    const url = isSelf ? permalink : linked;
    if (!url) continue;
    out.push({
      url,
      title: plainText(d.title, 300),
      summary: plainText(d.selftext, 1500),
      author: d.author ?? null,
      publishedAt: parseDate(d.created_utc),
      sourceScore: score,
      raw: { permalink, numComments: d.num_comments ?? 0, flair: d.link_flair_text ?? null, subreddit: d.subreddit ?? null, image: redditImage(d) },
    });
  }
  return out;
}

/** The post's preview picture (Reddit escapes & in it), else its thumbnail when that is a real https URL. */
export function redditImage(d: { preview?: { images?: { source?: { url?: string } }[] }; thumbnail?: string }): string | null {
  const src = d.preview?.images?.[0]?.source?.url?.replace(/&amp;/g, "&");
  if (src && /^https:\/\//i.test(src)) return src;
  return d.thumbnail && /^https:\/\//i.test(d.thumbnail) ? d.thumbnail : null;
}

export const redditAdapter: Adapter = async (source, ctx) => {
  const sub = subredditOf(source);
  const json = await getJson<RedditListing>(ctx.fetch, redditTopUrl(sub, cfgNumber(source, "limit") ?? 25));
  return parseRedditListing(json, cfgNumber(source, "minScore") ?? 0);
};
