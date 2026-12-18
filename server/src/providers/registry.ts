import type { z } from "zod";
import { gte, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getSettings } from "../lib/settings.js";
import { logger } from "../lib/logger.js";
import { recordEvent } from "../lib/events.js";
import { GEMINI_DEFAULT_TEXT_MODEL } from "./gemini.js";
import { imageCost, tokenCost } from "./prices.js";
import type { EmbeddingProvider, ImageProvider, ImageRequest, LLMProvider, LLMRequest, MediaInput, SearchProvider, VisionProvider } from "./types.js";

/**
 * Providers are plugged in at boot (providers/real.ts) or by tests (providers/fake.ts).
 * Pipeline code only calls the helpers below, never a vendor SDK directly.
 */
export type Providers = {
  llm: Record<string, LLMProvider>;
  embed?: EmbeddingProvider;
  image: Record<string, ImageProvider>;
  search?: SearchProvider;
  /** Looks at pictures and videos (Gemini). Missing when no Gemini key is saved. */
  vision?: VisionProvider;
};

let providers: Providers | undefined;

export function configureProviders(p: Providers): void {
  providers = p;
}

function current(): Providers {
  if (!providers) throw new Error("providers not configured");
  return providers;
}

export class BudgetExceededError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "BudgetExceededError";
  }
}


/** The provider said the account has no credit left. Retrying minutes later would fail the same way. */
export function isCreditError(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err);
  return /credit balance is too low|insufficient_quota|exceeded your current quota|billing (?:is )?(?:not active|required)|prepayment credits are depleted|no credits? remaining|(?:out of|insufficient|not enough) credits?\b|credits? (?:have been |are )?(?:exhausted|used up|depleted)/i.test(m);
}

type TextTier = LLMRequest["tier"];

/**
 * Models used when writing moves to another provider because the configured one is out of credit.
 * Checked 2026-12-16: OpenAI's model pages list Chat Completions for all three.
 */
export const FALLBACK_MODELS: Record<string, Record<TextTier, string>> = {
  openai: { fast: "gpt-6-luna", writer: "gpt-6.2-sol", flagship: "gpt-6.3-astra" },
  gemini: { fast: GEMINI_DEFAULT_TEXT_MODEL, writer: GEMINI_DEFAULT_TEXT_MODEL, flagship: GEMINI_DEFAULT_TEXT_MODEL },
};

/** After a provider reports no credit, skip it for this long instead of asking again on every call. */
export const CREDIT_COOLDOWN_MS = 10 * 60_000;
const outOfCredit = new Map<string, number>();

export function resetCreditState(): void {
  outOfCredit.clear();
}

async function spentSince(since: Date): Promise<number> {
  const [row] = await getDb()
    .select({ total: sql<number>`coalesce(sum(${schema.usage.costUsd}), 0)` })
    .from(schema.usage)
    .where(gte(schema.usage.at, since));
  return Number(row?.total ?? 0);
}

async function guardBudget(): Promise<void> {
  const s = await getSettings();
  const now = new Date();
  const day = new Date(now.getTime() - 24 * 3600_000);
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  if ((await spentSince(day)) >= s.budgets.dailyUsd) throw new BudgetExceededError("daily AI budget reached");
  if ((await spentSince(month)) >= s.budgets.monthlyUsd) throw new BudgetExceededError("monthly AI budget reached");
}

async function recordUsage(row: { provider: string; model: string; purpose: string; inputTokens?: number; outputTokens?: number; images?: number; costUsd: number }) {
  try {
    await getDb().insert(schema.usage).values(row);
  } catch (err) {
    logger.warn({ err }, "usage insert failed");
  }
}

async function completeOn(name: string, model: string, req: LLMRequest): Promise<string> {
  const p = current().llm[name];
  if (!p) throw new Error(`LLM provider ${name} not configured`);
  const res = await p.complete({ ...req, model });
  await recordUsage({
    provider: name,
    model,
    purpose: req.purpose,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    costUsd: tokenCost(model, res.inputTokens, res.outputTokens),
  });
  return res.text;
}

/**
 * Run a completion on the tier configured in settings.models. When that provider is out of credit, the same
 * request goes to the next provider in settings.models.creditFallback that has a key (an empty list turns this off).
 */
export async function llmComplete(req: LLMRequest): Promise<string> {
  await guardBudget();
  const s = await getSettings();
  const { provider: primary, model } = s.models[req.tier];
  const now = Date.now();
  const coolingDown = (outOfCredit.get(primary) ?? 0) > now;
  const backups = s.models.creditFallback.filter((n) => n !== primary && current().llm[n] && FALLBACK_MODELS[n]);

  let lastErr: unknown;
  if (!coolingDown || backups.length === 0) {
    try {
      return await completeOn(primary, model, req);
    } catch (err) {
      if (!isCreditError(err) || backups.length === 0) throw err;
      outOfCredit.set(primary, Date.now() + CREDIT_COOLDOWN_MS);
      lastErr = err;
    }
  } else {
    lastErr = new Error(`${primary} 400: credit balance is too low (skipped for now)`);
  }

  for (const name of backups) {
    if ((outOfCredit.get(name) ?? 0) > Date.now()) continue;
    const fbModel = FALLBACK_MODELS[name]![req.tier];
    try {
      const text = await completeOn(name, fbModel, req);
      logger.warn({ from: primary, to: name, model: fbModel, purpose: req.purpose }, "out of credit: used the backup provider");
      if (!coolingDown) {
        await recordEvent({ type: "ai.fallback", level: "warn", data: { from: primary, to: name, model: fbModel, purpose: req.purpose } });
      }
      return text;
    } catch (err) {
      if (!isCreditError(err)) throw err;
      outOfCredit.set(name, Date.now() + CREDIT_COOLDOWN_MS);
      lastErr = err;
    }
  }
  throw lastErr;
}

/** Whether something can look at pictures and videos right now. */
export function canDescribeMedia(): boolean {
  return Boolean(current().vision);
}

/**
 * Describe pictures or a video in plain text (Gemini). Counted in usage like any other model call and stopped by
 * the same daily and monthly budgets. Returns null when no provider can look at media.
 */
export async function describeMedia(prompt: string, media: MediaInput[], opts: { maxTokens?: number } = {}): Promise<string | null> {
  const v = current().vision;
  if (!v || media.length === 0) return null;
  await guardBudget();
  const res = await v.describe({ prompt, media, model: GEMINI_DEFAULT_TEXT_MODEL, maxTokens: opts.maxTokens ?? 1500 });
  await recordUsage({
    provider: v.name,
    model: res.model,
    purpose: "media",
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    costUsd: tokenCost(res.model, res.inputTokens, res.outputTokens),
  });
  return res.text.trim() || null;
}

/** Pull the first JSON object or array out of model text. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced?.[1] ?? text;
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error("no JSON in model output");
  const open = body[start];
  const close = open === "{" ? "}" : "]";
  const end = body.lastIndexOf(close);
  return JSON.parse(body.slice(start, end + 1));
}

/** Completion that must return JSON matching `schema`. Retries once with the parse error. */
export async function llmJson<T>(req: LLMRequest, schemaZ: z.ZodType<T>): Promise<T> {
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const messages = attempt === 0 ? req.messages : [...req.messages, { role: "user" as const, content: `Your last answer was not valid: ${lastErr}. Reply with JSON only.` }];
    const text = await llmComplete({ ...req, messages });
    try {
      return schemaZ.parse(extractJson(text));
    } catch (err) {
      lastErr = err instanceof Error ? err.message.slice(0, 500) : String(err);
    }
  }
  throw new Error(`model did not return valid JSON for ${req.purpose}: ${lastErr}`);
}

export async function embedTexts(texts: string[]): Promise<number[][] | null> {
  const p = current().embed;
  if (!p || texts.length === 0) return null;
  const s = await getSettings();
  try {
    return await p.embed(texts, s.models.embeddings.model);
  } catch (err) {
    logger.warn({ err }, "embedding failed, falling back to text similarity");
    return null;
  }
}

/** Model used when background art moves to another provider because the configured one failed. */
export const IMAGE_FALLBACK_MODELS: Record<string, string> = {
  openai: "gpt-image-2.5-flare",
  gemini: "gemini-nano-banana-3",
};

/**
 * Background art on the provider in settings.models.image. When that one fails (no quota, refused, down), the
 * same request goes to the next provider in settings.models.imageFallback that has a key (an empty list turns
 * this off). Only a failure on every provider throws, with the configured provider's error.
 */
export async function generateImage(req: Omit<ImageRequest, "model">): Promise<{ data: Buffer; mime: string; provider: string; model: string }> {
  await guardBudget();
  const s = await getSettings();
  const { provider: primary, model } = s.models.image;
  const backups = (s.models.imageFallback ?? [])
    .filter((n) => n !== primary && current().image[n] && IMAGE_FALLBACK_MODELS[n])
    .map((n) => ({ name: n, model: IMAGE_FALLBACK_MODELS[n]! }));
  const tries = current().image[primary] ? [{ name: primary, model }, ...backups] : backups;
  if (tries.length === 0) throw new Error(`image provider ${primary} not configured`);

  let firstErr: unknown = current().image[primary] ? undefined : new Error(`image provider ${primary} not configured`);
  for (const t of tries) {
    try {
      const out = await current().image[t.name]!.generate({ ...req, model: t.model });
      // The provider may have answered on a different model than asked (Gemini steps down when a model is
      // unavailable), so the cost follows the model that actually made the picture.
      const used = out.model ?? t.model;
      await recordUsage({
        provider: t.name,
        model: used,
        purpose: "image",
        images: 1,
        inputTokens: out.tokens ? out.tokens.textIn + out.tokens.imageIn : 0,
        outputTokens: out.tokens?.out ?? 0,
        costUsd: imageCost(used, out.tokens),
      });
      if (t.name !== primary) {
        const why = firstErr instanceof Error ? firstErr.message.slice(0, 300) : String(firstErr ?? "");
        logger.warn({ from: primary, to: t.name, model: t.model, err: why }, "image provider failed: used the backup");
        await recordEvent({ type: "image.fallback", level: "warn", data: { from: primary, to: t.name, model: t.model, error: why } });
      }
      return { data: out.data, mime: out.mime, provider: t.name, model: used };
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      firstErr ??= err;
      logger.warn({ provider: t.name, model: t.model, err: err instanceof Error ? err.message.slice(0, 300) : String(err) }, "image attempt failed");
    }
  }
  throw firstErr;
}

export async function webResearch(query: string, opts: { recencyDays?: number } = {}) {
  const p = current().search;
  if (!p) return { notes: "", sources: [] };
  await guardBudget();
  return p.research(query, opts);
}
