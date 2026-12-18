import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import type { Platform, QualityReport } from "../db/schema.js";
import { getSettings } from "../lib/settings.js";
import { finishEditRun, startEditRun } from "../lib/edit-runs.js";
import { recordEvent } from "../lib/events.js";
import { enqueue, JOBS } from "../jobs/queue.js";
import { voidChangedApprovals } from "./approve.js";
import { PLATFORM_NAMES } from "./notifier.js";
import { llmJson } from "../providers/registry.js";
import { voiceExamples } from "./learn.js";
import { editArticleSystem, editArticleUser } from "./prompts/edit.js";
import { ArticleOut, finalizeArticle, writeVariantsDetailed, type VariantChange } from "./write.js";

type Target = Platform | "article" | "all";

function articleText(p: { title: string; bodyMd: string }): string {
  return `# ${p.title}\n\n${p.bodyMd}`;
}

/** Swap the code_rules check and the article-level hard failures, keep variant entries. */
function mergeArticleQuality(q: QualityReport | null, check: QualityReport["checks"][number], hard: string[]): QualityReport {
  const base: QualityReport = q ?? { overall: 0, checks: [], hardFailures: [] };
  const checks = [...base.checks.filter((c) => c.name !== "code_rules"), check];
  const hardFailures = [...base.hardFailures.filter((h) => h.startsWith("variant_")), ...hard];
  const overall = Math.round(checks.reduce((a, c) => a + c.score, 0) / checks.length);
  return { overall, checks, hardFailures };
}

/**
 * Apply the owner's edit instruction to the article, one platform, or everything.
 * Logs edit_events (before/after), bumps versions, revokes approvals and queues a fresh review card.
 */
export async function editPost(postId: number, target: Target, instruction: string, via: "telegram" | "web"): Promise<void> {
  const text = instruction.trim();
  if (!text) throw new Error("edit instruction is empty");
  // Shown on the post page as "rewriting" until it lands or fails, whichever way the edit was asked for.
  startEditRun(postId, { target, instruction: text, via });
  try {
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    if (!post) throw new Error(`post ${postId} not found`);
    await editPostNow(post, postId, target, text, via);
    finishEditRun(postId);
  } catch (err) {
    finishEditRun(postId, { error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

async function editPostNow(post: typeof schema.posts.$inferSelect, postId: number, target: Target, text: string, via: "telegram" | "web"): Promise<void> {
  const db = getDb();

  const settings = await getSettings();
  const [research] = await db
    .select()
    .from(schema.research)
    .where(eq(schema.research.postId, postId))
    .orderBy(sql`${schema.research.id} desc`)
    .limit(1);
  const facts = research?.facts ?? [];
  const logged: { platform: Platform | "article"; before: string; after: string }[] = [];

  try {
    const editsArticle = target === "article" || target === "all" || target === "blog";
    if (editsArticle) {
      const examples = await voiceExamples(4, post.title);
      const out = await llmJson(
        {
          purpose: "edit",
          tier: "writer",
          system: editArticleSystem(settings.profile, examples),
          messages: [
            {
              role: "user",
              content: editArticleUser({
                instruction: text,
                article: { title: post.title, bodyMd: post.bodyMd, seoDescription: post.seoDescription, tags: post.tags },
                facts,
              }),
            },
          ],
          maxTokens: 10000,
        },
        ArticleOut,
      );
      const allowedUrls = [...facts.map((f) => f.sourceUrl), ...(research?.sources ?? []).map((s) => s.url)];
      const final = finalizeArticle(out, { bannedPhrases: settings.profile.bannedPhrases, allowedUrls });
      await db
        .update(schema.posts)
        .set({
          title: final.article.title,
          bodyMd: final.article.bodyMd,
          seoDescription: final.article.seoDescription,
          tags: final.article.tags,
          quality: mergeArticleQuality(post.quality, final.check, final.hardFailures),
          updatedAt: new Date(),
        })
        .where(eq(schema.posts.id, postId));
      logged.push({ platform: "article", before: articleText(post), after: articleText(final.article) });

      // Variants follow the new article. With "all" the instruction also applies to each of them.
      const changes: VariantChange[] = await writeVariantsDetailed(postId, undefined, target === "all" ? { instruction: text, useCurrent: true } : {});
      if (target === "all") for (const c of changes) if (c.platform !== "blog") logged.push(c);
    } else {
      const [variant] = await db
        .select()
        .from(schema.variants)
        .where(and(eq(schema.variants.postId, postId), eq(schema.variants.platform, target)));
      if (!variant) throw new Error(`post ${postId} has no ${target} variant`);
      const changes = await writeVariantsDetailed(postId, [target], { instruction: text, useCurrent: true });
      logged.push(...changes);
    }

    await db.update(schema.posts).set({ version: sql`${schema.posts.version} + 1`, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
    if (logged.length) {
      await db.insert(schema.editEvents).values(
        logged.map((l) => ({ postId, platform: l.platform, instruction: text, before: l.before, after: l.after, via })),
      );
    }
    // Any edit voids the approvals, and with them anything still scheduled (it would only fail at its time).
    const revoked = await voidChangedApprovals(postId, {
      cause: `${target} edited via ${via}`,
      label: target === "all" ? "edited" : target === "article" ? "article edited" : `${PLATFORM_NAMES[target]} text edited`,
      always: true,
      actor: via,
    });

    await recordEvent({
      actor: via,
      type: "post.edited",
      entity: "post",
      entityId: postId,
      data: { target, instruction: text.slice(0, 500), changed: logged.map((l) => l.platform), approvalsRevoked: revoked.approvals, publicationsCancelled: revoked.cancelled.length },
    });
    await enqueue(JOBS.reviewSend, { postId });
  } catch (err) {
    await recordEvent({
      actor: via,
      type: "post.edit_failed",
      entity: "post",
      entityId: postId,
      level: "error",
      data: { target, error: (err instanceof Error ? err.message : String(err)).slice(0, 500) },
    });
    throw err;
  }
}
