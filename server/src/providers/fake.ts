import type { Providers } from "./registry.js";
import type { LLMRequest } from "./types.js";

/**
 * Deterministic providers for tests. Pass `respond` to script LLM answers per purpose.
 * Records every request in `calls` so tests can assert on prompts.
 */
export function fakeProviders(respond: (req: LLMRequest & { model: string }) => string = () => "{}") {
  const calls: (LLMRequest & { model: string })[] = [];
  const providers: Providers = {
    llm: {
      anthropic: {
        name: "anthropic",
        async complete(req) {
          calls.push(req);
          return { text: respond(req), inputTokens: 100, outputTokens: 50 };
        },
      },
    },
    embed: {
      name: "ollama",
      async embed(texts) {
        // Bag-of-letters vectors: similar texts get similar vectors.
        return texts.map((t) => {
          const v = new Array(26).fill(0) as number[];
          for (const ch of t.toLowerCase()) {
            const i = ch.charCodeAt(0) - 97;
            if (i >= 0 && i < 26) v[i]! += 1;
          }
          const n = Math.hypot(...v) || 1;
          return v.map((x) => x / n);
        });
      },
    },
    image: Object.fromEntries(
      (["gemini", "openai"] as const).map((name) => [
        name,
        {
          name,
          async generate(req: { width: number }) {
            // 1x1 PNG, upscaled by the renderer.
            const png = Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
              "base64",
            );
            return { data: png, mime: "image/png", ...{ _w: req.width } };
          },
        },
      ]),
    ),
    search: {
      name: "fake-search",
      async research(query) {
        return {
          notes: `Notes about ${query}.`,
          sources: [{ url: "https://example.com/source", title: "Example source", snippet: "A fact." }],
        };
      },
    },
  };
  return { providers, calls };
}
