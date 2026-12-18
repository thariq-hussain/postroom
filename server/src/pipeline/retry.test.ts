import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { JOBS, testEnqueued } from "../jobs/queue.js";
import { BudgetExceededError } from "../providers/registry.js";
import { budgetMessage, creditMessage, isBudgetError, isCreditError, retryBudgetFailures, retryPost, stopMessage } from "./retry.js";

const db = () => getDb();

async function failedPost(error: string, values: Partial<typeof schema.posts.$inferInsert> = {}) {
  const [p] = await db().insert(schema.posts).values({ status: "failed", error, ...values }).returning();
  return p!;
}

describe("retryPost", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterAll(closeDb);

  it("restarts research when nothing was researched", async () => {
    const p = await failedPost("research: daily AI budget reached");
    const r = await retryPost(p.id, "web");
    expect(r.ok).toBe(true);
    expect(testEnqueued.map((j) => j.name)).toEqual([JOBS.researchStory]);
    const [after] = await db().select().from(schema.posts).where(eq(schema.posts.id, p.id));
    expect(after!.status).toBe("drafting");
    expect(after!.error).toBeNull();
  });

  it("restarts the draft from saved research", async () => {
    const p = await failedPost("draft: The daily AI budget ran out.");
    await db().insert(schema.research).values({ postId: p.id, brief: "b" });
    await retryPost(p.id, "web");
    expect(testEnqueued.map((j) => j.name)).toEqual([JOBS.draftPost]);
  });

  it("restarts only the images when the article exists", async () => {
    const p = await failedPost("images: disk full", { bodyMd: "# Hello\n\nBody" });
    await retryPost(p.id, "web");
    expect(testEnqueued.map((j) => j.name)).toEqual([JOBS.imagePost]);
  });

  it("refuses posts that are not failed", async () => {
    const [p] = await db().insert(schema.posts).values({ status: "in_review" }).returning();
    const r = await retryPost(p!.id, "web");
    expect(r).toMatchObject({ ok: false, code: "conflict" });
    expect(testEnqueued).toHaveLength(0);
  });

  it("after a budget raise, picks up only recent budget stops", async () => {
    const a = await failedPost("research: The daily AI budget ran out.");
    await failedPost("draft: model refused");
    await failedPost("research: daily AI budget reached", { updatedAt: new Date(Date.now() - 3 * 86400_000) });
    expect(await retryBudgetFailures("web")).toBe(1);
    const [after] = await db().select().from(schema.posts).where(eq(schema.posts.id, a.id));
    expect(after!.status).toBe("drafting");
  });

  it("words budget stops plainly", () => {
    const e = new BudgetExceededError("monthly AI budget reached");
    expect(isBudgetError(e)).toBe(true);
    expect(budgetMessage(e)).toMatch(/monthly AI budget ran out/);
    expect(isBudgetError(new Error("x"))).toBe(false);
  });
});

describe("credit errors", () => {
  const anthropic = new Error("anthropic 400: 400 Your credit balance is too low to access the Anthropic API.");
  const openai = new Error("openai 429: You exceeded your current quota, please check your plan and billing details.");

  it("recognises an empty account and names the provider", () => {
    expect(isCreditError(anthropic)).toBe(true);
    expect(isCreditError(openai)).toBe(true);
    expect(isCreditError(new Error("anthropic 529: overloaded"))).toBe(false);
    expect(creditMessage(anthropic)).toBe("Your Anthropic account is out of credit. Add credit on its billing page, then press Try again.");
    expect(creditMessage(openai)).toMatch(/^Your OpenAI account/);
    expect(creditMessage(new Error("credit balance is too low"))).toMatch(/^Your AI provider account/);
  });

  it("stopMessage covers the budget and credit, and nothing else", () => {
    expect(stopMessage(anthropic)).toMatch(/out of credit/);
    expect(stopMessage(new BudgetExceededError("daily AI budget reached"))).toBe(budgetMessage(new BudgetExceededError("daily AI budget reached")));
    expect(stopMessage(new Error("socket hang up"))).toBeNull();
  });
});
