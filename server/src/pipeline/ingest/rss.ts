import Parser from "rss-parser";
import { getText } from "./http.js";
import { parseDate, plainText } from "./text.js";
import type { Adapter, RawItem } from "./types.js";

type MediaTag = { $?: { url?: string; medium?: string; type?: string } };
type FeedItem = Parser.Item & {
  author?: string;
  id?: string;
  "content:encoded"?: string;
  mediaContent?: MediaTag[];
  mediaThumbnail?: MediaTag | MediaTag[];
};

const parser = new Parser<Record<string, unknown>, FeedItem>({
  customFields: {
    item: ["author", "id", "content:encoded", ["media:content", "mediaContent", { keepArray: true }], ["media:thumbnail", "mediaThumbnail"]],
  },
});

const httpsUrl = (u: unknown): string | null => (typeof u === "string" && /^https:\/\/\S+$/i.test(u.trim()) ? u.trim() : null);

/** The item's picture: an image enclosure, media:content or media:thumbnail, else the first <img> in its HTML. */
export function feedItemImage(it: FeedItem): string | null {
  if (it.enclosure?.url && (!it.enclosure.type || /^image\//i.test(it.enclosure.type))) {
    const u = httpsUrl(it.enclosure.url);
    if (u && (it.enclosure.type || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(u))) return u;
  }
  for (const m of it.mediaContent ?? []) {
    const a = m?.$;
    if (a && (a.medium === "image" || /^image\//i.test(a.type ?? "") || (!a.medium && !a.type && /\.(jpe?g|png|webp)(\?|$)/i.test(a.url ?? "")))) {
      const u = httpsUrl(a.url);
      if (u) return u;
    }
  }
  const thumbs = Array.isArray(it.mediaThumbnail) ? it.mediaThumbnail : it.mediaThumbnail ? [it.mediaThumbnail] : [];
  for (const t of thumbs) {
    const u = httpsUrl(t?.$?.url);
    if (u) return u;
  }
  const html = it["content:encoded"] ?? it.content ?? "";
  const m = /<img\b[^>]*\bsrc=["'](https:\/\/[^"']+)["']/i.exec(html);
  return m ? m[1]!.replace(/&amp;/g, "&") : null;
}

/** Parse RSS or Atom XML into RawItems. Exported for tests. */
export async function parseFeed(xml: string): Promise<RawItem[]> {
  const feed = await parser.parseString(xml);
  const out: RawItem[] = [];
  for (const it of feed.items ?? []) {
    const url = (it.link ?? (typeof it.guid === "string" && /^https?:/.test(it.guid) ? it.guid : "")).trim();
    const title = plainText(it.title, 300);
    if (!url || !title) continue;
    const summary = plainText(it.contentSnippet || it.summary || it["content:encoded"] || it.content, 1500);
    out.push({
      url,
      title,
      summary,
      author: it.creator ?? (typeof it.author === "string" ? it.author : null),
      publishedAt: parseDate(it.isoDate ?? it.pubDate),
      sourceScore: null,
      raw: { feedTitle: feed.title ?? null, categories: it.categories ?? [], image: feedItemImage(it) },
    });
  }
  return out;
}

export const rssAdapter: Adapter = async (source, ctx) => {
  const xml = await getText(ctx.fetch, source.url, { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5" });
  return parseFeed(xml);
};
