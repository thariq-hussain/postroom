import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { loadConfig } from "../config.js";
import { recordEvent } from "../lib/events.js";
import { getSettings } from "../lib/settings.js";
import { logger } from "../lib/logger.js";
import { newsletterRenderOptions, renderNewsletterHtml, renderNewsletterText } from "../pipeline/newsletter.js";
import { newsletterLists } from "../pipeline/publish.js";
import { HttpError as UpstreamError, NetworkError } from "../publishers/http.js";
import {
  addSubscriber,
  blocklist,
  changeMembership,
  createList,
  getCampaignAnalytics,
  getCampaigns,
  getLists,
  getOverview,
  getSubscriber,
  getSubscribers,
  ListmonkNotConnected,
  sendTest,
  updateList,
} from "../publishers/listmonk-audience.js";
import { cancelNewsletter } from "./actions.js";
import { conflict, HttpError, IdParams, notFound, unwrap } from "./http.js";

const ListBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    type: z.enum(["public", "private"]).default("private"),
    optin: z.enum(["single", "double"]).default("double"),
    tags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
    description: z.string().max(2000).default(""),
  })
  .strict();

const SubscribersQuery = z.object({
  q: z.string().max(200).optional(),
  listId: z.coerce.number().int().positive().optional(),
  status: z.enum(["confirmed", "unconfirmed", "unsubscribed", "blocklisted"]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(25),
});

const AddSubscriberBody = z
  .object({
    email: z.string().trim().email().max(320),
    name: z.string().trim().max(200).default(""),
    listIds: z.array(z.number().int().positive()).min(1).max(50),
  })
  .strict();

const MembershipBody = z
  .object({
    action: z.enum(["add", "remove", "unsubscribe"]),
    listIds: z.array(z.number().int().positive()).min(1).max(50),
  })
  .strict();

/** Runs a Listmonk call and turns its failures into messages the app can show. */
async function lm<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ListmonkNotConnected) throw new HttpError(409, err.message, { notConnected: true });
    if (err instanceof UpstreamError) {
      const detail = typeof err.body === "object" && err.body && "message" in err.body ? String((err.body as { message: unknown }).message) : "";
      throw new HttpError(502, `Listmonk said no to ${what} (HTTP ${err.status})${detail ? `: ${detail.slice(0, 200)}` : "."}`);
    }
    if (err instanceof NetworkError) throw new HttpError(502, `Couldn't reach Listmonk to ${what}. Is it running?`);
    throw err;
  }
}

export async function newsletterRoutes(app: FastifyInstance): Promise<void> {
  const db = () => getDb();

  // --- audience ---------------------------------------------------------------------------------
  app.get("/listmonk/overview", async () => lm("load the audience", () => getOverview()));
  app.get("/listmonk/lists", async () => lm("load lists", () => getLists()));

  app.post("/listmonk/lists", async (req) => {
    const body = ListBody.parse(req.body);
    const row = await lm("create the list", () => createList(body));
    await recordEvent({ actor: "web", type: "newsletter.list_created", data: { listId: row.id } });
    return row;
  });

  app.put("/listmonk/lists/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = ListBody.parse(req.body);
    const row = await lm("save the list", () => updateList(id, body));
    await recordEvent({ actor: "web", type: "newsletter.list_updated", data: { listId: id } });
    return row;
  });

  app.get("/listmonk/subscribers", async (req) => lm("load subscribers", () => getSubscribers(SubscribersQuery.parse(req.query))));

  app.get("/listmonk/subscribers/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    return lm("load the subscriber", () => getSubscriber(id));
  });

  app.post("/listmonk/subscribers", async (req) => {
    const body = AddSubscriberBody.parse(req.body);
    const row = await lm("add the subscriber", () => addSubscriber(body));
    await recordEvent({ actor: "web", type: "newsletter.subscriber_added", data: { subscriberId: row.id, lists: body.listIds } });
    return row;
  });

  app.put("/listmonk/subscribers/:id/lists", async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = MembershipBody.parse(req.body);
    await lm("change their lists", () => changeMembership([id], body.action, body.listIds));
    await recordEvent({ actor: "web", type: "newsletter.subscriber_lists", data: { subscriberId: id, ...body } });
    return lm("load the subscriber", () => getSubscriber(id));
  });

  app.post("/listmonk/subscribers/:id/blocklist", async (req) => {
    const { id } = IdParams.parse(req.params);
    await lm("block the subscriber", () => blocklist(id));
    await recordEvent({ actor: "web", type: "newsletter.subscriber_blocked", level: "warn", data: { subscriberId: id } });
    return lm("load the subscriber", () => getSubscriber(id));
  });

  // --- stats ------------------------------------------------------------------------------------
  app.get("/listmonk/campaigns", async () => lm("load campaigns", () => getCampaigns()));

  app.get("/listmonk/campaigns/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    return lm("load the campaign stats", () => getCampaignAnalytics(id));
  });

  // --- issue actions ----------------------------------------------------------------------------
  app.post("/newsletters/:id/cancel", async (req) => {
    const { id } = IdParams.parse(req.params);
    return unwrap(await cancelNewsletter(id, "web"));
  });

  /** One test email to the address in settings.newsletter.testEmail. Never to anyone else. */
  app.post("/newsletters/:id/test", async (req) => {
    const { id } = IdParams.parse(req.params);
    const [n] = await db().select().from(schema.newsletters).where(eq(schema.newsletters.id, id));
    if (!n) throw notFound("Newsletter not found.");
    const settings = await getSettings();
    const to = settings.newsletter.testEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw conflict("Add your own email as the test address first.", { needsTestEmail: true });
    if (loadConfig().DRY_RUN) throw conflict("Postroom runs with DRY_RUN on, so it sends no email at all, tests included.");
    if (settings.platforms.killSwitch) throw conflict("The kill switch is on, so nothing is sent, tests included.");
    if (!n.subject.trim() || !n.bodyMd.trim()) throw conflict("Subject or body is empty.");
    const listIds = newsletterLists(n, settings);
    if (!listIds.length) throw conflict("Pick at least one list for this issue first.");
    const opts = await newsletterRenderOptions(settings, n);
    await lm("send the test", () =>
      sendTest(
        {
          newsletterId: n.id,
          name: settings.newsletter.name,
          subject: `[Test] ${n.subject}`,
          preheader: n.preheader,
          html: renderNewsletterHtml(n, opts),
          text: renderNewsletterText(n, opts),
          listIds,
          fromEmail: settings.newsletter.fromEmail,
        },
        to,
      ),
    ).catch((err) => {
      if (err instanceof HttpError && err.status === 502 && /subscriber|not found/i.test(err.message)) {
        throw new HttpError(502, `${err.message} Listmonk only sends tests to subscribers, so add ${to} to a private list first.`);
      }
      throw err;
    });
    await recordEvent({ actor: "web", type: "newsletter.test_sent", entity: "newsletter", entityId: n.id });
    logger.info({ newsletterId: n.id }, "newsletter test sent");
    return { ok: true, message: `Test sent to ${to}.`, sentAt: new Date().toISOString() };
  });
}
