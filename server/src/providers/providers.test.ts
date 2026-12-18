import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetTestDb } from "../test/db.js";
import { closeDb } from "../db/client.js";
import { saveAccount } from "../lib/accounts.js";
import { createAnthropicLLM, supportsFallbacks, type AnthropicLike, type BetaCreateParams, type BetaMessage } from "./anthropic.js";
import { createOpenAIProviders, openAIImageModel, openAIImageSize, type OpenAILike } from "./openai.js";
import { createGeminiProviders, geminiAspect } from "./gemini.js";
import { createOllamaEmbeddings } from "./ollama.js";
import { chainSearch, createAnthropicSearch, createGeminiSearch, createPerplexitySearch, perplexityEffort, perplexityRecency } from "./search.js";
import { buildRealProviders } from "./real.js";
import type { LLMRequest, SearchProvider } from "./types.js";

const SECRET = "sk-ant-api03-SUPERSECRETVALUE123456";

function message(partial: Partial<BetaMessage> & { content: BetaMessage["content"] }): BetaMessage {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 5, cache_read_input_tokens: 100 },
    ...partial,
  } as unknown as BetaMessage;
}

function mockAnthropic(responses: (BetaMessage | Error)[]) {
  const calls: BetaCreateParams[] = [];
  const client: AnthropicLike = {
    beta: {
      messages: {
        async create(body) {
          calls.push(structuredClone(body));
          const next = responses.shift();
          if (!next) throw new Error("no more scripted responses");
          if (next instanceof Error) throw next;
          return next;
        },
      },
    },
  };
  return { client, calls };
}

const baseReq: LLMRequest & { model: string } = {
  purpose: "draft",
  tier: "writer",
  system: "SYSTEM PROMPT",
  messages: [{ role: "user", content: "hello" }],
  model: "claude-sonnet-5-5",
  temperature: 0.7,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("anthropic LLM", () => {
  it("sends the model, a cached system block, fallbacks and tier effort; no sampling params", async () => {
    const { client, calls } = mockAnthropic([message({ content: [{ type: "text", text: "hi ", citations: null }, { type: "text", text: "there", citations: null }] as BetaMessage["content"] })]);
    const llm = createAnthropicLLM({ apiKey: SECRET, client });
    const res = await llm.complete(baseReq);
    expect(res).toEqual({ text: "hi there", inputTokens: 115, outputTokens: 20 });
    const body = calls[0]!;
    expect(body.model).toBe("claude-sonnet-5-5");
    expect(body.system).toEqual([{ type: "text", text: "SYSTEM PROMPT", cache_control: { type: "ephemeral" } }]);
    expect(body.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(body.fallbacks).toBe("default");
    expect(body.betas).toContain("server-side-fallback-2026-07-01");
    expect(body.output_config).toEqual({ effort: "medium" });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("thinking");
  });

  it("passes other model ids through and skips effort for unknown families", async () => {
    const { client, calls } = mockAnthropic([message({ content: [] as BetaMessage["content"] })]);
    await createAnthropicLLM({ apiKey: SECRET, client }).complete({ ...baseReq, model: "claude-haiku-4-5", tier: "fast" });
    expect(calls[0]!.model).toBe("claude-haiku-4-5");
    expect(calls[0]!.output_config).toBeUndefined();
    expect(calls[0]).not.toHaveProperty("fallbacks");
  });

  it("sends server-side fallbacks only to models that accept them", async () => {
    const { client, calls } = mockAnthropic([message({ content: [] as BetaMessage["content"] })]);
    await createAnthropicLLM({ apiKey: SECRET, client }).complete({ ...baseReq, model: "claude-haiku-5-5", tier: "fast" });
    expect(calls[0]).not.toHaveProperty("fallbacks");
    expect(calls[0]!.betas ?? []).not.toContain("server-side-fallback-2026-07-01");
    for (const m of ["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-mythos-5-1"]) expect(supportsFallbacks(m)).toBe(true);
    for (const m of ["claude-haiku-5-5", "claude-sonnet-5", "claude-haiku-4-5", "claude-opus-4-8"]) expect(supportsFallbacks(m)).toBe(false);
  });

  it("never puts the key in thrown errors", async () => {
    const { client } = mockAnthropic([new Error(`401 invalid x-api-key: ${SECRET}`)]);
    const err = await createAnthropicLLM({ apiKey: SECRET, client }).complete(baseReq).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(SECRET);
    expect((err as Error).message).not.toContain("SUPERSECRET");
  });

  it("turns a refusal into an error", async () => {
    const { client } = mockAnthropic([message({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null } as never, content: [] as BetaMessage["content"] })]);
    await expect(createAnthropicLLM({ apiKey: SECRET, client }).complete(baseReq)).rejects.toThrow(/declined/);
  });
});

describe("anthropic web search", () => {
  it("uses the server web search tool, follows pause_turn and collects cited sources", async () => {
    const first = message({
      stop_reason: "pause_turn",
      content: [
        { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "x" } },
        {
          type: "web_search_tool_result",
          tool_use_id: "srv_1",
          content: [{ type: "web_search_result", url: "https://a.example/one", title: "One", encrypted_content: "e", page_age: null }],
        },
      ] as unknown as BetaMessage["content"],
      usage: { input_tokens: 50, output_tokens: 10, server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 } } as never,
    });
    const second = message({
      content: [
        {
          type: "text",
          text: "- Tool shipped v2 (https://b.example/two).",
          citations: [{ type: "web_search_result_location", url: "https://b.example/two", title: "Two", cited_text: "v2 shipped", encrypted_index: "i" }],
        },
      ] as unknown as BetaMessage["content"],
      usage: { input_tokens: 70, output_tokens: 30, server_tool_use: { web_search_requests: 2, web_fetch_requests: 0 } } as never,
    });
    const { client, calls } = mockAnthropic([first, second]);
    const usage = vi.fn();
    const search = createAnthropicSearch({ apiKey: SECRET, client, model: () => "claude-sonnet-5-5", onUsage: usage });
    const out = await search.research("New agent framework https://c.example/post", { recencyDays: 3 });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.tools).toEqual([
      { type: "web_search_20260318", name: "web_search", max_uses: 6 },
      { type: "web_fetch_20260318", name: "web_fetch", max_uses: 3 },
    ]);
    expect(String(calls[0]!.messages[0]!.content)).toContain("last 3 days");
    expect(calls[1]!.messages[1]!.role).toBe("assistant");
    expect(out.notes).toContain("Tool shipped v2");
    expect(out.sources.map((s) => s.url).sort()).toEqual(["https://a.example/one", "https://b.example/two"]);
    expect(out.sources.find((s) => s.url === "https://b.example/two")?.snippet).toBe("v2 shipped");
    expect(usage).toHaveBeenCalledWith({ provider: "anthropic", model: "claude-sonnet-5-5", inputTokens: 120, outputTokens: 40, webSearchRequests: 3 });
  });
});

describe("gemini search", () => {
  it("grounds with Google Search, counts searches and turns redirect links into real ones", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("https://vertexaisearch.cloud.google.com/grounding-api-redirect/a")) {
        return new Response(null, { status: 302, headers: { location: "https://news.example/story" } });
      }
      if (u.startsWith("https://vertexaisearch.cloud.google.com/")) throw new Error("gone");
      return jsonResponse({
        candidates: [
          {
            content: { parts: [{ text: "Facts here. Also https://blog.example/post." }] },
            groundingMetadata: {
              webSearchQueries: ["topic news", "topic launch", ""],
              groundingChunks: [
                { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", title: "news.example" } },
                { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/b", title: "lost.example" } },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 80 },
      });
    });
    const usage = vi.fn();
    const g = createGeminiSearch({ apiKey: "AIza-SECRET", model: "gemini-3.8-flash", fetch: fetchMock as unknown as typeof fetch, onUsage: usage });
    const out = await g.research("topic", { recencyDays: 2 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIza-SECRET");
    expect(JSON.parse(String(init!.body)).tools).toEqual([{ google_search: {} }]);
    expect(out.notes).toContain("Facts here.");
    expect(out.sources.map((s) => s.url)).toEqual(["https://news.example/story", "https://blog.example/post"]);
    expect(usage).toHaveBeenCalledWith(expect.objectContaining({ provider: "gemini", webSearchRequests: 2, inputTokens: 50, outputTokens: 80 }));

    const failing = createGeminiSearch({
      apiKey: "AIza-SECRET",
      model: "m",
      fetch: (async () => jsonResponse({ error: { message: "key AIza-SECRET is not valid" } }, 400)) as unknown as typeof fetch,
    });
    const err = await failing.research("t", {}).catch((e: Error) => e);
    expect((err as Error).message).toContain("400");
    expect((err as Error).message).not.toContain("AIza-SECRET");
  });
});

describe("perplexity search", () => {
  it("calls sonar-pro with a recency filter and returns sources; key stays out of errors", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({
        id: "resp_1",
        object: "response",
        status: "completed",
        output: [
          { type: "search_results", queries: ["topic"], results: [{ id: 1, title: "P1", url: "https://p.example/1", snippet: "s", date: "2026-12-14" }] },
          { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Notes here.", annotations: [] }] },
        ],
        usage: { input_tokens: 12, output_tokens: 34, total_tokens: 46, cost: { currency: "USD", total_cost: 0.0061 } },
      }),
    );
    const usage = vi.fn();
    const p = createPerplexitySearch({ apiKey: "pplx-SECRETKEY99999", fetch: fetchMock as unknown as typeof fetch, onUsage: usage });
    const out = await p.research("topic", { recencyDays: 3 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.perplexity.ai/v1/agent");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer pplx-SECRETKEY99999");
    const body = JSON.parse(String(init!.body));
    expect(body).not.toHaveProperty("model");
    expect(body.effort).toBe("fast");
    expect(typeof body.input).toBe("string");
    expect(body.tools).toEqual([{ type: "web_search", filters: { search_recency_filter: "week" } }]);
    expect(out).toEqual({ notes: "Notes here.", sources: [{ url: "https://p.example/1", title: "P1", snippet: "s" }] });
    expect(usage).toHaveBeenCalledWith(expect.objectContaining({ model: "agent:fast", inputTokens: 12, outputTokens: 34, costUsd: 0.0061 }));
    expect(perplexityRecency(1)).toBe("day");
    expect(perplexityEffort("sonar-pro")).toBe("fast");
    expect(perplexityEffort("sonar-deep-research")).toBe("high");

    const failing = createPerplexitySearch({
      apiKey: "pplx-SECRETKEY99999",
      fetch: (async () => jsonResponse({ error: { message: "bad key pplx-SECRETKEY99999" } }, 401)) as unknown as typeof fetch,
    });
    const err = await failing.research("t", {}).catch((e: Error) => e);
    expect((err as Error).message).toContain("401");
    expect((err as Error).message).not.toContain("pplx-SECRETKEY99999");
  });

  it("chainSearch falls through to the next provider", async () => {
    const bad: SearchProvider = { name: "bad", research: async () => Promise.reject(new Error("down")) };
    const good: SearchProvider = { name: "good", research: async () => ({ notes: "ok", sources: [] }) };
    expect(await chainSearch([bad, good])!.research("q", {})).toEqual({ notes: "ok", sources: [] });
    expect(chainSearch([])).toBeUndefined();
  });

  it("chainSearch gives up on a provider that runs past its time limit", async () => {
    const slow: SearchProvider = { name: "slow", research: () => new Promise((r) => setTimeout(() => r({ notes: "late", sources: [] }), 1000)) };
    const good: SearchProvider = { name: "good", research: async () => ({ notes: "ok", sources: [] }) };
    expect(await chainSearch([slow, good], 20)!.research("q", {})).toEqual({ notes: "ok", sources: [] });
    await expect(chainSearch([slow], 20)!.research("q", {})).rejects.toThrow(/slow took longer than/);
  });
});

describe("openai", () => {
  it("chat: passes model, system and token limit; returns token counts", async () => {
    const create = vi.fn(async () => ({
      choices: [{ message: { content: "answer" } }],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    }));
    const client = { chat: { completions: { create } }, images: { generate: vi.fn() }, embeddings: { create: vi.fn() } } as unknown as OpenAILike;
    const { llm } = createOpenAIProviders({ apiKey: "sk-openaiSECRET0000", client });
    const res = await llm.complete({ ...baseReq, model: "gpt-5" });
    expect(res).toEqual({ text: "answer", inputTokens: 7, outputTokens: 3 });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-5", messages: [{ role: "system", content: "SYSTEM PROMPT" }, { role: "user", content: "hello" }] }),
    );
  });

  it("images: requests a supported size and decodes b64", async () => {
    const png = Buffer.from("png-bytes");
    const generate = vi.fn(async () => ({ created: 1, data: [{ b64_json: png.toString("base64") }] }));
    const client = { chat: { completions: { create: vi.fn() } }, images: { generate }, embeddings: { create: vi.fn() } } as unknown as OpenAILike;
    const { image } = createOpenAIProviders({ apiKey: "sk-openaiSECRET0000", client });
    const out = (await image.generate({ prompt: "p", width: 1920, height: 1080, model: "gpt-image-1" })) as { data: Buffer; width?: number };
    expect(out.data.equals(png)).toBe(true);
    expect(out.width).toBe(1536);
    // gpt-image-1 was shut down; retired names map to the current default.
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ model: "gpt-image-2.5-flare", size: "1536x1024", n: 1 }));
    expect(openAIImageModel("gpt-image-2.5-sunburst")).toBe("gpt-image-2.5-sunburst");
    expect(openAIImageModel("dall-e-3")).toBe("gpt-image-2.5-flare");
    expect(openAIImageModel("")).toBe("gpt-image-2.5-flare");
    expect(openAIImageSize(1080, 1350).size).toBe("1024x1536");
    expect(openAIImageSize(1000, 1000).size).toBe("1024x1024");
  });

  it("scrubs the key from errors", async () => {
    const client = {
      chat: { completions: { create: async () => Promise.reject(new Error("Incorrect API key provided: sk-openaiSECRET0000")) } },
      images: { generate: vi.fn() },
      embeddings: { create: vi.fn() },
    } as unknown as OpenAILike;
    const err = await createOpenAIProviders({ apiKey: "sk-openaiSECRET0000", client }).llm.complete(baseReq).catch((e: Error) => e);
    expect((err as Error).message).not.toContain("sk-openaiSECRET0000");
  });
});

describe("gemini", () => {
  it("image: posts generateContent with the key in a header and an aspect ratio", async () => {
    const fetchMock = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) =>
      jsonResponse({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from("img").toString("base64") } }] } }] }),
    );
    const { image, llm } = createGeminiProviders({ apiKey: "AIzaSECRET123456", fetch: fetchMock as unknown as typeof fetch });
    const out = await image.generate({ prompt: "p", width: 1080, height: 1350, model: "gemini-2.5-flash-image" });
    expect(out.data.toString()).toBe("img");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/models/gemini-2.5-flash-image:generateContent");
    expect(String(url)).not.toContain("AIzaSECRET123456");
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIzaSECRET123456");
    expect(JSON.parse(String(init!.body)).generationConfig.imageConfig.aspectRatio).toBe("4:5");
    expect(geminiAspect(1920, 1080)).toBe("16:9");

    fetchMock.mockResolvedValueOnce(jsonResponse({ candidates: [{ content: { parts: [{ text: "hey" }] } }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 } }));
    expect(await llm.complete({ ...baseReq, model: "gemini-2.5-flash" })).toEqual({ text: "hey", inputTokens: 4, outputTokens: 2 });
  });

  it("image: Nano Banana 2.1 goes through the Interactions API with an aspect ratio and 2K size", async () => {
    const fetchMock = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) =>
      jsonResponse({
        id: "i1",
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "here" }, { type: "image", data: Buffer.from("nb").toString("base64"), mime_type: "image/png" }] }],
      }),
    );
    const { image } = createGeminiProviders({ apiKey: "AIzaSECRET123456", fetch: fetchMock as unknown as typeof fetch });
    const out = await image.generate({ prompt: "p", width: 1920, height: 1080, model: "gemini-nano-banana-2.1" });
    expect(out.data.toString()).toBe("nb");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/v1beta\/interactions$/);
    const body = JSON.parse(String(init!.body));
    expect(body.model).toBe("gemini-nano-banana-2.1");
    expect(body.response_format).toEqual({ type: "image", mime_type: "image/png", aspect_ratio: "16:9", image_size: "2K" });
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIzaSECRET123456");
  });

  it("image: Nano Banana 3 is the default and goes through the Interactions API first", async () => {
    const fetchMock = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) =>
      jsonResponse({ status: "completed", steps: [{ content: [{ type: "image", data: Buffer.from("nb3").toString("base64"), mime_type: "image/png" }] }] }),
    );
    const { image } = createGeminiProviders({ apiKey: "AIzaSECRET123456", fetch: fetchMock as unknown as typeof fetch });
    const out = await image.generate({ prompt: "p", width: 1080, height: 1350 });
    expect(out.data.toString()).toBe("nb3");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).model).toBe("gemini-nano-banana-3");
  });

  it("image: tries Nano Banana 3 on generateContent, then Nano Banana 2.1, then gemini-3.1-flash-image", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (u: string | URL | Request, i?: RequestInit) => {
      const url = String(u);
      const label = url.endsWith("/interactions") ? `interactions:${JSON.parse(String(i!.body)).model}` : url.split("/models/")[1]!;
      calls.push(label);
      if (label === "gemini-3.1-flash-image:generateContent")
        return jsonResponse({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from("fb").toString("base64") } }] } }] });
      return jsonResponse({ error: { message: "model not found" } }, 404);
    });
    const { image } = createGeminiProviders({ apiKey: "AIzaSECRET123456", fetch: fetchMock as unknown as typeof fetch });
    const out = await image.generate({ prompt: "p", width: 1080, height: 1920 });
    expect(out.data.toString()).toBe("fb");
    expect(calls).toEqual([
      "interactions:gemini-nano-banana-3",
      "gemini-nano-banana-3:generateContent",
      "interactions:gemini-nano-banana-2.1",
      "gemini-3.1-flash-image:generateContent",
    ]);
  });

  it("image: Nano Banana 2.1 picked by hand falls back straight to gemini-3.1-flash-image", async () => {
    const fetchMock = vi.fn(async (u: string | URL | Request, _i?: RequestInit) =>
      String(u).endsWith("/interactions")
        ? jsonResponse({ error: { message: "model not found" } }, 404)
        : jsonResponse({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from("fb").toString("base64") } }] } }] }),
    );
    const { image } = createGeminiProviders({ apiKey: "AIzaSECRET123456", fetch: fetchMock as unknown as typeof fetch });
    const out = await image.generate({ prompt: "p", width: 1080, height: 1920, model: "gemini-nano-banana-2.1" });
    expect(out.data.toString()).toBe("fb");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]![0])).toContain("/models/gemini-3.1-flash-image:generateContent");
  });

  it("image: reports the first error when both calls fail, without the key", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: { message: "key AIzaSECRET123456 has no image access" } }, 403));
    const { image } = createGeminiProviders({ apiKey: "AIzaSECRET123456", fetch: fetchMock as unknown as typeof fetch });
    const err = await image.generate({ prompt: "p", width: 1080, height: 1080 }).catch((e: Error) => e);
    expect((err as Error).message).toContain("403");
    expect((err as Error).message).not.toContain("AIzaSECRET123456");
  });

  it("errors do not include the key", async () => {
    const { llm } = createGeminiProviders({
      apiKey: "AIzaSECRET123456",
      fetch: (async () => jsonResponse({ error: { message: "API key AIzaSECRET123456 not valid" } }, 400)) as unknown as typeof fetch,
    });
    const err = await llm.complete(baseReq).catch((e: Error) => e);
    expect((err as Error).message).toContain("400");
    expect((err as Error).message).not.toContain("AIzaSECRET123456");
  });
});

describe("ollama", () => {
  it("posts to /api/embed and returns vectors", async () => {
    const fetchMock = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) => jsonResponse({ embeddings: [[1, 0], [0, 1]] }));
    const e = createOllamaEmbeddings({ baseUrl: "http://ollama:11434/", fetch: fetchMock as unknown as typeof fetch });
    expect(await e.embed(["a", "b"], "nomic-embed-text")).toEqual([[1, 0], [0, 1]]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://ollama:11434/api/embed");
    expect(JSON.parse(String(init!.body))).toEqual({ model: "nomic-embed-text", input: ["a", "b"] });
  });
});

describe("buildRealProviders", () => {
  beforeEach(resetTestDb);
  afterAll(closeDb);

  it("includes only providers that have a key", async () => {
    let p = await buildRealProviders();
    expect(Object.keys(p.llm)).toEqual([]);
    expect(p.search).toBeUndefined();
    expect(p.embed).toBeUndefined();

    await saveAccount("anthropic", { secret: { apiKey: SECRET } });
    await saveAccount("perplexity", { secret: { apiKey: "pplx-x" } });
    p = await buildRealProviders();
    expect(Object.keys(p.llm)).toEqual(["anthropic"]);
    expect(Object.keys(p.image)).toEqual([]);
    expect(p.search?.name).toBe("anthropic-web-search+perplexity");

    await saveAccount("openai", { secret: { apiKey: "sk-openai" } });
    await saveAccount("gemini", { secret: { apiKey: "AIza" } });
    p = await buildRealProviders();
    expect(Object.keys(p.llm).sort()).toEqual(["anthropic", "gemini", "openai"]);
    expect(Object.keys(p.image).sort()).toEqual(["gemini", "openai"]);
  });
});
