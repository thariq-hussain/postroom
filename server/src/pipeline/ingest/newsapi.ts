import { getSecret } from "../../lib/accounts.js";
import { getSettings } from "../../lib/settings.js";
import { getJson } from "./http.js";
import { parseDate, plainText } from "./text.js";
import { cfgString, SkipSourceError, type Adapter, type RawItem } from "./types.js";

type NewsApiResponse = {
  status?: string;
  message?: string;
  articles?: {
    source?: { id?: string | null; name?: string };
    author?: string | null;
    title?: string | null;
    description?: string | null;
    url?: string | null;
    publishedAt?: string | null;
    content?: string | null;
    urlToImage?: string | null;
  }[];
};

export function parseNewsApi(json: NewsApiResponse): RawItem[] {
  if (json.status && json.status !== "ok") throw new Error(`NewsAPI: ${json.message ?? json.status}`);
  const out: RawItem[] = [];
  for (const a of json.articles ?? []) {
    if (!a.url || !a.title || a.title === "[Removed]") continue;
    out.push({
      url: a.url,
      title: plainText(a.title, 300),
      // NewsAPI's `content` ends with "[+123 chars]"; drop that marker.
      summary: plainText(a.description || (a.content ?? "").replace(/\[\+\d+ chars\]$/, ""), 1500),
      author: a.author ?? null,
      publishedAt: parseDate(a.publishedAt),
      sourceScore: null,
      raw: { outlet: a.source?.name ?? null, image: a.urlToImage && /^https:\/\//i.test(a.urlToImage) ? a.urlToImage : null },
    });
  }
  return out;
}

/** Build a query from the profile's topic keywords when the source has no config.query. */
export async function defaultNewsQuery(): Promise<string> {
  const s = await getSettings();
  const kws = s.profile.topics
    .filter((t) => t.weight >= 0.7)
    .flatMap((t) => t.keywords)
    .filter((k) => k.length > 2)
    .slice(0, 12);
  return kws.map((k) => (k.includes(" ") ? `"${k}"` : k)).join(" OR ");
}

export const newsapiAdapter: Adapter = async (source, ctx) => {
  const secret = await getSecret("newsapi");
  const key = typeof secret?.apiKey === "string" ? secret.apiKey : undefined;
  if (!key) throw new SkipSourceError("no NewsAPI key");
  const q = cfgString(source, "query") ?? (await defaultNewsQuery());
  const from = new Date(ctx.now.getTime() - 3 * 86400_000).toISOString().slice(0, 10);
  const base = source.url.startsWith("https://newsapi.org/") ? source.url.split("?")[0] : "https://newsapi.org/v2/everything";
  const url = `${base}?q=${encodeURIComponent(q)}&from=${from}&language=en&sortBy=popularity&pageSize=40`;
  // Key goes in a header, never in the URL, so it can't leak into logs or error messages.
  return parseNewsApi(await getJson<NewsApiResponse>(ctx.fetch, url, { "X-Api-Key": key }));
};
