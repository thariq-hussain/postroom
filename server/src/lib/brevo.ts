/**
 * Brevo, read only: delivery, opens, clicks and bounces for newsletters that Listmonk sent through Brevo's
 * SMTP relay.
 *
 * Account kind "brevo": secret.apiKey (Brevo, Settings, SMTP & API, API keys). Brevo has no sign-in for
 * personal API access, so a key it is. If the key has "Authorized IPs" turned on, your server's address must be
 * on that list.
 *
 * Endpoints, checked 2026-12-16:
 *   account  GET api.brevo.com/v3/account
 *   events   GET api.brevo.com/v3/smtp/statistics/events  (one row per event; date range at most 90 days;
 *            logs are kept indefinitely unless a retention period was set in Brevo)
 * Nothing here sends, changes or deletes anything in Brevo. Results never include a subscriber's address.
 */
import { getSecret, type AccountSecret } from "./accounts.js";
import { SiteError, call, type SiteCheck } from "./website.js";

const BASE = "https://api.brevo.com/v3";
const DAY = 86_400_000;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

function key(secret: AccountSecret | undefined): string {
  const k = str(secret?.apiKey);
  if (!k) throw new SiteError("Brevo is not connected. Add a Brevo API key in Accounts.");
  return k;
}

async function brevo(apiKey: string, path: string): Promise<unknown> {
  try {
    return await call(`${BASE}${path}`, { headers: { "api-key": apiKey, Accept: "application/json" } }, [apiKey]);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 401) throw new SiteError("Brevo refused the API key. If Authorized IPs is on for it, add your server's address, or create a new key.");
    throw err;
  }
}

/** "Test connection": which Brevo account the key belongs to. */
export async function checkBrevo(secret: AccountSecret): Promise<SiteCheck> {
  const apiKey = key(secret);
  const a = obj(await brevo(apiKey, "/account"));
  const company = str(a.companyName);
  const plan = str(obj(arr(a.plan)[0]).type);
  return { detail: `Works. Reads Brevo${company ? ` for ${company}` : ""}${plan ? ` (${plan} plan)` : ""}.` };
}

export type BrevoEvent = { messageId: string; event: string; date: string; subject: string; link: string; email: string };

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Every transactional event between two dates (at most 90 days apart). */
export async function brevoEvents(apiKey: string, start: Date, end: Date): Promise<BrevoEvent[]> {
  if (end.getTime() - start.getTime() > 90 * DAY) throw new SiteError("Brevo reads at most 90 days at a time.");
  const out: BrevoEvent[] = [];
  const limit = 2500;
  for (let page = 0; page < 40; page++) {
    const q = new URLSearchParams({ startDate: ymd(start), endDate: ymd(end), limit: String(limit), offset: String(page * limit), sort: "asc" });
    const rows = arr(obj(await brevo(apiKey, `/smtp/statistics/events?${q}`)).events);
    for (const r of rows) {
      const o = obj(r);
      out.push({ messageId: str(o.messageId), event: str(o.event), date: str(o.date), subject: str(o.subject), link: str(o.link), email: str(o.email).toLowerCase() });
    }
    if (rows.length < limit) break;
  }
  return out;
}

export type BrevoIssueStats = {
  sent: number;
  delivered: number;
  opens: number;
  uniqueOpens: number;
  /** Opens that Apple Mail Privacy Protection loaded on its own; counted in opens too. */
  proxyOpens: number;
  clicks: number;
  uniqueClicks: number;
  hardBounces: number;
  softBounces: number;
  unsubscribed: number;
  spam: number;
  blocked: number;
  links: { url: string; clicks: number; uniqueClicks: number }[];
  /** How the issue's emails were found in Brevo. */
  matched: { messages: number; from: string; to: string };
};

const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Tally one issue. Its emails are the ones Brevo logged as requested or delivered within 36 hours after
 * sentAt with the same subject (several issues share a subject, so the time window matters); every later
 * event on those message ids counts, up to `days` days after sending.
 */
export function tallyIssue(events: BrevoEvent[], subject: string, sentAt: Date): BrevoIssueStats {
  const want = norm(subject);
  const t0 = sentAt.getTime() - 2 * 3_600_000;
  const t1 = sentAt.getTime() + 36 * 3_600_000;
  const ids = new Set<string>();
  for (const e of events) {
    if (!e.messageId || !["requests", "delivered", "sent"].includes(e.event)) continue;
    const t = Date.parse(e.date);
    if (t < t0 || t > t1) continue;
    if (e.subject && norm(e.subject) !== want) continue;
    ids.add(e.messageId);
  }
  const mine = events.filter((e) => ids.has(e.messageId));
  const by = (...names: string[]) => mine.filter((e) => names.includes(e.event));
  const uniq = (list: BrevoEvent[]) => new Set(list.map((e) => e.email || e.messageId)).size;
  const opened = by("opened", "opens", "uniqueOpened", "loadedByProxy", "proxy_open");
  const clicked = by("clicks", "click");
  const links = new Map<string, BrevoEvent[]>();
  for (const e of clicked) if (e.link) links.set(e.link, [...(links.get(e.link) ?? []), e]);
  const dates = mine.map((e) => e.date).filter(Boolean).sort();
  return {
    sent: uniq(by("requests", "sent")) || ids.size,
    delivered: uniq(by("delivered")),
    opens: opened.length,
    uniqueOpens: uniq(opened),
    proxyOpens: by("loadedByProxy", "proxy_open").length,
    clicks: clicked.length,
    uniqueClicks: uniq(clicked),
    hardBounces: by("hardBounces", "hard_bounce").length,
    softBounces: by("softBounces", "soft_bounce").length,
    unsubscribed: by("unsubscribed").length,
    spam: by("spam", "spamreport").length,
    blocked: by("blocked").length,
    links: [...links.entries()]
      .map(([url, list]) => ({ url, clicks: list.length, uniqueClicks: uniq(list) }))
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 25),
    matched: { messages: ids.size, from: dates[0] ?? "", to: dates[dates.length - 1] ?? "" },
  };
}

/** Brevo's numbers for one newsletter issue, read with the saved key. */
export async function brevoIssueStats(subject: string, sentAt: Date, days = 60, now: Date = new Date()): Promise<BrevoIssueStats> {
  const apiKey = key(await getSecret("brevo"));
  const start = new Date(sentAt.getTime() - DAY);
  const end = new Date(Math.min(now.getTime(), sentAt.getTime() + Math.min(days, 88) * DAY));
  return tallyIssue(await brevoEvents(apiKey, start, end), subject, sentAt);
}
