import { getJson } from "./http.js";
import { parseDate, plainText } from "./text.js";
import { cfgNumber, cfgString, cfgStrings, type Adapter, type RawItem } from "./types.js";

type AlgoliaHit = {
  objectID?: string;
  title?: string | null;
  url?: string | null;
  author?: string;
  points?: number | null;
  num_comments?: number | null;
  created_at?: string;
  created_at_i?: number;
  story_text?: string | null;
};
type AlgoliaResponse = { hits?: AlgoliaHit[] };

const BASE = "https://hn.algolia.com/api/v1";

export function hnFrontPageUrl(hits = 30): string {
  return `${BASE}/search?tags=front_page&hitsPerPage=${hits}`;
}

export function hnKeywordUrl(keyword: string, sinceEpochSec: number, minPoints: number, hits = 20): string {
  const filters = `created_at_i>${sinceEpochSec},points>=${minPoints}`;
  return `${BASE}/search?query=${encodeURIComponent(keyword)}&tags=story&numericFilters=${encodeURIComponent(filters)}&hitsPerPage=${hits}`;
}

/** Parse Algolia hits. Ask HN and similar text posts link to the HN thread. */
export function parseHnHits(json: AlgoliaResponse, minPoints = 0): RawItem[] {
  const out: RawItem[] = [];
  for (const h of json.hits ?? []) {
    if (!h.title || !h.objectID) continue;
    const points = h.points ?? 0;
    if (points < minPoints) continue;
    const discussion = `https://news.ycombinator.com/item?id=${h.objectID}`;
    out.push({
      url: h.url || discussion,
      title: plainText(h.title, 300),
      summary: plainText(h.story_text, 1500),
      author: h.author ?? null,
      publishedAt: parseDate(h.created_at ?? h.created_at_i),
      sourceScore: points,
      raw: { hnId: h.objectID, discussion, numComments: h.num_comments ?? 0 },
    });
  }
  return out;
}

/**
 * config.mode "front_page" (default when no keywords) or config.keywords: string[] for keyword search
 * over the last 3 days. config.minPoints filters weak stories.
 */
export const hnAdapter: Adapter = async (source, ctx) => {
  const minPoints = cfgNumber(source, "minPoints") ?? 0;
  const keywords = cfgStrings(source, "keywords");
  const mode = cfgString(source, "mode") ?? (keywords ? "keywords" : "front_page");
  if (mode === "front_page" || !keywords) {
    return parseHnHits(await getJson<AlgoliaResponse>(ctx.fetch, hnFrontPageUrl()), minPoints);
  }
  const since = Math.floor(ctx.now.getTime() / 1000) - 3 * 86400;
  const out: RawItem[] = [];
  for (const kw of keywords.slice(0, 8)) {
    out.push(...parseHnHits(await getJson<AlgoliaResponse>(ctx.fetch, hnKeywordUrl(kw, since, minPoints)), minPoints));
  }
  return out;
};
