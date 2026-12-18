import { approveWithArt } from "../pipeline/approve-art.js";
import { isCancelled } from "../pipeline/cancelled.js";
import { stepsFor, typicalStepMs } from "../lib/progress.js";
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import { PLATFORMS, POST_STATUSES, STORY_STATUSES } from "../db/schema.js";
import { recordEvent } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { getSettings } from "../lib/settings.js";
import { createManualPost, pickStory, skipStory } from "../pipeline/pick.js";
import { createSharedPost, previewShare } from "../pipeline/share/index.js";
import { editPost } from "../pipeline/edit.js";
import { retryPost } from "../pipeline/retry.js";
import { deletePublication, editPublication, manageInfo } from "../pipeline/manage.js";
import { ApprovalBlockedError, approvePost, contentHashFor, revokeApprovals, setSchedule } from "../pipeline/approve.js";
import { postLock, PUBLISHING_NOW_MESSAGE } from "../pipeline/post-lock.js";
import { PLATFORM_NAMES } from "../pipeline/notifier.js";
import { suggestedTimesFor } from "../schedule/data.js";
import { regenerateImages, selectBackground } from "../images/index.js";
import { clearFailedPublications, clearPublication, editBlocked, getPost, markPublished, retryPublication, skipPost } from "./actions.js";
import { conflict, HttpError, IdParams, notFound, unwrap } from "./http.js";
import {
  deskPosts,
  queueHealth,
  recentPublications,
  shortlistedStories,
  storiesSeenToday,
  deskStats,
  publicationDryRunSql,
  publicationReasonSql,
  settleQueuedMode,
  spendSummary,
  summarizePosts,
  upcomingPublications,
  withMetrics,
} from "./queries.js";
import { isPaused } from "./runtime.js";
import { editRun, editRunning } from "../lib/edit-runs.js";
import { postPerformance } from "./performance.js";
import { finishImagesRun, imageWorkSince, imagesRun, startImagesRun, type ImagesRun } from "../lib/image-runs.js";
import { botStatus } from "../telegram/transport.js";

const Paging = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
};

export { TOP_FLOOR, TOP_SCORE, TOP_SHARE, topScoreCutoff } from "../lib/top-stories.js";
import { topScoreCutoff } from "../lib/top-stories.js";
const StoriesQuery = z.object({
  status: z.enum(STORY_STATUSES).optional(),
  q: z.string().max(200).optional(),
  /** score (default): highest score first, unscored last, newest first within a score. newest: as found. */
  sort: z.enum(["score", "newest"]).default("score"),
  /** "1" keeps only top scoring stories. */
  top: z.enum(["0", "1"]).optional(),
  ...Paging,
});
/** One status, or several separated by commas (the Published screen asks for published and partially_published). */
const PostsQuery = z.object({
  status: z
    .string()
    .max(300)
    .optional()
    .transform((v) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : []))
    .pipe(z.array(z.enum(POST_STATUSES))),
  /** Words to find in the title, seed or slug. */
  q: z.string().trim().max(120).optional(),
  ...Paging,
});

/** Lower case words joined by single hyphens, as the blog publisher requires. */
export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

const PostPatch = z
  .object({
    title: z.string().max(300).optional(),
    slug: z
      .string()
      .max(200)
      .optional()
      .transform((v) => (v === undefined ? undefined : slugify(v)))
      .refine((v) => v === undefined || v.length > 0, "Slug needs at least one letter or number"),
    bodyMd: z.string().max(200_000).optional(),
    seoDescription: z.string().max(500).optional(),
    tags: z.array(z.string().max(60)).max(20).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");

const Extras = z
  .object({
    firstComment: z.string().max(3000).optional(),
    thread: z.array(z.string().max(1000)).max(25).optional(),
    carousel: z.array(z.object({ heading: z.string().max(200), body: z.string().max(1000) })).max(20).optional(),
    hashtags: z.array(z.string().max(100)).max(30).optional(),
  })
  .strict();

const VariantPatch = z
  .object({ body: z.string().max(50_000).optional(), extras: Extras.optional(), enabled: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");

const PlatformParams = z.object({ id: IdParams.shape.id, platform: z.enum(PLATFORMS) });
const EditBody = z.object({ target: z.enum([...PLATFORMS, "article", "all"]), instruction: z.string().trim().min(1).max(2000) });
const RegenerateBody = z.object({ prompt: z.string().max(1000).optional(), style: z.string().max(1000).optional() }).strict();
const ApproveBody = z
  .object({
    platforms: z.array(z.enum(PLATFORMS)).min(1).optional(),
    at: z.coerce.date().optional(),
    /** One time per platform, e.g. the suggested times. Ignored for a platform when `at` is set. */
    times: z.partialRecord(z.enum(PLATFORMS), z.coerce.date()).optional(),
  })
  .strict();
const EditLiveBody = z.object({ text: z.string().max(60_000) });
const DeleteLiveBody = z.object({ confirm: z.literal(true) });
const RetryBody = z.object({ confirm: z.boolean().optional() });
const ClearFailedBody = z.object({ ids: z.array(z.coerce.number().int().positive()).min(1).max(200) }).strict();
const StoryPatch = z.object({ angle: z.string().max(1000) });
const SeedBody = z.object({ seed: z.string().trim().min(1).max(2000) });
const AssetPatch = z.object({ selected: z.boolean() }).strict();
const RescheduleBody = z.object({ at: z.coerce.date() }).strict();
const MarkPublishedBody = z.object({ url: z.string().url().max(2000).optional() }).strict();

/** Long AI work started from the web: runs after the response, errors go to the activity log. */
function background(label: string, entityId: number, work: () => Promise<void>): void {
  void work().catch(async (err) => {
    logger.error({ err, task: label }, "background task failed");
    await recordEvent({
      actor: "web",
      type: `${label}.failed`,
      entity: "post",
      entityId,
      level: "error",
      data: { error: err instanceof Error ? err.message : String(err) },
    });
  });
}

/** The web run if there is one, else any image work in progress (a remake from Telegram, a draft's first images). */
function currentImagesRun(postId: number): ImagesRun | null {
  const run = imagesRun(postId);
  const since = imageWorkSince(postId);
  if (run?.working || !since) return run;
  return { working: true, startedAt: since.toISOString() };
}

async function requirePost(id: number) {
  const post = await getPost(id);
  if (!post) throw notFound("Post not found.");
  return post;
}

/**
 * stale: a queued (pending) publication whose approved content no longer matches what the post would send now.
 * It will fail at its time, so the app offers its platform for approval again instead of showing it as queued.
 * A hash that can't be worked out (the variant is gone) counts as stale.
 */
export async function markStale<T extends { platform: (typeof PLATFORMS)[number]; status: string; contentHash: string }>(
  postId: number,
  pubs: T[],
): Promise<(T & { stale: boolean })[]> {
  const platforms = [...new Set(pubs.filter((p) => p.status === "pending").map((p) => p.platform))];
  const current = new Map<string, string | null>();
  if (platforms.length) {
    const settings = await getSettings();
    for (const pl of platforms) current.set(pl, await contentHashFor(postId, pl, settings).catch(() => null));
  }
  return pubs.map((p) => {
    if (p.status !== "pending") return { ...p, stale: false };
    const now = current.get(p.platform);
    return { ...p, stale: !now || now !== p.contentHash };
  });
}

/** Changes of what a post sends: refused while anything of it is out, may be out or is being sent. */
async function requireEditable(post: { id: number }) {
  const blocked = await editBlocked(post.id);
  if (blocked) throw conflict(blocked);
}

/** Approve and revoke: refused only while a publication of the post is being sent right now. */
async function requireNotPublishing(postId: number) {
  if ((await postLock(postId, "approve")) === "publishing") throw conflict(PUBLISHING_NOW_MESSAGE, { code: "publishing_now" });
}

export async function postRoutes(app: FastifyInstance): Promise<void> {
  const db = () => getDb();

  // --- dashboard ------------------------------------------------------------------------------
  app.get("/dashboard", async () => {
    const [shortlist, inReview, scheduled, queue, settings, spend, paused, newToday, stats] = await Promise.all([
      shortlistedStories(),
      deskPosts(),
      upcomingPublications(20),
      queueHealth(),
      getSettings(),
      spendSummary(),
      isPaused(),
      storiesSeenToday(),
      deskStats(),
    ]);
    return {
      today: { shortlist, inReview, scheduled, newToday, ...stats },
      health: { queue, bot: botStatus(), dryRun: loadConfig().DRY_RUN, killSwitch: settings.platforms.killSwitch, paused },
      spend,
    };
  });

  // --- stories --------------------------------------------------------------------------------
  app.get("/stories", async (req) => {
    const q = StoriesQuery.parse(req.query);
    const where: SQL[] = [];
    if (q.status) where.push(eq(schema.stories.status, q.status));
    const topCutoff = await topScoreCutoff();
    if (q.top === "1") where.push(gte(schema.stories.score, topCutoff));
    if (q.q) {
      const like = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where.push(or(ilike(schema.stories.title, like), ilike(schema.stories.summary, like))!);
    }
    const cond = where.length ? and(...where) : undefined;
    const [items, [total]] = await Promise.all([
      db()
        .select()
        .from(schema.stories)
        .where(cond)
        .orderBy(
          ...(q.sort === "score" ? [sql`${schema.stories.score} desc nulls last`] : []),
          desc(schema.stories.firstSeenAt),
          desc(schema.stories.id),
        )
        .limit(q.limit)
        .offset(q.offset),
      db().select({ n: count() }).from(schema.stories).where(cond),
    ]);
    return { items, total: total?.n ?? 0, topCutoff };
  });

  app.get("/stories/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [story] = await db().select().from(schema.stories).where(eq(schema.stories.id, id));
    if (!story) throw notFound("Story not found.");
    const items = await db()
      .select({
        id: schema.items.id,
        sourceId: schema.items.sourceId,
        url: schema.items.url,
        canonicalUrl: schema.items.canonicalUrl,
        title: schema.items.title,
        summary: schema.items.summary,
        author: schema.items.author,
        publishedAt: schema.items.publishedAt,
        sourceScore: schema.items.sourceScore,
        storyId: schema.items.storyId,
        createdAt: schema.items.createdAt,
        sourceName: schema.sources.name,
      })
      .from(schema.items)
      .leftJoin(schema.sources, eq(schema.sources.id, schema.items.sourceId))
      .where(eq(schema.items.storyId, id))
      .orderBy(desc(schema.items.publishedAt));
    return { ...story, items };
  });

  // Change the angle the owner wants to take on a story. A draft already being written from it takes the new angle too.
  app.patch("/stories/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { angle } = StoryPatch.parse(req.body);
    const [story] = await db().select({ id: schema.stories.id }).from(schema.stories).where(eq(schema.stories.id, id));
    if (!story) throw notFound("Story not found.");
    const value = angle.trim() || null;
    await db().update(schema.stories).set({ angle: value }).where(eq(schema.stories.id, id));
    const drafts = await db()
      .update(schema.posts)
      .set({ angle: value, updatedAt: new Date() })
      .where(and(eq(schema.posts.storyId, id), eq(schema.posts.status, "drafting")))
      .returning({ id: schema.posts.id });
    await recordEvent({ type: "story.angle_edited", entity: "story", entityId: id, data: { drafts: drafts.map((d) => d.id) } });
    return { angle: value, draftIds: drafts.map((d) => d.id) };
  });

  app.post("/stories/:id/pick", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [story] = await db().select().from(schema.stories).where(eq(schema.stories.id, id));
    if (!story) throw notFound("Story not found.");
    return { postId: await pickStory(id, "web") };
  });

  app.post("/stories/:id/skip", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [story] = await db().select().from(schema.stories).where(eq(schema.stories.id, id));
    if (!story) throw notFound("Story not found.");
    await skipStory(id, "web");
    return { ok: true };
  });

  // --- posts ----------------------------------------------------------------------------------
  app.post("/posts", async (req) => {
    const { seed } = SeedBody.parse(req.body);
    return { postId: await createManualPost(seed, "web") };
  });

  // Something shared to Postroom from the phone's share sheet (a link, words, or both).
  const ShareBody = z.object({
    title: z.string().max(2000).nullish(),
    text: z.string().max(8000).nullish(),
    url: z.string().max(4000).nullish(),
  });
  app.post("/share", async (req) => {
    const body = ShareBody.parse(req.body ?? {});
    try {
      return await createSharedPost(body);
    } catch (err) {
      if (err instanceof Error && err.message === "nothing was shared") throw new HttpError(400, "Nothing came with the share.");
      throw err;
    }
  });
  /** Read a link the way a share would, without making a post (for checking a reader). */
  app.post("/share/preview", async (req) => previewShare(ShareBody.parse(req.body ?? {})));

  app.get("/posts", async (req) => {
    const q = PostsQuery.parse(req.query);
    const byStatus = q.status.length === 1 ? eq(schema.posts.status, q.status[0]!) : q.status.length > 1 ? inArray(schema.posts.status, q.status) : undefined;
    const like = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
    const bySearch = like ? or(ilike(schema.posts.title, like), ilike(schema.posts.seed, like), ilike(schema.posts.slug, like)) : undefined;
    const cond = byStatus && bySearch ? and(byStatus, bySearch) : (byStatus ?? bySearch);
    const [rows, [total]] = await Promise.all([
      db().select().from(schema.posts).where(cond).orderBy(desc(schema.posts.updatedAt), desc(schema.posts.id)).limit(q.limit).offset(q.offset),
      db().select({ n: count() }).from(schema.posts).where(cond),
    ]);
    return { items: await summarizePosts(rows, { publications: true }), total: total?.n ?? 0 };
  });

  // How one post did on each platform: latest numbers, how they grew, and platform extras. Reads only.
  app.get("/posts/:id/performance", async (req) => {
    const { id } = IdParams.parse(req.params);
    await requirePost(id);
    return postPerformance(id);
  });

  app.get("/posts/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const post = await requirePost(id);
    const researchCond = post.storyId
      ? or(eq(schema.research.postId, id), eq(schema.research.storyId, post.storyId))
      : eq(schema.research.postId, id);
    const [variants, assets, research, approvals, publications] = await Promise.all([
      db().select().from(schema.variants).where(eq(schema.variants.postId, id)).orderBy(asc(schema.variants.id)),
      db().select().from(schema.assets).where(eq(schema.assets.postId, id)).orderBy(asc(schema.assets.kind), asc(schema.assets.position), desc(schema.assets.id)),
      db().select().from(schema.research).where(researchCond).orderBy(desc(schema.research.createdAt)).limit(1),
      db().select().from(schema.approvals).where(eq(schema.approvals.postId, id)).orderBy(desc(schema.approvals.approvedAt)),
      db()
        .select({
          id: schema.publications.id,
          postId: schema.publications.postId,
          variantId: schema.publications.variantId,
          postTitle: schema.posts.title,
          platform: schema.publications.platform,
          idempotencyKey: schema.publications.idempotencyKey,
          contentHash: schema.publications.contentHash,
          status: schema.publications.status,
          runAt: schema.publications.runAt,
          externalId: schema.publications.externalId,
          url: schema.publications.url,
          error: schema.publications.error,
          dryRun: publicationDryRunSql,
          reason: publicationReasonSql,
          attempts: schema.publications.attempts,
          publishedAt: schema.publications.publishedAt,
          progress: schema.publications.progress,
          clearedAt: schema.publications.clearedAt,
          createdAt: schema.publications.createdAt,
        })
        .from(schema.publications)
        .innerJoin(schema.posts, eq(schema.posts.id, schema.publications.postId))
        .where(eq(schema.publications.postId, id))
        .orderBy(asc(schema.publications.id))
        .then(settleQueuedMode)
        .then(withMetrics),
    ]);
    const { reviewMessageIds: _ids, ...rest } = post;
    return {
      ...rest,
      variants,
      assets,
      research: research[0] ?? null,
      approvals,
      publications: await markStale(id, publications),
      quality: post.quality,
      imagesRun: currentImagesRun(id),
      editRun: editRun(id),
    };
  });

  app.patch("/posts/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const patch = PostPatch.parse(req.body);
    const post = await requirePost(id);
    await requireEditable(post);
    const [updated] = await db()
      .update(schema.posts)
      .set({ ...patch, version: post.version + 1, updatedAt: new Date() })
      .where(eq(schema.posts.id, id))
      .returning();
    if (patch.bodyMd !== undefined && patch.bodyMd !== post.bodyMd) {
      await db().insert(schema.editEvents).values({ postId: id, platform: "article", before: post.bodyMd, after: patch.bodyMd, via: "web" });
    }
    await revokeApprovals(id, "article edited in web", { label: "article edited", notify: true, actor: "web" });
    await recordEvent({ actor: "web", type: "post.edited", entity: "post", entityId: id, data: { fields: Object.keys(patch) } });
    const { reviewMessageIds: _ids, ...out } = (await getPost(id)) ?? updated!;
    return out;
  });

  app.patch("/posts/:id/variants/:platform", async (req) => {
    const { id, platform } = PlatformParams.parse(req.params);
    const patch = VariantPatch.parse(req.body);
    const post = await requirePost(id);
    await requireEditable(post);
    const [variant] = await db()
      .select()
      .from(schema.variants)
      .where(and(eq(schema.variants.postId, id), eq(schema.variants.platform, platform)));
    if (!variant) throw notFound("No draft for that platform.");
    const contentChanged = (patch.body !== undefined && patch.body !== variant.body) || patch.extras !== undefined;
    const [updated] = await db()
      .update(schema.variants)
      .set({
        ...(patch.body !== undefined ? { body: patch.body } : {}),
        ...(patch.extras !== undefined ? { extras: patch.extras } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(contentChanged ? { version: variant.version + 1 } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.variants.id, variant.id))
      .returning();
    if (patch.body !== undefined && patch.body !== variant.body) {
      await db().insert(schema.editEvents).values({ postId: id, platform, before: variant.body, after: patch.body, via: "web" });
    }
    await revokeApprovals(id, `${platform} variant edited in web`, { label: `${PLATFORM_NAMES[platform]} text edited`, notify: true, actor: "web" });
    await recordEvent({ actor: "web", type: "variant.edited", entity: "post", entityId: id, data: { platform, fields: Object.keys(patch) } });
    return updated;
  });

  // Live drafting progress, polled by the post page every second or two while it drafts.
  app.get("/posts/:id/progress", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [row] = await db().select({ status: schema.posts.status, updatedAt: schema.posts.updatedAt }).from(schema.posts).where(eq(schema.posts.id, id));
    if (!row) throw notFound("Post not found.");
    const [steps, typicalMs] = await Promise.all([stepsFor(id), typicalStepMs()]);
    return { status: row.status, steps, typicalMs, now: new Date().toISOString() };
  });

  app.post("/posts/:id/edit", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { target, instruction } = EditBody.parse(req.body);
    const post = await requirePost(id);
    await requireEditable(post);
    if (post.status === "drafting") throw conflict("Still drafting. Try again when the draft is ready.");
    if (editRunning(id)) throw conflict("The writer is still on your last edit. Try again when it lands.");
    // editPost queues review.send, so Telegram gets a fresh card when it is done.
    background("post.ai_edit", id, () => editPost(id, target, instruction, "web"));
    return { ok: true };
  });

  app.post("/posts/:id/images/regenerate", async (req) => {
    const { id } = IdParams.parse(req.params);
    const opts = RegenerateBody.parse(req.body ?? {});
    const post = await requirePost(id);
    await requireEditable(post);
    const running = currentImagesRun(id);
    if (running?.working) return { ok: true, run: running };
    const run = startImagesRun(id);
    background("images.regenerate", id, async () => {
      try {
        const r = await regenerateImages(id, opts);
        finishImagesRun(id, { made: r.made, ...(r.made === 0 ? { error: r.errors[0] ?? "No new art was made." } : {}) });
      } catch (err) {
        finishImagesRun(id, { made: 0, error: err instanceof Error ? err.message : String(err) });
        throw err;
      }
    });
    return { ok: true, run };
  });

  app.patch("/assets/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { selected } = AssetPatch.parse(req.body);
    const [asset] = await db().select().from(schema.assets).where(eq(schema.assets.id, id));
    if (!asset) throw notFound("Image not found.");
    await requireEditable(await requirePost(asset.postId));
    if (selected && (asset.kind === "background_wide" || asset.kind === "background_tall")) {
      // A background is one of several options: choosing it unselects the others and re-renders every size.
      if (!asset.selected) {
        await selectBackground(id);
        await revokeApprovals(asset.postId, "background changed", { label: "new background picked", notify: true, actor: "web" });
      }
      const [row] = await db().select().from(schema.assets).where(eq(schema.assets.id, id));
      return row;
    }
    const [updated] = await db().update(schema.assets).set({ selected }).where(eq(schema.assets.id, id)).returning();
    if (selected !== asset.selected) await revokeApprovals(asset.postId, "image selection changed", { label: "image selection changed", notify: true, actor: "web" });
    return updated;
  });

  /** Best times to post each platform of this post, with the reason for each. */
  app.get("/posts/:id/suggested-times", async (req) => {
    const { id } = IdParams.parse(req.params);
    const out = await suggestedTimesFor(id);
    if (!out) throw notFound("Post not found.");
    return out;
  });

  app.post("/posts/:id/approve", async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = ApproveBody.parse(req.body ?? {});
    const post = await requirePost(id);
    // Only a platform being sent right now blocks: approvePost leaves out the platforms that are (or may be) out.
    await requireNotPublishing(id);
    if (post.status === "drafting") throw conflict("Still drafting. Approve once the draft is ready.");
    if (post.status === "skipped") throw conflict("This post was skipped.");
    try {
      const res = await approveWithArt(id, {
        via: "web",
        ...(body.platforms ? { platforms: body.platforms } : {}),
        ...(body.at ? { at: body.at } : {}),
        ...(body.times && !body.at ? { times: body.times } : {}),
      });
      return { scheduled: res.scheduled, artFirst: res.artFirst };
    } catch (err) {
      // Images still being made, or a change while approving: the message says what to do, as is.
      if (err instanceof ApprovalBlockedError) throw conflict(err.message, { code: err.code });
      // approve.ts throws plain errors for states and platforms it refuses.
      throw conflict(`Can't approve: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  app.post("/posts/:id/revoke", async (req) => {
    const { id } = IdParams.parse(req.params);
    await requirePost(id);
    // Taking an approval back cancels only what has not started, so only a send in progress blocks it.
    await requireNotPublishing(id);
    await revokeApprovals(id, "revoked in web");
    return { ok: true };
  });

  app.post("/posts/:id/retry", async (req) => {
    const { id } = IdParams.parse(req.params);
    return unwrap(await retryPost(id, "web"));
  });

  app.post("/posts/:id/skip", async (req) => {
    const { id } = IdParams.parse(req.params);
    unwrap(await skipPost(id, "web"));
    return { ok: true };
  });

  // --- publications ---------------------------------------------------------------------------
  app.post("/publications/:id/retry", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { confirm } = RetryBody.parse(req.body ?? {});
    unwrap(await retryPublication(id, { via: "web", ...(confirm !== undefined ? { confirm } : {}) }));
    return { ok: true };
  });

  /** Clear a failed (or, confirmed, an unknown) publication from the queue. Nothing on the platform changes. */
  app.post("/publications/:id/clear", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { confirm } = RetryBody.parse(req.body ?? {});
    const r = await clearPublication(id, { via: "web", ...(confirm !== undefined ? { confirm } : {}) });
    unwrap(r);
    return { ok: true, message: r.message };
  });

  /** Clear these failed publications at once. Unknown ones are skipped (each needs checking). */
  app.post("/publications/clear-failed", async (req) => {
    const { ids } = ClearFailedBody.parse(req.body ?? {});
    return { ok: true, ...(await clearFailedPublications(ids, "web")) };
  });

  /** Move one scheduled publication to a new time. The approved content does not change, so the approval stands. */
  app.post("/publications/:id/reschedule", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { at } = RescheduleBody.parse(req.body);
    const [pub] = await db().select().from(schema.publications).where(eq(schema.publications.id, id));
    if (!pub) throw notFound("Publication not found.");
    if (pub.status !== "pending") throw conflict("Only a scheduled publication can move.");
    if (at.getTime() < Date.now() - 60_000) throw new HttpError(400, "That time has passed.");
    const [post] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, pub.postId));
    if (post?.status === "skipped") throw conflict("This post was skipped.");
    await setSchedule(pub.postId, pub.platform, at);
    await recordEvent({ actor: "web", type: "publication.reschedule_requested", entity: "publication", entityId: id, data: { runAt: at.toISOString() } });
    const [row] = await db().select({ id: schema.publications.id, runAt: schema.publications.runAt }).from(schema.publications).where(eq(schema.publications.id, id));
    return { ok: true, runAt: row?.runAt ?? at };
  });

  /** For an "unknown" (or failed) publication that the owner checked and found live on the platform. */
  app.post("/publications/:id/mark-published", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { url } = MarkPublishedBody.parse(req.body ?? {});
    unwrap(await markPublished(id, "web", url));
    return { ok: true };
  });

  /** What can be done to a post that already went out: edit, delete, and the current text. */
  app.get("/publications/:id/manage", async (req) => {
    const { id } = IdParams.parse(req.params);
    const info = await manageInfo(id);
    if (!info) throw notFound("Publication not found.");
    return info;
  });

  /** Change the text of a live post (LinkedIn, blog). Sent only from the owner's press in the app. */
  app.post("/publications/:id/edit-live", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { text } = EditLiveBody.parse(req.body);
    const r = await editPublication(id, text, "web");
    unwrap(r);
    return { ok: true, message: r.message };
  });

  /** Delete a live post from its platform. The app asks the owner to confirm first; the body must say so. */
  app.post("/publications/:id/delete-live", async (req) => {
    const { id } = IdParams.parse(req.params);
    DeleteLiveBody.parse(req.body);
    const r = await deletePublication(id, "web");
    unwrap(r);
    return { ok: true, message: r.message };
  });

  app.get("/queue", async () => {
    const [upcoming, recent] = await Promise.all([upcomingPublications(100), recentPublications(30, 100)]);
    // cancelled: the approval was revoked or replaced before it ran. Not a failure and not retryable.
    return { items: (await withMetrics([...upcoming, ...recent])).map((p) => ({ ...p, cancelled: isCancelled(p) })) };
  });
}
