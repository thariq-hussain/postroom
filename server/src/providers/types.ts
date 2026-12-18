import type { z } from "zod";

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type LLMPurpose =
  | "score"
  | "summarize"
  | "research"
  | "outline"
  | "draft"
  | "critic"
  | "revise"
  | "variant"
  | "edit"
  | "newsletter"
  | "learn"
  | "image_prompt"
  | "highlight"
  | "media";

export interface LLMRequest {
  purpose: LLMPurpose;
  /** "fast" | "writer" | "flagship" tier, resolved from settings.models */
  tier: "fast" | "writer" | "flagship";
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
}

export interface LLMProvider {
  readonly name: string;
  complete(req: LLMRequest & { model: string }): Promise<{ text: string; inputTokens: number; outputTokens: number }>;
}

export interface EmbeddingProvider {
  readonly name: string;
  embed(texts: string[], model: string): Promise<number[][]>;
}

export interface ImageRequest {
  prompt: string;
  width: number;
  height: number;
  model: string;
}

export type GeneratedImage = {
  data: Buffer;
  mime: string;
  model?: string;
  /** Token counts, for models billed by token (OpenAI gpt-image). */
  tokens?: { textIn: number; imageIn: number; out: number };
};

export interface ImageProvider {
  readonly name: string;
  /** `model` is the model that actually made the picture, when the provider stepped down to another one. */
  generate(req: ImageRequest): Promise<GeneratedImage>;
}

/** A picture or video to look at. Bytes up to a few MB go inline; bigger files are uploaded first. */
export type MediaInput = { mime: string; data: Buffer };

export interface VisionProvider {
  readonly name: string;
  /** Look at the media and answer the prompt in plain text. */
  describe(req: { prompt: string; media: MediaInput[]; model: string; maxTokens?: number }): Promise<{ text: string; inputTokens: number; outputTokens: number; model: string }>;
}

export type SearchResult = { url: string; title: string; snippet: string };

export interface SearchProvider {
  readonly name: string;
  /** Research a topic on the web. Returns prose notes plus the sources used. */
  research(query: string, opts: { recencyDays?: number }): Promise<{ notes: string; sources: SearchResult[] }>;
}

export type JsonSchema<T> = z.ZodType<T>;
