import OpenAI from "openai";
import type { EmbeddingProvider, ImageProvider, LLMProvider } from "./types.js";

/**
 * OpenAI chat (LLMProvider), GPT image models (ImageProvider) and embeddings.
 *
 * Verified 2026-12-15 against developers.openai.com/api/reference/resources/images/methods/generate:
 * gpt-image-1 was shut down on 2026-10-23 (the settings default still names it), so it and an empty model map
 * to gpt-image-2.5-flare ("fast, high-quality everyday image generation"). GPT image models take size
 * 1024x1024 / 1536x1024 / 1024x1536, quality low|medium|high, output_format png|jpeg|webp, no response_format,
 * and always answer data[].b64_json.
 * Images are requested at a size the API supports; the image module crops and scales to the template sizes.
 */

export type OpenAILike = {
  chat: { completions: { create(body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming): PromiseLike<OpenAI.Chat.Completions.ChatCompletion> } };
  images: { generate(body: OpenAI.Images.ImageGenerateParamsNonStreaming): PromiseLike<OpenAI.Images.ImagesResponse> };
  embeddings: { create(body: OpenAI.Embeddings.EmbeddingCreateParams): PromiseLike<OpenAI.Embeddings.CreateEmbeddingResponse> };
};

function scrub(message: string, secret: string): string {
  let out = message;
  if (secret.length >= 6) out = out.split(secret).join("[redacted]");
  return out.replace(/sk-[A-Za-z0-9_-]{6,}/g, "[redacted]");
}

function describe(err: unknown, secret: string): string {
  if (err instanceof OpenAI.APIError) return scrub(`openai ${err.status ?? "error"}: ${err.message}`, secret);
  return scrub(err instanceof Error ? err.message : String(err), secret);
}

export const OPENAI_DEFAULT_IMAGE_MODEL = "gpt-image-2.5-flare";
const RETIRED_IMAGE_MODELS = new Set(["gpt-image-1", "dall-e-2", "dall-e-3"]);

/** The model to send: retired or empty names become the current default. */
export function openAIImageModel(model: string | undefined): string {
  const m = (model ?? "").trim();
  if (!m || RETIRED_IMAGE_MODELS.has(m) || !/^(gpt-image|chatgpt-image)/.test(m)) return OPENAI_DEFAULT_IMAGE_MODEL;
  return m;
}

/** Pick the supported gpt-image size closest to the wanted aspect ratio. */
export function openAIImageSize(width: number, height: number): { size: "1536x1024" | "1024x1536" | "1024x1024"; width: number; height: number } {
  const ratio = width / height;
  if (ratio >= 1.2) return { size: "1536x1024", width: 1536, height: 1024 };
  if (ratio <= 1 / 1.2) return { size: "1024x1536", width: 1024, height: 1536 };
  return { size: "1024x1024", width: 1024, height: 1024 };
}

export function createOpenAIProviders(opts: { apiKey: string; client?: OpenAILike }): {
  llm: LLMProvider;
  image: ImageProvider;
  embed: EmbeddingProvider;
} {
  const client: OpenAILike = opts.client ?? new OpenAI({ apiKey: opts.apiKey, maxRetries: 2 });
  const key = opts.apiKey;

  const llm: LLMProvider = {
    name: "openai",
    async complete(req) {
      try {
        const res = await client.chat.completions.create({
          model: req.model,
          max_completion_tokens: req.maxTokens ?? 8000,
          messages: [{ role: "system", content: req.system }, ...req.messages.map((m) => ({ role: m.role, content: m.content }))],
        });
        const text = res.choices[0]?.message?.content ?? "";
        return { text, inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 };
      } catch (err) {
        throw new Error(describe(err, key));
      }
    },
  };

  const image: ImageProvider = {
    name: "openai",
    async generate(req) {
      const target = openAIImageSize(req.width, req.height);
      let res: OpenAI.Images.ImagesResponse;
      try {
        res = await client.images.generate({
          model: openAIImageModel(req.model),
          prompt: req.prompt,
          size: target.size,
          n: 1,
          quality: "high",
          output_format: "png",
        });
      } catch (err) {
        throw new Error(describe(err, key));
      }
      const b64 = res.data?.[0]?.b64_json;
      if (!b64) throw new Error("openai image response had no image data");
      const u = res.usage;
      const out = {
        data: Buffer.from(b64, "base64"),
        mime: "image/png",
        width: target.width,
        height: target.height,
        model: openAIImageModel(req.model),
        tokens: u
          ? {
              textIn: u.input_tokens_details?.text_tokens ?? u.input_tokens ?? 0,
              imageIn: u.input_tokens_details?.image_tokens ?? 0,
              out: u.output_tokens ?? 0,
            }
          : undefined,
      };
      return out;
    },
  };

  const embed: EmbeddingProvider = {
    name: "openai",
    async embed(texts, model) {
      const m = model.startsWith("text-embedding") ? model : "text-embedding-3-small";
      try {
        const res = await client.embeddings.create({ model: m, input: texts });
        return [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      } catch (err) {
        throw new Error(describe(err, key));
      }
    },
  };

  return { llm, image, embed };
}
