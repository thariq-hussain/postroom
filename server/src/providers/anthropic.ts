import Anthropic from "@anthropic-ai/sdk";
import { logger } from "../lib/logger.js";
import type { LLMProvider, LLMRequest } from "./types.js";

/**
 * Claude over the official SDK.
 *
 * Verified 2026-12-15 against the Claude API reference (claude-api skill, model table cached 2026-11-03):
 * current ids claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5; output_config.effort; refusal stop_reason
 * with stop_details; server-side fallbacks (beta server-side-fallback-2026-07-01, fallbacks: "default").
 *
 * - The system prompt goes in as one cached block (prompt caching): our system prompts carry the profile,
 *   rules and voice samples, which repeat across every step of a post.
 * - No temperature and no thinking config: current Claude models reject non-default sampling and run
 *   adaptive thinking by default. Depth is set with `output_config.effort` per tier.
 * - Server-side refusal fallback (`fallbacks: "default"`) is sent only to models that support it
 *   (Fable 5.1/5.2, Mythos 5.1/5.2, Opus 5.5, Opus 5, Sonnet 5.5). Haiku 5.5 has no server-side fallback.
 */

export type BetaCreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
export type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

/** The slice of the SDK client we use, so tests can inject a mock. */
export type AnthropicLike = {
  beta: { messages: { create(body: BetaCreateParams): PromiseLike<BetaMessage> } };
};

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const TIER_EFFORT: Record<LLMRequest["tier"], "low" | "medium" | "high"> = {
  fast: "low",
  writer: "medium",
  flagship: "high",
};

/** Effort is only sent to model families known to accept it. */
export function supportsEffort(model: string): boolean {
  return /^claude-(opus|sonnet|haiku|fable|mythos)-5/.test(model) || /^claude-opus-4-[5-9]/.test(model);
}

/** Models that accept the server-side `fallbacks` parameter. */
export function supportsFallbacks(model: string): boolean {
  return /^claude-(opus-5(-5)?|sonnet-5-5|fable-5-[12]|mythos-5-[12])$/.test(model);
}

/** The beta header and parameter for server-side refusal fallback, or nothing for other models. */
export function fallbackParams(model: string): Pick<BetaCreateParams, "betas" | "fallbacks"> {
  return supportsFallbacks(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {};
}

/** Remove a secret value from an error message before it is thrown or logged. */
export function scrub(message: string, secret: string | undefined): string {
  let out = message;
  if (secret && secret.length >= 6) out = out.split(secret).join("[redacted]");
  return out.replace(/(sk-[A-Za-z0-9_-]{6,})/g, "[redacted]").replace(/(x-api-key|authorization)["']?\s*[:=]\s*["']?[^\s"',}]+/gi, "$1: [redacted]");
}

export function describeError(err: unknown, secret?: string): string {
  if (err instanceof Anthropic.APIError) {
    return scrub(`anthropic ${err.status ?? "error"}: ${err.message}`, secret);
  }
  return scrub(err instanceof Error ? err.message : String(err), secret);
}

export function textOf(msg: BetaMessage): string {
  return msg.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/** Total input tokens, including cache writes and reads, so the budget guard never under-counts. */
export function inputTokensOf(msg: BetaMessage): number {
  const u = msg.usage;
  return (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
}

export function createAnthropicLLM(opts: { apiKey: string; client?: AnthropicLike }): LLMProvider {
  const client: AnthropicLike = opts.client ?? new Anthropic({ apiKey: opts.apiKey, maxRetries: 2 });
  return {
    name: "anthropic",
    async complete(req) {
      const body: BetaCreateParams = {
        model: req.model,
        max_tokens: req.maxTokens ?? 16000,
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        ...fallbackParams(req.model),
        ...(supportsEffort(req.model) ? { output_config: { effort: TIER_EFFORT[req.tier] } } : {}),
      };
      let msg: BetaMessage;
      try {
        msg = await client.beta.messages.create(body);
      } catch (err) {
        throw new Error(describeError(err, opts.apiKey));
      }
      if (msg.stop_reason === "refusal") {
        const category = (msg.stop_details as { category?: string | null } | null | undefined)?.category ?? "unspecified";
        throw new Error(`anthropic declined the ${req.purpose} request (category: ${category})`);
      }
      if (msg.stop_reason === "max_tokens") {
        logger.warn({ purpose: req.purpose, model: req.model }, "anthropic response hit max_tokens");
      }
      return { text: textOf(msg), inputTokens: inputTokensOf(msg), outputTokens: msg.usage.output_tokens ?? 0 };
    },
  };
}
