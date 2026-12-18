import type { EmbeddingProvider } from "./types.js";

/**
 * Embeddings from Ollama on your server: POST {OLLAMA_URL}/api/embed {model, input: string[]} -> {embeddings: number[][]}.
 * Checked 2026-12-15 against the Ollama API docs (docs.ollama.com/api/embed).
 */
export function createOllamaEmbeddings(opts: { baseUrl: string; fetch?: typeof fetch }): EmbeddingProvider {
  const fetchFn = opts.fetch ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, "");
  return {
    name: "ollama",
    async embed(texts, model) {
      if (texts.length === 0) return [];
      const res = await fetchFn(`${base}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, input: texts }),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`ollama ${res.status}: ${detail.slice(0, 200)}`);
      }
      const json = (await res.json()) as { embeddings?: number[][] };
      if (!Array.isArray(json.embeddings) || json.embeddings.length !== texts.length) {
        throw new Error("ollama returned an unexpected embedding shape");
      }
      return json.embeddings;
    },
  };
}
