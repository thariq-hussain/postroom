import { and, desc, eq, gte, ilike } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { recordEvent } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { enqueue, JOBS } from "../jobs/queue.js";
import { BudgetExceededError, isCreditError } from "../providers/registry.js";
import type { ActionResult, Via } from "../api/actions.js";

export { isCreditError };

/** Plain words for the post card when the AI budget stops a run. */
export function budgetMessage(err: BudgetExceededError): string {
  const which = /monthly/i.test(err.message) ? "monthly" : "daily";
  return `The ${which} AI budget ran out. Raise it in Settings, or wait for it to reset, then press Try again.`;
}

export function isBudgetError(err: unknown): err is BudgetExceededError {
  return err instanceof BudgetExceededError || (err instanceof Error && err.name === "BudgetExceededError");
}

const PROVIDER_NAMES: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", gemini: "Gemini", perplexity: "Perplexity" };

/** Plain words for the post card when a provider's account is out of credit. */
export function creditMessage(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  const key = /\b(anthropic|openai|gemini|perplexity)\b/i.exec(m)?.[1]?.toLowerCase();
  const name = key ? PROVIDER_NAMES[key] : "AI provider";
  return `Your ${name} account is out of credit. Add credit on its billing page, then press Try again.`;
}

/** Why a run stopped, in plain words, when an automatic retry can't help: the AI budget or a provider's credit. */
export function stopMessage(err: unknown): string | null {
  if (isBudgetError(err)) return budgetMessage(err);
  if (isCreditError(err)) return creditMessage(err);
  return null;
}

type Step = "research" | "draft" | "images";

/** Where a failed post picks up again: the step named at the start of its error, if what it needs is there. */
async function restartStep(post: typeof schema.posts.$inferSelect): Promise<Step> {
  const failed = (post.error ?? "").split(":")[0]?.trim();
  const db = getDb();
  if (failed === "images" && post.bodyMd.trim()) return "images";
  if (failed === "draft" || failed === "images") {
    const [byPost] = await db.select({ id: schema.research.id }).from(schema.research).where(eq(schema.research.postId, post.id)).limit(1);
    const [byStory] = post.storyId
      ? await db.select({ id: schema.research.id }).from(schema.research).where(eq(schema.research.storyId, post.storyId)).limit(1)
      : [];
    if (byPost || byStory) return "draft";
  }
  return "research";
}

/** Start a failed post again from the step that failed. Nothing already published is touched. */
export async function retryPost(postId: number, via: Via): Promise<ActionResult> {
  const db = getDb();
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) return { ok: false, code: "not_found", message: "Post not found." };
  if (post.status !== "failed") return { ok: false, code: "conflict", message: "Only a post that stopped can be tried again." };
  const [pub] = await db.select({ id: schema.publications.id }).from(schema.publications).where(eq(schema.publications.postId, postId)).limit(1);
  if (pub) return { ok: false, code: "conflict", message: "This post already has publications. Retry those from the queue instead." };

  const step = await restartStep(post);
  await db.update(schema.posts).set({ status: "drafting", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  const job = step === "images" ? JOBS.imagePost : step === "draft" ? JOBS.draftPost : JOBS.researchStory;
  await enqueue(job, { postId });
  await recordEvent({ actor: via, type: "post.retried", entity: "post", entityId: postId, data: { step } });
  return { ok: true, message: step === "research" ? "Starting again from research." : step === "draft" ? "Writing it again from the research." : "Making the images again." };
}

/** After the budget goes up, pick up posts that stopped on the budget in the last day. */
export async function retryBudgetFailures(via: Via): Promise<number> {
  const db = getDb();
  const since = new Date(Date.now() - 24 * 3600_000);
  const rows = await db
    .select({ id: schema.posts.id })
    .from(schema.posts)
    .where(and(eq(schema.posts.status, "failed"), gte(schema.posts.updatedAt, since), ilike(schema.posts.error, "%budget%")))
    .orderBy(desc(schema.posts.updatedAt))
    .limit(5);
  let n = 0;
  for (const r of rows) {
    const res = await retryPost(r.id, via).catch((err) => {
      logger.warn({ err, postId: r.id }, "budget retry failed");
      return null;
    });
    if (res?.ok) n++;
  }
  return n;
}
