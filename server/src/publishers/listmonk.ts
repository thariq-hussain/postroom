/**
 * Newsletter publisher: Listmonk campaigns.
 *
 * Verified 2026-12-15 against listmonk.app/docs: apis/apis (auth), apis/campaigns, apis/templates, templating.
 *
 * Auth: "Authorization: token <api_user>:<token>" (BasicAuth with the same pair also works). API users are
 * created under Admin > Users.
 * Endpoints used:
 *   GET  /api/templates                 find the "Postroom raw" campaign template
 *   POST /api/templates                 {name, type: "campaign", body: '{{ template "content" . }}'} when missing
 *   POST /api/campaigns                 {name, subject, lists, type: "regular", content_type: "html", body, altbody,
 *                                        template_id, from_email?, tags} -> data.id, status "draft"
 *   GET  /api/campaigns/{id}            data.status (draft, scheduled, running, paused, cancelled, finished)
 *   PUT  /api/campaigns/{id}/status     {status: "running"}   <- the commit point (only draft or paused can start)
 *   GET  /api/lists?per_page=1          (check)
 * The HTML from renderNewsletterHtml is a full email document with its own unsubscribe footer
 * ({{ UnsubscribeURL }}), so it is sent through a template that only holds {{ template "content" . }};
 * Listmonk's default template would wrap it in a second layout. Campaign subject and body are Go templates,
 * so literal "{{" and "}}" in content are escaped (listmonkLiteral).
 */
import { getSecret } from "../lib/accounts.js";
import { commitStep, http, pre } from "./http.js";
import { PublishError, type CheckResult, type PublishPlan, type PublishResult, type Publisher } from "./types.js";
import { REDACTED_AUTH } from "./util.js";

export type NewsletterInput = {
  newsletterId: number;
  name: string;
  subject: string;
  preheader: string;
  html: string;
  /** Plain text alternative (altbody). */
  text?: string;
  listIds: number[];
  fromEmail: string;
  /** Existing campaign id from an earlier attempt (never create a second one). */
  campaignId?: string | null;
};

type ListmonkSecret = { url?: string; username?: string; token?: string };

export async function conn(): Promise<{ base: string; auth: string } | null> {
  const s = (await getSecret("listmonk")) as ListmonkSecret | undefined;
  if (!s?.url || !s.username || !s.token) return null;
  return { base: String(s.url).replace(/\/+$/, ""), auth: `token ${s.username}:${s.token}` };
}

export const RAW_TEMPLATE_NAME = "Postroom raw";
const RAW_TEMPLATE_BODY = '{{ template "content" . }}';
export const UNSUBSCRIBE_TAG = "{{ UnsubscribeURL }}";

/**
 * Listmonk renders campaign subjects and bodies as Go templates. Literal "{{" or "}}" in our own text
 * (workflow-tool expressions are a likely example) would break the send, so they are printed as template strings.
 */
export function listmonkLiteral(text: string): string {
  return text.replace(/\{\{|\}\}/g, (m) => (m === "{{" ? '{{ "{{" }}' : '{{ "}}" }}'));
}

function isFullDocument(html: string): boolean {
  return /^\s*<!doctype html|<html[\s>]/i.test(html);
}

function campaignBody(input: NewsletterInput, templateId: number | string | null) {
  // A full document from renderNewsletterHtml already carries its preheader; a bare fragment gets one here.
  const pre =
    input.preheader && !isFullDocument(input.html)
      ? `<div style="display:none;max-height:0;overflow:hidden">${listmonkLiteral(input.preheader.replace(/&/g, "&amp;").replace(/</g, "&lt;"))}</div>\n`
      : "";
  return {
    name: `${input.name}: ${input.subject}`.slice(0, 200),
    subject: listmonkLiteral(input.subject),
    lists: input.listIds,
    type: "regular",
    // Named outright: Listmonk refuses an empty messenger on some calls ("Unknown messenger").
    messenger: "email",
    content_type: "html",
    body: pre + input.html,
    ...(input.text ? { altbody: input.text } : {}),
    ...(templateId !== null ? { template_id: templateId } : {}),
    ...(input.fromEmail ? { from_email: input.fromEmail } : {}),
    tags: ["postroom"],
  };
}

type TemplateRow = { id: number; name: string; type: string; body?: string };

/** Id of the raw campaign template, created on first use. */
async function rawTemplateId(c: { base: string; auth: string }): Promise<number> {
  const r = await http(`${c.base}/api/templates`, { headers: { Authorization: c.auth } });
  const rows = ((r.json as { data?: TemplateRow[] }).data ?? []) as TemplateRow[];
  const found = rows.find((t) => t.name === RAW_TEMPLATE_NAME && t.type === "campaign");
  if (found) return found.id;
  const created = await http(`${c.base}/api/templates`, {
    method: "POST",
    headers: { Authorization: c.auth, "Content-Type": "application/json" },
    body: JSON.stringify({ name: RAW_TEMPLATE_NAME, type: "campaign", body: RAW_TEMPLATE_BODY }),
  });
  const d = (created.json as { data?: TemplateRow | TemplateRow[] }).data;
  const row = Array.isArray(d) ? d.find((t) => t.name === RAW_TEMPLATE_NAME) : d;
  if (!row?.id) throw new Error("Listmonk did not return the new template id");
  return row.id;
}

export type ListmonkPublisher = Publisher<NewsletterInput> & {
  /** Create the draft campaign. Returns its id. Nothing is mailed. */
  createCampaign(input: NewsletterInput): Promise<string>;
  campaignStatus(id: string): Promise<string>;
  /** Start sending. The commit point. */
  startCampaign(id: string): Promise<void>;
};

export const listmonk: ListmonkPublisher = {
  platform: "newsletter",
  account: "listmonk",

  async validate(input, { live }) {
    const problems: string[] = [];
    if (!input.subject.trim()) problems.push("newsletter: subject is empty");
    if (!input.html.trim()) problems.push("newsletter: body is empty");
    if (!input.listIds.length) problems.push("newsletter: no Listmonk list ids in settings.newsletter.listIds");
    if (!input.html.includes(UNSUBSCRIBE_TAG)) problems.push(`newsletter: body has no unsubscribe link (${UNSUBSCRIBE_TAG})`);
    if (live && !(await conn())) problems.push("newsletter: Listmonk account not connected (url, username, token)");
    return problems;
  },

  async plan(input): Promise<PublishPlan> {
    const c = await conn();
    const base = c?.base ?? "<listmonk url>";
    const h = { ...REDACTED_AUTH, "Content-Type": "application/json" };
    return {
      platform: "newsletter",
      steps: [
        ...(input.campaignId
          ? []
          : [
              { method: "GET", url: `${base}/api/templates`, headers: h, note: `find the "${RAW_TEMPLATE_NAME}" campaign template` },
              {
                method: "POST",
                url: `${base}/api/templates`,
                headers: h,
                body: { name: RAW_TEMPLATE_NAME, type: "campaign", body: RAW_TEMPLATE_BODY },
                note: "only when the template does not exist yet",
              },
              { method: "POST", url: `${base}/api/campaigns`, headers: h, body: campaignBody(input, "<template id>") },
            ]),
        { method: "GET", url: `${base}/api/campaigns/${input.campaignId ?? "<campaign id>"}`, headers: h },
        { method: "PUT", url: `${base}/api/campaigns/${input.campaignId ?? "<campaign id>"}/status`, headers: h, body: { status: "running" } },
      ],
      summary: { subject: input.subject, lists: input.listIds },
    };
  },

  async createCampaign(input) {
    const c = await conn();
    if (!c) throw new PublishError("Listmonk account is not connected", "definite");
    const templateId = await pre("Listmonk campaign template", () => rawTemplateId(c));
    return pre("Listmonk create campaign", async () => {
      const r = await http(`${c.base}/api/campaigns`, {
        method: "POST",
        headers: { Authorization: c.auth, "Content-Type": "application/json" },
        body: JSON.stringify(campaignBody(input, templateId)),
      });
      const id = (r.json as { data?: { id?: number } }).data?.id;
      if (id === undefined) throw new Error("no campaign id in the answer");
      return String(id);
    });
  },

  async campaignStatus(id) {
    const c = await conn();
    if (!c) throw new PublishError("Listmonk account is not connected", "definite");
    return pre("Listmonk read campaign", async () => {
      const r = await http(`${c.base}/api/campaigns/${encodeURIComponent(id)}`, { headers: { Authorization: c.auth } });
      return (r.json as { data?: { status?: string } }).data?.status ?? "";
    });
  },

  async startCampaign(id) {
    const c = await conn();
    if (!c) throw new PublishError("Listmonk account is not connected", "definite");
    await commitStep("Listmonk start campaign", () =>
      http(`${c.base}/api/campaigns/${encodeURIComponent(id)}/status`, {
        method: "PUT",
        headers: { Authorization: c.auth, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "running" }),
      }),
    );
  },

  async publish(input): Promise<PublishResult> {
    const id = input.campaignId ?? (await this.createCampaign(input));
    const status = await this.campaignStatus(id);
    if (status !== "running" && status !== "finished") await this.startCampaign(id);
    const c = await conn();
    return { externalId: id, url: `${c?.base ?? ""}/admin/campaigns/${id}`, raw: { id, previousStatus: status } };
  },

  async check(): Promise<CheckResult> {
    const c = await conn();
    if (!c) return { ok: false, detail: "Listmonk url, username or token missing" };
    try {
      const r = await http(`${c.base}/api/lists?per_page=1`, { headers: { Authorization: c.auth } });
      const total = (r.json as { data?: { total?: number } }).data?.total;
      return { ok: true, detail: `connected; ${total ?? "?"} lists` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  },
};
