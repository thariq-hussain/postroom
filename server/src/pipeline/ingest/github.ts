import { getSecret } from "../../lib/accounts.js";
import { getJson } from "./http.js";
import { parseDate, plainText } from "./text.js";
import { cfgNumber, cfgStrings, type Adapter, type RawItem } from "./types.js";

type GithubSearch = {
  items?: {
    full_name?: string;
    html_url?: string;
    description?: string | null;
    stargazers_count?: number;
    forks_count?: number;
    language?: string | null;
    topics?: string[];
    created_at?: string;
    pushed_at?: string;
    owner?: { login?: string };
  }[];
};

export const DEFAULT_GITHUB_TOPICS = ["llm", "ai-agents", "self-hosted", "mcp"];

export function githubSearchUrl(topic: string, createdSince: string, perPage = 20): string {
  const q = `created:>${createdSince} topic:${topic}`;
  return `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${perPage}`;
}

export function parseGithubSearch(json: GithubSearch, minStars = 0): RawItem[] {
  const out: RawItem[] = [];
  for (const r of json.items ?? []) {
    if (!r.html_url || !r.full_name) continue;
    const stars = r.stargazers_count ?? 0;
    if (stars < minStars) continue;
    const lang = r.language ? ` Language: ${r.language}.` : "";
    const topics = r.topics?.length ? ` Topics: ${r.topics.slice(0, 8).join(", ")}.` : "";
    out.push({
      url: r.html_url,
      title: `${r.full_name}: ${plainText(r.description, 200) || "new repository"}`,
      summary: plainText(`${r.description ?? ""}${lang}${topics} ${stars} stars.`, 1500),
      author: r.owner?.login ?? null,
      // Last push, so a repo made 6 days ago that is still active counts as fresh.
      publishedAt: parseDate(r.pushed_at ?? r.created_at),
      sourceScore: stars,
      // GitHub draws a social card for every public repo at this address.
      raw: { image: r.full_name ? `https://opengraph.githubassets.com/1/${r.full_name}` : null, repo: r.full_name, createdAt: r.created_at ?? null, topics: r.topics ?? [], forks: r.forks_count ?? 0 },
    });
  }
  return out;
}

/** Trending-ish: repos created in the last config.days (default 7) per topic, sorted by stars. */
export const githubAdapter: Adapter = async (source, ctx) => {
  const topics = cfgStrings(source, "topics") ?? DEFAULT_GITHUB_TOPICS;
  const days = cfgNumber(source, "days") ?? 7;
  const minStars = cfgNumber(source, "minStars") ?? 20;
  const since = new Date(ctx.now.getTime() - days * 86400_000).toISOString().slice(0, 10);
  const secret = await getSecret("github");
  const token = typeof secret?.token === "string" ? secret.token : typeof secret?.apiKey === "string" ? secret.apiKey : undefined;
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const seen = new Set<string>();
  const out: RawItem[] = [];
  for (const topic of topics.slice(0, 6)) {
    for (const it of parseGithubSearch(await getJson<GithubSearch>(ctx.fetch, githubSearchUrl(topic, since), headers), minStars)) {
      if (seen.has(it.url)) continue;
      seen.add(it.url);
      out.push(it);
    }
  }
  return out;
};
