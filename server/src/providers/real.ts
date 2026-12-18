import { getDb, schema } from "../db/client.js";
import { loadConfig } from "../config.js";
import { getSecret } from "../lib/accounts.js";
import { getSettings } from "../lib/settings.js";
import { logger } from "../lib/logger.js";
import type { Providers } from "./registry.js";
import { tokenCost } from "./prices.js";
import type { EmbeddingProvider, SearchProvider } from "./types.js";
import { createAnthropicLLM } from "./anthropic.js";
import { createOpenAIProviders } from "./openai.js";
import { createGeminiProviders, GEMINI_DEFAULT_TEXT_MODEL } from "./gemini.js";
import { createOllamaEmbeddings } from "./ollama.js";
import { chainSearch, createAnthropicSearch, createGeminiSearch, createPerplexitySearch, GEMINI_SEARCH_USD, type SearchUsage } from "./search.js";

/** Rough USD per million tokens, for the usage table only. */
const PER_SEARCH_USD: Record<string, number> = { anthropic: 0.01, perplexity: 0.006, gemini: GEMINI_SEARCH_USD };

/** Web research bypasses llmComplete, so it records its own usage row. */
export async function recordSearchUsage(u: SearchUsage): Promise<void> {
  const costUsd = u.costUsd ?? tokenCost(u.model, u.inputTokens, u.outputTokens) + u.webSearchRequests * (PER_SEARCH_USD[u.provider] ?? 0.01);
  try {
    await getDb().insert(schema.usage).values({
      provider: u.provider,
      model: u.model,
      purpose: "web_research",
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      costUsd,
    });
  } catch (err) {
    logger.warn({ err }, "search usage insert failed");
  }
}

async function keyFor(kind: "anthropic" | "openai" | "gemini" | "perplexity"): Promise<string | undefined> {
  try {
    const s = await getSecret(kind);
    const k = s?.apiKey;
    return typeof k === "string" && k.trim() ? k.trim() : undefined;
  } catch (err) {
    logger.warn({ kind, err: err instanceof Error ? err.message : String(err) }, "could not read provider key");
    return undefined;
  }
}

/** Build providers from the keys saved in Accounts. A provider without a key is left out. */
export async function buildRealProviders(): Promise<Providers> {
  const settings = await getSettings();
  const [anthropicKey, openaiKey, geminiKey, perplexityKey] = await Promise.all([
    keyFor("anthropic"),
    keyFor("openai"),
    keyFor("gemini"),
    keyFor("perplexity"),
  ]);

  const out: Providers = { llm: {}, image: {} };
  let openaiEmbed: EmbeddingProvider | undefined;

  if (anthropicKey) out.llm.anthropic = createAnthropicLLM({ apiKey: anthropicKey });
  if (openaiKey) {
    const o = createOpenAIProviders({ apiKey: openaiKey });
    out.llm.openai = o.llm;
    out.image.openai = o.image;
    openaiEmbed = o.embed;
  }
  if (geminiKey) {
    const g = createGeminiProviders({ apiKey: geminiKey });
    out.llm.gemini = g.llm;
    out.image.gemini = g.image;
    out.vision = g.vision;
  }

  const ollamaUrl = loadConfig().OLLAMA_URL;
  const ollama = ollamaUrl ? createOllamaEmbeddings({ baseUrl: ollamaUrl }) : undefined;
  out.embed = settings.models.embeddings.provider === "openai" ? (openaiEmbed ?? ollama) : (ollama ?? undefined);

  const searchers: SearchProvider[] = [];
  if (anthropicKey) {
    searchers.push(
      createAnthropicSearch({
        apiKey: anthropicKey,
        model: async () => {
          const s = await getSettings();
          return s.models.writer.provider === "anthropic" ? s.models.writer.model : "claude-sonnet-5-5";
        },
        onUsage: recordSearchUsage,
      }),
    );
  }
  if (perplexityKey) searchers.push(createPerplexitySearch({ apiKey: perplexityKey, onUsage: recordSearchUsage }));
  if (settings.models.search.provider === "perplexity") searchers.reverse();
  // Gemini goes last: it keeps research going when the other two are out of credit or their key is refused.
  if (geminiKey) searchers.push(createGeminiSearch({ apiKey: geminiKey, model: GEMINI_DEFAULT_TEXT_MODEL, onUsage: recordSearchUsage }));
  out.search = chainSearch(searchers);

  logger.info(
    { llm: Object.keys(out.llm), image: Object.keys(out.image), embed: out.embed?.name ?? null, search: out.search?.name ?? null },
    "providers configured",
  );
  return out;
}
