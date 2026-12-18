import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { configureProviders, generateImage, isCreditError, llmComplete, resetCreditState } from "./registry.js";
import type { ImageProvider, LLMProvider } from "./types.js";

const CREDIT = "anthropic 400: 400 Your credit balance is too low to access the Anthropic API.";

function provider(name: string, answer: (model: string) => string | Error) {
  const calls: string[] = [];
  const p: LLMProvider = {
    name,
    async complete(req) {
      calls.push(req.model);
      const a = answer(req.model);
      if (a instanceof Error) throw a;
      return { text: a, inputTokens: 10, outputTokens: 5 };
    },
  };
  return { p, calls };
}

const req = { purpose: "draft", tier: "flagship" as const, system: "s", messages: [{ role: "user" as const, content: "hi" }] };

describe("credit wording", () => {
  it("knows OpenAI's 'no credits remaining' and the older wordings", () => {
    expect(isCreditError(new Error("openai 429: You have no credits remaining. Add credits to continue."))).toBe(true);
    expect(isCreditError(new Error("insufficient_quota"))).toBe(true);
    expect(isCreditError(new Error("Your credit balance is too low to access the Anthropic API"))).toBe(true);
    expect(isCreditError(new Error("Your prepayment credits are depleted"))).toBe(true);
    expect(isCreditError(new Error("429 rate limit reached, try again in 20s"))).toBe(false);
  });
});

describe("credit fallback", () => {
  beforeEach(async () => {
    await resetTestDb();
    resetCreditState();
  });
  afterAll(closeDb);

  it("moves the request to OpenAI's matching model when Anthropic is out of credit", async () => {
    const a = provider("anthropic", () => new Error(CREDIT));
    const o = provider("openai", (m) => `openai:${m}`);
    configureProviders({ llm: { anthropic: a.p, openai: o.p }, image: {} });
    expect(await llmComplete(req)).toBe("openai:gpt-6.3-astra");
    const usage = await getDb().select().from(schema.usage);
    expect(usage.map((u) => `${u.provider}/${u.model}`)).toEqual(["openai/gpt-6.3-astra"]);
    const events = await getDb().select().from(schema.events);
    expect(events.some((e) => e.type === "ai.fallback")).toBe(true);

    // The next call skips Anthropic for a while instead of failing on it again.
    await llmComplete({ ...req, tier: "fast" });
    expect(a.calls).toHaveLength(1);
    expect(o.calls).toEqual(["gpt-6.3-astra", "gpt-6-luna"]);
  });

  it("tries Gemini after OpenAI, and throws the credit error when every account is empty", async () => {
    const a = provider("anthropic", () => new Error(CREDIT));
    const o = provider("openai", () => new Error("openai 429: You exceeded your current quota"));
    const g = provider("gemini", (m) => `gemini:${m}`);
    configureProviders({ llm: { anthropic: a.p, openai: o.p, gemini: g.p }, image: {} });
    expect(await llmComplete(req)).toMatch(/^gemini:gemini-/);

    resetCreditState();
    configureProviders({ llm: { anthropic: a.p, openai: o.p }, image: {} });
    await expect(llmComplete(req)).rejects.toThrow(/quota/);
  });

  it("leaves other errors alone and can be turned off", async () => {
    const o = provider("openai", (m) => `openai:${m}`);
    configureProviders({ llm: { anthropic: provider("anthropic", () => new Error("anthropic 529: overloaded")).p, openai: o.p }, image: {} });
    await expect(llmComplete(req)).rejects.toThrow(/overloaded/);
    expect(o.calls).toEqual([]);

    const s = await getSettings();
    await updateSetting("models", { ...s.models, creditFallback: [] });
    configureProviders({ llm: { anthropic: provider("anthropic", () => new Error(CREDIT)).p, openai: o.p }, image: {} });
    await expect(llmComplete(req)).rejects.toThrow(/credit balance/);
    expect(o.calls).toEqual([]);
  });
});

describe("image fallback", () => {
  beforeEach(async () => {
    await resetTestDb();
    resetCreditState();
  });
  afterAll(closeDb);

  function imageProvider(name: string, fail?: string) {
    const calls: string[] = [];
    const p: ImageProvider = {
      name,
      async generate(r) {
        calls.push(r.model);
        if (fail) throw new Error(fail);
        return { data: Buffer.from(name), mime: "image/png" };
      },
    };
    return { p, calls };
  }
  const img = { prompt: "a lighthouse", width: 1200, height: 630 };

  it("makes the art on OpenAI when Gemini refuses, and records it", async () => {
    const g = imageProvider("gemini", "gemini 429: Quota exceeded for metric generate_content_free_tier_requests, limit: 0");
    const o = imageProvider("openai");
    configureProviders({ llm: {}, image: { gemini: g.p, openai: o.p } });
    const out = await generateImage(img);
    expect(out).toMatchObject({ provider: "openai", model: "gpt-image-2.5-flare" });
    expect(g.calls).toEqual(["gemini-nano-banana-3"]);
    const usage = await getDb().select().from(schema.usage);
    expect(usage.map((u) => `${u.provider}/${u.model}`)).toEqual(["openai/gpt-image-2.5-flare"]);
    const events = await getDb().select().from(schema.events);
    expect(events.find((e) => e.type === "image.fallback")?.data).toMatchObject({ from: "gemini", to: "openai" });
  });

  it("uses only Gemini when it works, and throws Gemini's error when every provider fails", async () => {
    const o = imageProvider("openai");
    configureProviders({ llm: {}, image: { gemini: imageProvider("gemini").p, openai: o.p } });
    expect((await generateImage(img)).provider).toBe("gemini");
    expect(o.calls).toEqual([]);

    configureProviders({ llm: {}, image: { gemini: imageProvider("gemini", "gemini 429: quota").p, openai: imageProvider("openai", "openai 400: billing").p } });
    await expect(generateImage(img)).rejects.toThrow(/gemini 429/);
  });

  it("can be turned off", async () => {
    const s = await getSettings();
    await updateSetting("models", { ...s.models, imageFallback: [] });
    const o = imageProvider("openai");
    configureProviders({ llm: {}, image: { gemini: imageProvider("gemini", "gemini 429: quota").p, openai: o.p } });
    await expect(generateImage(img)).rejects.toThrow(/quota/);
    expect(o.calls).toEqual([]);
  });
});
