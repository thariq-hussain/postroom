/**
 * What each paid call costs, in USD. Feeds the Usage screen and the daily and monthly budget guard.
 *
 * Sources, checked 2026-12-17:
 * - Claude and OpenAI text: the providers' price pages (rounded).
 * - Gemini 3.8 Flash: $0.75 in / $3.75 out per million tokens until 2026-12-31, then $1.50 / $7.50.
 * - Nano Banana 3 and 2.1: $0.0504 per 2K image (Postroom asks for 2K). gemini-3.1-flash-image: $0.101 per 2K image.
 * - gpt-image-2.5-flare: $5 text in, $8 image in, $30 image out per million tokens.
 * - X API (pay per use): post create $0.015, post create with a link $0.20, post read $0.005 per post returned,
 *   user read $0.010 per user returned, media metadata $0.005, interaction delete $0.010. Media upload has no price line. Reads of the same post or user are charged once
 *   per UTC day.
 */

type TokenPrice = { in: number; out: number };

const TOKEN_PRICES: Record<string, TokenPrice> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-opus-5-5": { in: 4, out: 20 },
  "gpt-6-luna": { in: 0.1, out: 0.5 },
  "gpt-6.2-sol": { in: 2, out: 10 },
  "gpt-6.3-astra": { in: 8, out: 40 },
  "gemini-3.5-flash": { in: 1.5, out: 9 },
  "agent:fast": { in: 3, out: 15 },
};

const GEMINI_38_PRICE_RISE = Date.UTC(2027, 0, 1);

/** Unknown models are priced high on purpose, so the budget guard errs on the safe side. */
export const UNKNOWN_TOKEN_PRICE: TokenPrice = { in: 3, out: 15 };

export function tokenPrice(model: string, at: Date = new Date()): TokenPrice {
  if (model === "gemini-3.8-flash") return at.getTime() < GEMINI_38_PRICE_RISE ? { in: 0.75, out: 3.75 } : { in: 1.5, out: 7.5 };
  return TOKEN_PRICES[model] ?? UNKNOWN_TOKEN_PRICE;
}

export function tokenCost(model: string, inputTokens: number, outputTokens: number, at: Date = new Date()): number {
  const p = tokenPrice(model, at);
  return (inputTokens * p.in + outputTokens * p.out) / 1e6;
}

/** Token counts an image model reported, where it reports them (OpenAI's gpt-image models do). */
export type ImageTokens = { textIn: number; imageIn: number; out: number };

const PER_IMAGE_USD: Record<string, number> = {
  "gemini-nano-banana-3": 0.0504,
  "gemini-nano-banana-2.1": 0.0504,
  "gemini-3.1-flash-image": 0.101,
  "gemini-3-pro-image": 0.134,
  "gemini-2.5-flash-image": 0.039,
};

/** gpt-image-2.5-flare at high quality when the response carries no token counts. */
const GPT_IMAGE_ESTIMATE_USD = 0.19;

export function imageCost(model: string, tokens?: ImageTokens): number {
  if (/^(gpt-image|chatgpt-image)/.test(model)) {
    if (tokens && tokens.out > 0) return (tokens.textIn * 5 + tokens.imageIn * 8 + tokens.out * 30) / 1e6;
    return GPT_IMAGE_ESTIMATE_USD;
  }
  return PER_IMAGE_USD[model] ?? 0.1;
}

export const X_PRICES = {
  postCreate: 0.015,
  postCreateWithLink: 0.2,
  postRead: 0.005,
  userRead: 0.01,
  mediaMetadata: 0.005,
  /** X lists no "Post: Delete" line; "Interaction: Delete" ($0.010) is the closest, so deletes count at that. */
  postDelete: 0.01,
} as const;

/** X charges a post that carries a URL at the higher rate. */
export function hasLink(text: string): boolean {
  return /https?:\/\/\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|app|si|ai|co|me|xyz|blog)\b(?:\/\S*)?/i.test(text);
}
