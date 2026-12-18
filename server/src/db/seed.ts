import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { closeDb, getDb, schema } from "./client.js";
import type { SourceKind } from "./schema.js";
import { logger } from "../lib/logger.js";

type DefaultSource = { kind: SourceKind; name: string; url: string; weight?: number; config?: Record<string, unknown> };

/**
 * Starting sources for the default topics: AI agents, workflow automation, self-hosted and local AI, homelab,
 * Claude/OpenAI/local model news.
 *
 * Feed check, 2026-12-15 (plain GET, newest entry date in brackets):
 *   ok   Simon Willison (Atom) [2026-12-14], Latent Space (RSS) [2026-12-12], Hugging Face blog (RSS) [2026-12-11],
 *        OpenAI news (RSS) [2026-12-14], Anthropic news community mirror (RSS) [build 2026-12-11],
 *        selfh.st Self-Host Weekly (RSS) [2026-12-11],
 *        Jeff Geerling (RSS) [2026-12-14], MarkTechPost (RSS) [2026-12-15]
 *   dropped  The Decoder (the-decoder.com/feed/): server error on every try; replaced by MarkTechPost (AI news).
 *   added    selfh.st and Jeff Geerling for self-hosting and homelab, which had no feed before.
 *   not checked  GitHub releases.atom (Ollama): GitHub refuses automated fetchers from the checking
 *        environment (robots), so they keep `unverified: true`; these are GitHub's standard release feeds.
 *   Hacker News, Reddit, GitHub search and NewsAPI entries are API sources, not feeds, and were not fetched.
 * Entries marked `unverified: true` should be tested on the Sources screen before relying on them.
 */
export const DEFAULT_SOURCES: DefaultSource[] = [
  { kind: "rss", name: "Simon Willison's Weblog", url: "https://simonwillison.net/atom/everything/", weight: 1.2 },
  { kind: "rss", name: "Latent Space", url: "https://www.latent.space/feed", weight: 1.1 },
  { kind: "rss", name: "MarkTechPost", url: "https://www.marktechpost.com/feed/", weight: 0.9 },
  { kind: "rss", name: "Hugging Face blog", url: "https://huggingface.co/blog/feed.xml", weight: 1 },
  { kind: "rss", name: "OpenAI news", url: "https://openai.com/news/rss.xml", weight: 1.1 },
  {
    kind: "rss",
    name: "Anthropic news (community feed)",
    // Anthropic publishes no official RSS feed; this is a community-maintained mirror of anthropic.com/news.
    url: "https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic_news.xml",
    weight: 1.2,
  },
  { kind: "rss", name: "Ollama releases", url: "https://github.com/ollama/ollama/releases.atom", weight: 1, config: { unverified: true } },
  { kind: "rss", name: "selfh.st Self-Host Weekly", url: "https://selfh.st/rss/", weight: 0.9 },
  { kind: "rss", name: "Jeff Geerling", url: "https://www.jeffgeerling.com/blog.xml", weight: 0.8 },
  { kind: "hn", name: "Hacker News front page", url: "https://news.ycombinator.com/", weight: 1, config: { mode: "front_page", minPoints: 50 } },
  {
    kind: "hn",
    name: "Hacker News: AI builder keywords",
    url: "https://news.ycombinator.com/",
    weight: 1,
    config: { keywords: ["LLM", "Claude", "AI agents", "MCP", "Ollama", "self-hosted", "local LLM"], minPoints: 40 },
  },
  { kind: "reddit", name: "r/LocalLLaMA", url: "https://www.reddit.com/r/LocalLLaMA/", weight: 1.1, config: { subreddit: "LocalLLaMA", minScore: 100 } },
  { kind: "reddit", name: "r/selfhosted", url: "https://www.reddit.com/r/selfhosted/", weight: 0.9, config: { subreddit: "selfhosted", minScore: 100 } },
  { kind: "reddit", name: "r/homelab", url: "https://www.reddit.com/r/homelab/", weight: 0.8, config: { subreddit: "homelab", minScore: 150 } },
  {
    kind: "github",
    name: "GitHub: new AI repos",
    url: "https://api.github.com/search/repositories",
    weight: 0.9,
    config: { topics: ["llm", "ai-agents", "self-hosted", "mcp"], days: 7, minStars: 50 },
  },
  {
    kind: "newsapi",
    name: "NewsAPI: AI builder topics",
    url: "https://newsapi.org/v2/everything",
    weight: 0.8,
    // Skipped quietly until a NewsAPI key is added on the Accounts screen.
    config: { query: '"AI agent" OR "AI agents" OR Ollama OR "local LLM" OR "Claude" OR "OpenAI" OR "self-hosted AI"' },
  },
];

/** Insert the default sources when the sources table is empty. Safe to call on every boot. */
export async function seedDefaults(): Promise<void> {
  const db = getDb();
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.sources);
  if ((row?.n ?? 0) > 0) return;
  await db.insert(schema.sources).values(
    DEFAULT_SOURCES.map((s) => ({ kind: s.kind, name: s.name, url: s.url, weight: s.weight ?? 1, config: s.config ?? {}, enabled: true })),
  );
  logger.info({ count: DEFAULT_SOURCES.length }, "seeded default sources");
}

// `pnpm --filter server seed` runs this file directly.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedDefaults()
    .then(() => closeDb())
    .catch(async (err) => {
      logger.error({ err }, "seed failed");
      await closeDb();
      process.exit(1);
    });
}
