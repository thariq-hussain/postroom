import { NEWSLETTER_SENDING } from "../pipeline/publish.js";
import { and, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import { retryBudgetFailures } from "../pipeline/retry.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { ACCOUNT_KINDS, SOURCE_KINDS, type AccountKind } from "../db/schema.js";
import { getAccount, publicAccount, saveAccount } from "../lib/accounts.js";
import { testAndRecord, TESTABLE_KINDS } from "../lib/account-checks.js";
import { recordEvent } from "../lib/events.js";
import { clearWebsiteCache, websiteReport } from "../lib/website.js";
import { getSettings, SettingsSchema, updateSetting, type SettingsKey } from "../lib/settings.js";
import { enqueue, getQueue, JOBS } from "../jobs/queue.js";
import { fetchSourceItems } from "../pipeline/ingest/index.js";
import { draftNewsletter, newsletterRenderOptions, renderNewsletterHtml } from "../pipeline/newsletter.js";
import { checkAccounts } from "../pipeline/metrics.js";
import { registerSchedules } from "../jobs/workers.js";
import { sendNewsletterReview } from "../telegram/messages.js";
import { approveNewsletter, setKillSwitch } from "./actions.js";
import { conflict, HttpError, IdParams, notFound, unwrap } from "./http.js";
import { setPaused } from "./runtime.js";
import { appTz } from "../lib/tz.js";
import { logger } from "../lib/logger.js";

const SourceBody = z
  .object({
    kind: z.enum(SOURCE_KINDS),
    name: z.string().trim().min(1).max(200),
    url: z.string().trim().min(1).max(2000),
    config: z.record(z.string(), z.unknown()).optional(),
    weight: z.number().min(0).max(10).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
const SourcePatch = SourceBody.partial().refine((v) => Object.keys(v).length > 0, "Nothing to change");

const NewsletterPatch = z
  .object({
    subject: z.string().max(300).optional(),
    preheader: z.string().max(300).optional(),
    bodyMd: z.string().max(200_000).optional(),
    /** Lists for this issue; null goes back to the default lists in settings. */
    listIds: z.array(z.number().int().positive()).max(50).nullable().optional(),
    /** When to send after approval; null sends right away. */
    sendAt: z.coerce.date().nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");

const KindParams = z.object({ kind: z.enum(ACCOUNT_KINDS) });
const AccountBody = z
  .object({
    secret: z.record(z.string().max(100), z.string().max(20_000)),
    meta: z.record(z.string(), z.unknown()).optional(),
    displayName: z.string().max(200).optional(),
    expiresAt: z.coerce.date().nullable().optional(),
  })
  .strict();

const SettingsKeyParams = z.object({ key: z.enum(Object.keys(SettingsSchema.shape) as [SettingsKey, ...SettingsKey[]]) });
const DaysQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
const WebsiteQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(28), refresh: z.enum(["0", "1"]).optional() });
const ActivityQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  level: z.enum(["info", "warn", "error"]).optional(),
  before: z.coerce.number().int().positive().optional(),
  entity: z.string().max(40).optional(),
  entityId: z.coerce.number().int().positive().optional(),
});
const RunParams = z.object({ job: z.enum(["ingest", "shortlist", "newsletter"]) });
const KillBody = z.object({ on: z.boolean() });
const PauseBody = z.object({ paused: z.boolean() });

const RUNNABLE = { ingest: JOBS.ingestAll, shortlist: JOBS.pickDaily, newsletter: JOBS.newsletterDraft } as const;

function emptyAccount(kind: AccountKind) {
  return { kind, displayName: "", connected: false, meta: {}, expiresAt: null, status: "unset" as const, lastCheckedAt: null, lastError: null, renews: false };
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const db = () => getDb();

  // --- sources --------------------------------------------------------------------------------
  app.get("/sources", async () => db().select().from(schema.sources).orderBy(schema.sources.id));

  app.post("/sources", async (req) => {
    const body = SourceBody.parse(req.body);
    const [row] = await db().insert(schema.sources).values(body).returning();
    await recordEvent({ actor: "web", type: "source.created", entity: "source", entityId: row!.id });
    return row;
  });

  app.patch("/sources/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const patch = SourcePatch.parse(req.body);
    const [row] = await db()
      .update(schema.sources)
      .set({ ...patch, ...(patch.enabled ? { consecutiveFailures: 0 } : {}) })
      .where(eq(schema.sources.id, id))
      .returning();
    if (!row) throw notFound("Source not found.");
    await recordEvent({ actor: "web", type: "source.updated", entity: "source", entityId: id, data: { fields: Object.keys(patch) } });
    return row;
  });

  app.delete("/sources/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [row] = await db().delete(schema.sources).where(eq(schema.sources.id, id)).returning({ id: schema.sources.id });
    if (!row) throw notFound("Source not found.");
    await recordEvent({ actor: "web", type: "source.deleted", entity: "source", entityId: id });
    return { ok: true };
  });

  app.post("/sources/:id/test", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [source] = await db().select().from(schema.sources).where(eq(schema.sources.id, id));
    if (!source) throw notFound("Source not found.");
    try {
      const items = await fetchSourceItems(source);
      return { items: items.slice(0, 25).map((i) => ({ title: i.title, url: i.url })) };
    } catch (err) {
      throw new HttpError(502, `Fetch failed: ${err instanceof Error ? err.message.slice(0, 300) : "unknown error"}`);
    }
  });

  // --- newsletters ----------------------------------------------------------------------------
  app.get("/newsletters", async () => db().select().from(schema.newsletters).orderBy(desc(schema.newsletters.weekStart), desc(schema.newsletters.id)));

  app.get("/newsletters/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [n] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, id));
    if (!n) throw notFound("Newsletter not found.");
    const s = await getSettings();
    const opts = await newsletterRenderOptions(s, n);
    return { ...n, issueNo: opts.issueNo, html: renderNewsletterHtml(n, { ...opts, unsubscribeUrl: "#", manageUrl: "#", messageUrl: "#" }) };
  });

  app.patch("/newsletters/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const patch = NewsletterPatch.parse(req.body);
    const [n] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, id));
    if (!n) throw notFound("Newsletter not found.");
    if (n.status === "sent") throw conflict("Already sent, so it can't change.");
    if (n.error === NEWSLETTER_SENDING) throw conflict("The send already started, so it can't change. Check Listmonk.");
    // Any change voids an approval: it goes back to draft and needs a fresh Approve.
    const [row] = await db()
      .update(schema.newsletters)
      .set({ ...patch, ...(n.status === "approved" || n.status === "failed" ? { status: "draft", approvedAt: null, contentHash: null } : {}) })
      .where(eq(schema.newsletters.id, id))
      .returning();
    await recordEvent({ actor: "web", type: "newsletter.edited", entity: "newsletter", entityId: id, data: { fields: Object.keys(patch) } });
    return row;
  });

  app.post("/newsletters/:id/approve", async (req) => {
    const { id } = IdParams.parse(req.params);
    unwrap(await approveNewsletter(id, "web"));
    return { ok: true };
  });

  app.post("/newsletters/draft", async () => {
    const id = await draftNewsletter();
    if (id) await sendNewsletterReview(id).catch((err) => logger.warn({ err }, "newsletter review card failed"));
    return { id };
  });

  // --- accounts (secrets are write-only) ------------------------------------------------------
  app.get("/accounts", async () => {
    const rows = await db().select().from(schema.accounts);
    return ACCOUNT_KINDS.map((kind) => {
      const row = rows.find((r) => r.kind === kind);
      return row ? publicAccount(row) : emptyAccount(kind);
    });
  });

  app.put("/accounts/:kind", async (req) => {
    const { kind } = KindParams.parse(req.params);
    const body = AccountBody.parse(req.body);
    // Blank fields mean "keep what is saved".
    const secret = Object.fromEntries(Object.entries(body.secret).filter(([, v]) => v.trim() !== ""));
    const existing = await getAccount(kind);
    if (!existing?.secretEnc && Object.keys(secret).length === 0) throw new HttpError(400, "Enter at least one key or token.");
    await saveAccount(kind, {
      ...(Object.keys(secret).length ? { secret } : {}),
      ...(body.meta ? { meta: body.meta } : {}),
      ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
      ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt } : {}),
    });
    await recordEvent({ actor: "web", type: "account.saved", data: { kind, fields: Object.keys(secret) } });
    clearWebsiteCache();
    const row = await getAccount(kind);
    return publicAccount(row!);
  });

  app.post("/accounts/:kind/check", async (req) => {
    const { kind } = KindParams.parse(req.params);
    const before = await getAccount(kind);
    if (!before?.secretEnc) return { ok: false, detail: "Not connected yet." };
    await checkAccounts();
    const row = await getAccount(kind);
    if (!row) return { ok: false, detail: "Not connected yet." };
    const ok = row.status === "ok" || row.status === "expiring";
    const detail =
      row.lastError ??
      (row.status === "expiring" && row.expiresAt ? `Works, but expires ${row.expiresAt.toISOString().slice(0, 10)}.` : ok ? "Works." : `Status: ${row.status}.`);
    return { ok, detail };
  });

  // Test connection: one read-only request per account (never posts). See lib/account-checks.ts.
  app.post("/accounts/:kind/test", async (req) => testAndRecord(z.object({ kind: z.enum(TESTABLE_KINDS) }).parse(req.params).kind));

  app.delete("/accounts/:kind", async (req) => {
    const { kind } = KindParams.parse(req.params);
    await db().delete(schema.accounts).where(eq(schema.accounts.kind, kind));
    await recordEvent({ actor: "web", type: "account.deleted", data: { kind } });
    clearWebsiteCache();
    return { ok: true };
  });

  // --- settings -------------------------------------------------------------------------------
  app.get("/settings", async () => getSettings());

  app.put("/settings/:key", async (req) => {
    const { key } = SettingsKeyParams.parse(req.params);
    // SettingsSchema validates (and fills defaults); publishApproval and newsletterApproval must stay true.
    const value = SettingsSchema.shape[key].parse(req.body ?? {});
    const before = key === "budgets" ? (await getSettings()).budgets : undefined;
    const settings = await updateSetting(key, value as never);
    // A raised budget picks up the posts it stopped, so the owner doesn't have to find them.
    if (before && (settings.budgets.dailyUsd > before.dailyUsd || settings.budgets.monthlyUsd > before.monthlyUsd)) {
      const resumed = await retryBudgetFailures("web").catch(() => 0);
      if (resumed) logger.info({ resumed }, "budget raised: resumed stopped posts");
    }
    await recordEvent({ actor: "web", type: "settings.updated", data: { key } });
    if (key === "schedule" || key === "newsletter") {
      try {
        getQueue();
        await registerSchedules();
      } catch (err) {
        logger.info({ err }, "schedules not re-registered (queue off)");
      }
    }
    return settings;
  });

  // --- analytics, activity, usage --------------------------------------------------------------
  app.get("/analytics", async (req) => {
    const { days } = DaysQuery.parse(req.query);
    const since = new Date(Date.now() - days * 86400_000);
    // Latest metrics row per publication.
    const latest = sql`(select distinct on (publication_id) * from metrics order by publication_id, captured_at desc)`;
    const byPlatform = await db().execute(sql`
      select p.platform,
             count(*)::int as posts,
             coalesce(sum(m.impressions), 0)::int as impressions,
             coalesce(sum(m.likes), 0)::int as likes,
             coalesce(sum(m.comments), 0)::int as comments,
             coalesce(sum(m.reposts), 0)::int as reposts,
             coalesce(sum(m.clicks), 0)::int as clicks
      from publications p left join ${latest} m on m.publication_id = p.id
      where p.status = 'published' and p.published_at >= ${since}
      group by p.platform order by p.platform`);
    const topPosts = await db().execute(sql`
      select po.id as "postId", po.title, po.slug,
             coalesce(sum(m.impressions), 0)::int as impressions,
             coalesce(sum(m.likes), 0)::int as likes,
             coalesce(sum(m.comments), 0)::int as comments,
             coalesce(sum(m.reposts), 0)::int as reposts,
             coalesce(sum(m.clicks), 0)::int as clicks,
             (coalesce(sum(m.likes), 0) + coalesce(sum(m.comments), 0) + coalesce(sum(m.reposts), 0))::int as engagement,
             min(p.published_at) as "publishedAt"
      from publications p join posts po on po.id = p.post_id left join ${latest} m on m.publication_id = p.id
      where p.status = 'published' and p.published_at >= ${since}
      group by po.id order by engagement desc, impressions desc limit 10`);
    const series = await db().execute(sql`
      select to_char(date_trunc('day', p.published_at at time zone ${appTz()}), 'YYYY-MM-DD') as date,
             count(*)::int as publications,
             coalesce(sum(m.impressions), 0)::int as impressions,
             coalesce(sum(m.likes), 0)::int as likes,
             coalesce(sum(m.comments), 0)::int as comments,
             coalesce(sum(m.reposts), 0)::int as reposts,
             coalesce(sum(m.clicks), 0)::int as clicks,
             (coalesce(sum(m.likes), 0) + coalesce(sum(m.comments), 0) + coalesce(sum(m.reposts), 0))::int as engagement
      from publications p left join ${latest} m on m.publication_id = p.id
      where p.status = 'published' and p.published_at >= ${since}
      group by 1 order by 1`);
    return { byPlatform: byPlatform.rows, topPosts: topPosts.rows, series: series.rows };
  });

  // Website numbers (Search Console, Cloudflare, Vercel). Reads only; cached for a while. See lib/website.ts.
  app.get("/website", async (req) => {
    const q = WebsiteQuery.parse(req.query);
    const posts = await db().select({ id: schema.posts.id, slug: schema.posts.slug }).from(schema.posts).where(sql`${schema.posts.slug} <> ''`);
    const slugs = new Map(posts.map((p) => [p.slug, p.id]));
    return websiteReport(q.days, slugs, q.refresh === "1");
  });

  app.get("/activity", async (req) => {
    const q = ActivityQuery.parse(req.query);
    const where: SQL[] = [];
    if (q.level) where.push(eq(schema.events.level, q.level));
    if (q.before) where.push(lt(schema.events.id, q.before));
    if (q.entity) where.push(eq(schema.events.entity, q.entity));
    if (q.entityId) where.push(eq(schema.events.entityId, q.entityId));
    const items = await db()
      .select()
      .from(schema.events)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(schema.events.id))
      .limit(q.limit);
    return { items };
  });

  app.get("/usage", async (req) => {
    const { days } = DaysQuery.parse(req.query);
    const since = new Date(Date.now() - days * 86400_000);
    const byDay = await db().execute(sql`
      select to_char(date_trunc('day', at at time zone ${appTz()}), 'YYYY-MM-DD') as day,
             round(sum(cost_usd)::numeric, 4)::float as "costUsd",
             sum(input_tokens)::int as "inputTokens", sum(output_tokens)::int as "outputTokens",
             sum(images)::int as images, count(*)::int as calls
      from usage where at >= ${since} group by 1 order by 1`);
    const byPurpose = await db().execute(sql`
      select purpose,
             round(sum(cost_usd)::numeric, 4)::float as "costUsd", count(*)::int as calls,
             array_agg(distinct provider || '/' || model) as models
      from usage where at >= ${since} group by purpose order by 2 desc`);
    const [total] = await db()
      .select({
        costUsd: sql<number>`coalesce(round(sum(${schema.usage.costUsd})::numeric, 4), 0)::float`,
        inputTokens: sql<number>`coalesce(sum(${schema.usage.inputTokens}), 0)::int`,
        outputTokens: sql<number>`coalesce(sum(${schema.usage.outputTokens}), 0)::int`,
        images: sql<number>`coalesce(sum(${schema.usage.images}), 0)::int`,
        calls: sql<number>`count(*)::int`,
      })
      .from(schema.usage)
      .where(gte(schema.usage.at, since));
    return { byDay: byDay.rows, byPurpose: byPurpose.rows, total };
  });

  // --- control --------------------------------------------------------------------------------
  app.post("/control/run/:job", async (req) => {
    const { job } = RunParams.parse(req.params);
    await enqueue(RUNNABLE[job], { manual: true }, { retryLimit: 0 });
    await recordEvent({ actor: "web", type: "control.run", data: { job } });
    return { ok: true };
  });

  app.post("/control/kill-switch", async (req) => {
    const { on } = KillBody.parse(req.body);
    await setKillSwitch(on, "web");
    return { ok: true };
  });

  /** Extra route (not in the contract table): pause or resume scheduled picks and publishing. */
  app.post("/control/pause", async (req) => {
    const { paused } = PauseBody.parse(req.body);
    await setPaused(paused, "web");
    return { ok: true };
  });
}
