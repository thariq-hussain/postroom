/**
 * Listmonk audience and stats: lists, subscribers, campaign numbers and test sends.
 *
 * Checked against listmonk.app/docs (apis/lists, apis/subscribers, apis/campaigns, apis/dashboard) on 2026-12-16.
 * Endpoints used:
 *   GET  /api/lists?per_page=all                  lists with subscriber_count and subscriber_statuses
 *   POST /api/lists, PUT /api/lists/{id}           {name, type: public|private, optin: single|double, tags, description}
 *   GET  /api/subscribers?page&per_page&query&list_id&subscription_status
 *        query is an SQL expression; we only ever build it from a fixed template and a sanitized search term
 *   GET  /api/subscribers/{id}                    profile with lists and subscription_status
 *   GET  /api/subscribers/{id}/export             campaign_views and link_clicks (empty when individual tracking is off)
 *   POST /api/subscribers                         {email, name, status, lists, preconfirm_subscriptions}
 *   PUT  /api/subscribers/lists                   {ids, action: add|remove|unsubscribe, target_list_ids, status}
 *   PUT  /api/subscribers/{id}/blocklist
 *   GET  /api/campaigns?per_page&order_by&order   to_send, sent, views, clicks, bounces per campaign
 *   GET  /api/campaigns/analytics/{views|clicks|links}?id&from&to
 *   POST /api/campaigns/{id}/test                 campaign fields + {subscribers: [email]}
 *   DELETE /api/campaigns/{id}                    only for the draft made for a test send
 *   GET  /api/dashboard/counts, /api/dashboard/charts
 * Nothing here starts a campaign. Real sends go through listmonk.ts and publishNewsletter only.
 */
import { conn, listmonk, listmonkLiteral, type NewsletterInput } from "./listmonk.js";
import { http } from "./http.js";

export class ListmonkNotConnected extends Error {
  constructor() {
    super("Listmonk isn't connected. Add its address, user and token under Accounts.");
    this.name = "ListmonkNotConnected";
  }
}

async function need() {
  const c = await conn();
  if (!c) throw new ListmonkNotConnected();
  return c;
}

async function get<T>(path: string): Promise<T> {
  const c = await need();
  const r = await http(`${c.base}${path}`, { headers: { Authorization: c.auth }, timeoutMs: 20_000 });
  return (r.json as { data: T }).data;
}

async function send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  const c = await need();
  const r = await http(`${c.base}${path}`, {
    method,
    headers: { Authorization: c.auth, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    timeoutMs: 20_000,
  });
  return (r.json as { data: T } | undefined)?.data as T;
}

// ---------- shapes Postroom uses ----------

export type NlList = {
  id: number;
  name: string;
  type: "public" | "private";
  optin: "single" | "double";
  tags: string[];
  description: string;
  subscriberCount: number;
  confirmed: number;
  unconfirmed: number;
  unsubscribed: number;
  createdAt: string | null;
};

export type NlSubscriber = {
  id: number;
  email: string;
  name: string;
  status: "enabled" | "disabled" | "blocklisted";
  lists: { id: number; name: string; status: "confirmed" | "unconfirmed" | "unsubscribed" }[];
  createdAt: string | null;
};

export type NlSubscriberDetail = NlSubscriber & {
  views: { subject: string; at: string }[];
  clicks: { url: string; at: string }[];
  /** False when Listmonk keeps no per-person activity (its individual tracking setting is off). */
  tracked: boolean;
};

export type NlCampaign = {
  id: number;
  name: string;
  subject: string;
  status: string;
  lists: { id: number; name: string }[];
  toSend: number;
  sent: number;
  views: number;
  clicks: number;
  bounces: number;
  startedAt: string | null;
  sendAt: string | null;
  createdAt: string | null;
  fromPostroom: boolean;
};

type RawList = {
  id: number;
  name: string;
  type?: string;
  optin?: string;
  tags?: string[] | null;
  description?: string | null;
  subscriber_count?: number;
  subscriber_statuses?: Record<string, number> | null;
  created_at?: string;
};

function list(r: RawList): NlList {
  const st = r.subscriber_statuses ?? {};
  return {
    id: r.id,
    name: r.name,
    type: r.type === "private" ? "private" : "public",
    optin: r.optin === "double" ? "double" : "single",
    tags: r.tags ?? [],
    description: r.description ?? "",
    subscriberCount: r.subscriber_count ?? 0,
    confirmed: st.confirmed ?? 0,
    unconfirmed: st.unconfirmed ?? 0,
    unsubscribed: st.unsubscribed ?? 0,
    createdAt: r.created_at ?? null,
  };
}

type RawSub = {
  id: number;
  email: string;
  name?: string;
  status?: string;
  lists?: { id: number; name: string; subscription_status?: string }[];
  created_at?: string;
};

function sub(r: RawSub): NlSubscriber {
  return {
    id: r.id,
    email: r.email,
    name: r.name ?? "",
    status: r.status === "blocklisted" ? "blocklisted" : r.status === "disabled" ? "disabled" : "enabled",
    lists: (r.lists ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      status: l.subscription_status === "confirmed" ? "confirmed" : l.subscription_status === "unsubscribed" ? "unsubscribed" : "unconfirmed",
    })),
    createdAt: r.created_at ?? null,
  };
}

type RawCampaign = {
  id: number;
  name: string;
  subject: string;
  status: string;
  lists?: { id: number; name: string }[];
  to_send?: number;
  sent?: number;
  views?: number;
  clicks?: number;
  bounces?: number;
  started_at?: string | null;
  send_at?: string | null;
  created_at?: string;
  tags?: string[] | null;
};

function campaign(r: RawCampaign): NlCampaign {
  return {
    id: r.id,
    name: r.name,
    subject: r.subject,
    status: r.status,
    lists: (r.lists ?? []).map((l) => ({ id: l.id, name: l.name })),
    toSend: r.to_send ?? 0,
    sent: r.sent ?? 0,
    views: r.views ?? 0,
    clicks: r.clicks ?? 0,
    bounces: r.bounces ?? 0,
    startedAt: r.started_at ?? null,
    sendAt: r.send_at ?? null,
    createdAt: r.created_at ?? null,
    fromPostroom: (r.tags ?? []).includes("postroom"),
  };
}

// ---------- lists ----------

export async function getLists(): Promise<NlList[]> {
  const d = await get<{ results?: RawList[] }>("/api/lists?per_page=all");
  return (d?.results ?? []).map(list).sort((a, b) => b.subscriberCount - a.subscriberCount);
}

export type ListInput = { name: string; type: "public" | "private"; optin: "single" | "double"; tags: string[]; description: string };

export async function createList(input: ListInput): Promise<NlList> {
  return list(await send<RawList>("POST", "/api/lists", input));
}

export async function updateList(id: number, input: ListInput): Promise<NlList> {
  const d = await send<RawList | RawList[]>("PUT", `/api/lists/${id}`, input);
  const row = Array.isArray(d) ? d[0] : d;
  if (row && typeof row === "object" && "id" in row) return list(row);
  const fresh = (await getLists()).find((l) => l.id === id);
  if (!fresh) throw new Error("Listmonk did not return the list");
  return fresh;
}

// ---------- subscribers ----------

/** Letters, digits and the characters an email or name uses. Everything else is dropped. */
export function cleanSearch(q: string): string {
  return q.replace(/[^\p{L}\p{N} @._+\-]/gu, "").trim().slice(0, 80);
}

export type SubscriberFilter = {
  q?: string;
  listId?: number;
  /** confirmed, unconfirmed, unsubscribed (a list membership state) or blocklisted (the person). */
  status?: "confirmed" | "unconfirmed" | "unsubscribed" | "blocklisted";
  page?: number;
  perPage?: number;
};

export function subscriberQuery(f: SubscriberFilter): string {
  const params = new URLSearchParams({ page: String(f.page ?? 1), per_page: String(f.perPage ?? 25), order_by: "created_at", order: "desc" });
  const where: string[] = [];
  const term = f.q ? cleanSearch(f.q) : "";
  if (term) where.push(`(subscribers.email ILIKE '%${term}%' OR subscribers.name ILIKE '%${term}%')`);
  if (f.status === "blocklisted") where.push("subscribers.status = 'blocklisted'");
  else if (f.status) params.set("subscription_status", f.status);
  if (where.length) params.set("query", where.join(" AND "));
  if (f.listId) params.set("list_id", String(f.listId));
  return `/api/subscribers?${params.toString()}`;
}

export async function getSubscribers(f: SubscriberFilter): Promise<{ results: NlSubscriber[]; total: number; page: number; perPage: number }> {
  const d = await get<{ results?: RawSub[]; total?: number; page?: number; per_page?: number }>(subscriberQuery(f));
  return { results: (d?.results ?? []).map(sub), total: d?.total ?? 0, page: d?.page ?? f.page ?? 1, perPage: d?.per_page ?? f.perPage ?? 25 };
}

type RawExport = {
  campaign_views?: { subject?: string; campaign?: string; name?: string; created_at?: string }[] | null;
  link_clicks?: { url?: string; created_at?: string }[] | null;
};

export async function getSubscriber(id: number): Promise<NlSubscriberDetail> {
  const base = sub(await get<RawSub>(`/api/subscribers/${id}`));
  let views: { subject: string; at: string }[] = [];
  let clicks: { url: string; at: string }[] = [];
  let tracked = false;
  try {
    const c = await need();
    const r = await http(`${c.base}/api/subscribers/${id}/export`, { headers: { Authorization: c.auth }, timeoutMs: 20_000 });
    const raw = ((r.json as { data?: RawExport })?.data ?? (r.json as RawExport)) ?? {};
    views = (raw.campaign_views ?? []).map((v) => ({ subject: v.subject ?? v.campaign ?? v.name ?? "", at: v.created_at ?? "" })).filter((v) => v.subject);
    clicks = (raw.link_clicks ?? []).map((v) => ({ url: v.url ?? "", at: v.created_at ?? "" })).filter((v) => v.url);
    tracked = Array.isArray(raw.campaign_views) || Array.isArray(raw.link_clicks);
  } catch {
    // Activity is a nice-to-have; the profile still shows.
  }
  const newest = <T extends { at: string }>(a: T[]) => a.sort((x, y) => y.at.localeCompare(x.at)).slice(0, 20);
  return { ...base, views: newest(views), clicks: newest(clicks), tracked };
}

export async function addSubscriber(input: { email: string; name: string; listIds: number[] }): Promise<NlSubscriber> {
  // Not preconfirmed: double opt-in lists send their own confirmation email, so nobody is added without agreeing.
  return sub(
    await send<RawSub>("POST", "/api/subscribers", {
      email: input.email,
      name: input.name,
      status: "enabled",
      lists: input.listIds,
      preconfirm_subscriptions: false,
    }),
  );
}

export async function changeMembership(ids: number[], action: "add" | "remove" | "unsubscribe", listIds: number[]): Promise<void> {
  await send("PUT", "/api/subscribers/lists", {
    ids,
    action,
    target_list_ids: listIds,
    ...(action === "add" ? { status: "confirmed" } : {}),
  });
}

export async function blocklist(id: number): Promise<void> {
  await send("PUT", `/api/subscribers/${id}/blocklist`, {});
}

// ---------- campaigns and stats ----------

export async function getCampaigns(perPage = 30): Promise<NlCampaign[]> {
  const d = await get<{ results?: RawCampaign[] }>(`/api/campaigns?per_page=${perPage}&order_by=created_at&order=desc`);
  return (d?.results ?? []).map(campaign);
}

export type CampaignAnalytics = {
  campaign: NlCampaign;
  views: { at: string; count: number }[];
  clicks: { at: string; count: number }[];
  links: { url: string; count: number }[];
};

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function getCampaignAnalytics(id: number): Promise<CampaignAnalytics> {
  const c = campaign(await get<RawCampaign>(`/api/campaigns/${id}`));
  const start = new Date(c.startedAt ?? c.createdAt ?? Date.now() - 14 * 86_400_000);
  const end = new Date(Math.min(Date.now(), start.getTime() + 30 * 86_400_000) + 86_400_000);
  const q = `id=${id}&from=${day(start)}&to=${day(end)}`;
  const series = async (kind: "views" | "clicks") => {
    try {
      const rows = await get<{ count?: number; timestamp?: string }[] | null>(`/api/campaigns/analytics/${kind}?${q}`);
      return (rows ?? []).map((r) => ({ at: r.timestamp ?? "", count: r.count ?? 0 })).filter((r) => r.at);
    } catch {
      return [];
    }
  };
  const [views, clicks, links] = await Promise.all([
    series("views"),
    series("clicks"),
    get<{ url?: string; count?: number }[] | null>(`/api/campaigns/analytics/links?${q}`)
      .then((rows) => (rows ?? []).map((r) => ({ url: r.url ?? "", count: r.count ?? 0 })).filter((r) => r.url).sort((a, b) => b.count - a.count).slice(0, 10))
      .catch(() => []),
  ]);
  return { campaign: c, views, clicks, links };
}

export type AudienceOverview = {
  subscribers: number;
  blocklisted: number;
  lists: NlList[];
  /** New subscribers per week, oldest first (Mondays, UTC). */
  growth: { weekStart: string; joined: number }[];
  /** Opens and clicks per day across all campaigns, last 30 days, from Listmonk's dashboard. */
  daily: { date: string; views: number; clicks: number }[];
};

function mondayUtc(d: Date): Date {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x;
}

export async function getOverview(weeks = 12): Promise<AudienceOverview> {
  const [counts, lists, charts] = await Promise.all([
    get<{ subscribers?: { total?: number; blocklisted?: number } }>("/api/dashboard/counts").catch(() => ({}) as { subscribers?: { total?: number; blocklisted?: number } }),
    getLists(),
    get<{ campaign_views?: { date?: string; count?: number }[]; link_clicks?: { date?: string; count?: number }[] }>("/api/dashboard/charts").catch(() => ({}) as Record<string, never>),
  ]);
  const thisWeek = mondayUtc(new Date());
  const growth = await Promise.all(
    Array.from({ length: weeks }, async (_, i) => {
      const from = new Date(thisWeek.getTime() - (weeks - 1 - i) * 7 * 86_400_000);
      const to = new Date(from.getTime() + 7 * 86_400_000);
      const query = `subscribers.created_at >= '${from.toISOString()}' AND subscribers.created_at < '${to.toISOString()}'`;
      try {
        const d = await get<{ total?: number }>(`/api/subscribers?per_page=1&query=${encodeURIComponent(query)}`);
        return { weekStart: day(from), joined: d?.total ?? 0 };
      } catch {
        return { weekStart: day(from), joined: 0 };
      }
    }),
  );
  const byDate = new Map<string, { date: string; views: number; clicks: number }>();
  for (const v of charts.campaign_views ?? []) {
    const d = (v.date ?? "").slice(0, 10);
    if (d) byDate.set(d, { date: d, views: v.count ?? 0, clicks: byDate.get(d)?.clicks ?? 0 });
  }
  for (const v of charts.link_clicks ?? []) {
    const d = (v.date ?? "").slice(0, 10);
    if (d) byDate.set(d, { date: d, views: byDate.get(d)?.views ?? 0, clicks: v.count ?? 0 });
  }
  return {
    subscribers: counts.subscribers?.total ?? lists.reduce((a, l) => a + l.subscriberCount, 0),
    blocklisted: counts.subscribers?.blocklisted ?? 0,
    lists,
    growth,
    daily: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/**
 * Sends one test email of this issue to one address, through a throwaway draft campaign that is deleted
 * afterwards. Never starts a campaign. Listmonk only sends tests to addresses that are already subscribers.
 */
export async function sendTest(input: NewsletterInput, to: string): Promise<void> {
  const c = await need();
  const id = await listmonk.createCampaign({ ...input, campaignId: null, name: `[test] ${input.name}` });
  try {
    // The test reuses the draft's template (the raw one), so the email is not wrapped twice. Listmonk's test
    // endpoint takes the messenger from this body, not from the draft, and refuses an empty one
    // ("Unknown messenger"), so it is always sent: the draft's own, or "email".
    type Draft = { template_id?: number; messenger?: string; headers?: unknown[] };
    const draft = await get<Draft>(`/api/campaigns/${encodeURIComponent(id)}`).catch(() => ({}) as Draft);
    const body = {
      name: `[test] ${input.name}: ${input.subject}`.slice(0, 200),
      subject: listmonkLiteral(input.subject),
      messenger: draft.messenger || "email",
      ...(Array.isArray(draft.headers) && draft.headers.length ? { headers: draft.headers } : {}),
      ...(draft.template_id ? { template_id: draft.template_id } : {}),
      lists: input.listIds,
      content_type: "html",
      body: input.html,
      ...(input.text ? { altbody: input.text } : {}),
      ...(input.fromEmail ? { from_email: input.fromEmail } : {}),
      subscribers: [to],
    };
    await http(`${c.base}/api/campaigns/${encodeURIComponent(id)}/test`, {
      method: "POST",
      headers: { Authorization: c.auth, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs: 30_000,
    });
  } finally {
    await http(`${c.base}/api/campaigns/${encodeURIComponent(id)}`, { method: "DELETE", headers: { Authorization: c.auth } }).catch(() => undefined);
  }
}
