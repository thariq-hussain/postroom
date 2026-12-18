/**
 * Threads publisher.
 *
 * Verified 2026-12-15 against developers.facebook.com/documentation/threads: posts, changelog (graph.threads.net
 * and graph.threads.com are both served since 2025-06-06; more than 5 links fail since 2025-12-22) and
 * get-started/long-lived-tokens.
 *
 * API: https://graph.threads.net/v1.0, long-lived user token. The token goes in the access_token parameter
 * (form body for POST, query for GET) as the docs show; http() never puts a query string in errors or logs.
 * Endpoints used:
 *   POST /{user-id}/threads          media_type=IMAGE|TEXT (+image_url, text) or is_carousel_item=true per slide,
 *                                    then media_type=CAROUSEL, children=<ids>, text
 *   GET  /{container-id}?fields=status,error_message   until FINISHED (ERROR / EXPIRED stop; docs suggest ~30 s)
 *   POST /{user-id}/threads_publish  creation_id   <- the commit point
 *   GET  /{media-id}?fields=permalink
 *   GET  /{media-id}/insights?metric=views,likes,replies,reposts,quotes   (metrics)
 *   GET  https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=...
 *        (token at least 24 h old and unexpired; returns access_token, expires_in; new 60 days)
 *   GET  /me?fields=id,username      (check)
 * Limits: text 500 (emoji count as their UTF-8 bytes), at most 5 links, carousel 2 to 20 items,
 * JPEG or PNG up to 8 MB, 320 to 1440 px wide, 250 posts per 24 hours.
 */
import { noteStep } from "../pipeline/pub-progress.js";
import { getAccount, getSecret, saveAccount } from "../lib/accounts.js";
import { recordEvent } from "../lib/events.js";
import { PLATFORM_LIMITS } from "../lib/text-rules.js";
import { ensurePublicUrl } from "./assets.js";
import { HttpError, commitStep, http, pollUntil, pre, waitForUrl, timing } from "./http.js";
import { PublishError, type CheckResult, type MetricRow, type PublishInput, type PublishPlan, type PublishResult, type Publisher } from "./types.js";
import { distinctLinks, fillLink, metaTokenNeedsRefresh, threadsLength } from "./util.js";
import { loadConfig } from "../config.js";

const API = "https://graph.threads.net/v1.0";
const MAX_LINKS = 5;

/** GET url with the token as access_token (query strings never reach logs or error messages). */
function withToken(url: string, token: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
}

async function auth() {
  const acc = await getAccount("threads");
  const secret = await getSecret("threads");
  const token = typeof secret?.accessToken === "string" ? secret.accessToken : "";
  const userId = typeof acc?.meta.userId === "string" && acc.meta.userId ? acc.meta.userId : "me";
  return { acc, token, userId };
}

function text(input: PublishInput): string {
  return fillLink(input.variant.body, input.link).trim();
}

function mediaParams(input: PublishInput, urls: string[], t: string): { children: Record<string, string>[]; parent: Record<string, string> } {
  if (urls.length >= 2) {
    return {
      children: urls.map((u) => ({ media_type: "IMAGE", image_url: u, is_carousel_item: "true" })),
      parent: { media_type: "CAROUSEL", children: "<child container ids>", text: t },
    };
  }
  if (urls.length === 1) return { children: [], parent: { media_type: "IMAGE", image_url: urls[0]!, text: t } };
  return { children: [], parent: { media_type: "TEXT", text: t } };
}

async function containerReady(token: string, id: string, step: string) {
  await pollUntil(
    step,
    async () => {
      const r = await http(withToken(`${API}/${id}?fields=status,error_message`, token));
      const j = r.json as { status?: string; error_message?: string };
      if (j.status === "FINISHED") return { state: "done" };
      if (j.status === "ERROR" || j.status === "EXPIRED") return { state: "error", detail: `${j.status}${j.error_message ? `: ${j.error_message}` : ""}` };
      return { state: "wait" };
    },
    { attempts: 60, intervalMs: 5000 },
  );
}

export const threads: Publisher = {
  platform: "threads",
  account: "threads",

  async validate(input, { live }) {
    const problems: string[] = [];
    const t = text(input);
    if (!t && !input.assets.length) problems.push("threads: post is empty");
    const n = threadsLength(t);
    if (n > PLATFORM_LIMITS.threads.maxChars) problems.push(`threads: post is ${n} characters, limit ${PLATFORM_LIMITS.threads.maxChars}`);
    const links = distinctLinks(t).length;
    if (links > MAX_LINKS) problems.push(`threads: post has ${links} links; Threads allows ${MAX_LINKS}`);
    for (const a of input.assets) {
      if (!["image/jpeg", "image/png"].includes(a.mime)) problems.push(`threads: image ${a.id} is ${a.mime}; only JPEG and PNG are accepted`);
      if (a.width < 320 || a.width > 1440) problems.push(`threads: image ${a.id} is ${a.width}px wide; Threads needs 320 to 1440`);
    }
    if (live) {
      const { token } = await auth();
      if (!token) problems.push("threads: account not connected (access token missing)");
      if (input.assets.some((a) => !a.publicUrl) && !loadConfig().PUBLIC_URL) {
        problems.push("threads: image has no public URL yet (blog not published and PUBLIC_URL not set)");
      }
    }
    return problems;
  },

  async plan(input): Promise<PublishPlan> {
    const { userId } = await auth();
    const t = text(input);
    const urls = input.assets.map((a) => a.publicUrl ?? `<public url of ${a.path}>`);
    const { children, parent } = mediaParams(input, urls, t);
    const h = { "Content-Type": "application/x-www-form-urlencoded" };
    const tok = { access_token: "[redacted]" };
    return {
      platform: "threads",
      steps: [
        ...children.map((c) => ({ method: "POST", url: `${API}/${userId}/threads`, headers: h, body: { ...c, ...tok } })),
        { method: "POST", url: `${API}/${userId}/threads`, headers: h, body: { ...parent, ...tok } },
        { method: "GET", url: `${API}/<container id>?fields=status,error_message&access_token=[redacted]`, note: "wait until FINISHED" },
        { method: "POST", url: `${API}/${userId}/threads_publish`, headers: h, body: { creation_id: "<container id>", ...tok } },
        { method: "GET", url: `${API}/<media id>?fields=permalink&access_token=[redacted]` },
      ],
      summary: { text: t, images: urls },
    };
  },

  async publish(input): Promise<PublishResult> {
    const { token, userId } = await auth();
    if (!token) throw new PublishError("Threads account is not connected", "definite");
    const t = text(input);
    const urls: string[] = [];
    for (const a of input.assets) {
      const u = await ensurePublicUrl(a);
      if (!u) throw new PublishError(`image ${a.id} has no public URL`, "definite");
      urls.push(u);
    }
    if (urls.length) await noteStep(`Checking the image${urls.length === 1 ? " is" : "s are"} reachable online`);
    for (const u of urls) {
      const live = await waitForUrl(u, timing.now() + 5 * 60_000, 15_000);
      if (!live) throw new PublishError(`image URL does not answer 200: ${u}`, "definite");
    }
    const create = async (params: Record<string, string>) => {
      const r = await http(`${API}/${userId}/threads`, { method: "POST", body: new URLSearchParams({ ...params, access_token: token }) });
      const id = (r.json as { id?: string }).id;
      if (!id) throw new Error("no container id in the answer");
      return id;
    };
    const { children, parent } = mediaParams(input, urls, t);
    const childIds: string[] = [];
    for (const c of children) {
      const id = await pre("Threads carousel item", () => create(c));
      await pre("Threads carousel item processing", () => containerReady(token, id, "Threads carousel item processing"));
      childIds.push(id);
    }
    if (childIds.length) parent.children = childIds.join(",");
    const containerId = await pre("Threads container", () => create(parent));
    await pre("Threads container processing", () => containerReady(token, containerId, "Threads container processing"));

    const published = await commitStep("Threads publish", () =>
      http(`${API}/${userId}/threads_publish`, { method: "POST", body: new URLSearchParams({ creation_id: containerId, access_token: token }) }),
    );
    const mediaId = (published.json as { id?: string }).id;
    if (!mediaId) throw new PublishError("Threads answered without a media id; check Threads before retrying", "ambiguous", published.json);

    let permalink = "";
    const warnings: string[] = [];
    try {
      const r = await http(withToken(`${API}/${mediaId}?fields=permalink`, token));
      permalink = (r.json as { permalink?: string }).permalink ?? "";
    } catch (err) {
      warnings.push(`Threads post is live but its link could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { externalId: mediaId, url: permalink, raw: { mediaId, containerId, childIds, permalink }, warnings: warnings.length ? warnings : undefined };
  },

  async check(): Promise<CheckResult> {
    const { acc, token } = await auth();
    if (!token || !acc) return { ok: false, detail: "Threads token missing" };
    let current = token;
    let expiresAt = acc.expiresAt ?? undefined;
    const issuedRaw = acc.meta.tokenIssuedAt;
    const issued = typeof issuedRaw === "string" ? new Date(issuedRaw) : acc.updatedAt;
    const refresh = metaTokenNeedsRefresh({ issuedAt: issued, expiresAt: acc.expiresAt ?? null });
    try {
      if (refresh) {
        const r = await http(`https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`);
        const j = r.json as { access_token: string; expires_in?: number };
        current = j.access_token;
        expiresAt = new Date(Date.now() + (j.expires_in ?? 60 * 86_400) * 1000);
        await saveAccount("threads", { secret: { accessToken: current }, meta: { tokenIssuedAt: new Date().toISOString() }, expiresAt });
        await recordEvent({ type: "account.refreshed", entity: "account", data: { kind: "threads" } });
      }
      const me = await http(withToken(`${API}/me?fields=id,username`, current));
      const j = me.json as { id?: string; username?: string };
      if (j.id && acc.meta.userId !== j.id) await saveAccount("threads", { meta: { userId: j.id, username: j.username } });
      return { ok: true, detail: `connected as @${j.username ?? "?"}${refresh ? "; token refreshed" : ""}`, expiresAt };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err), expiresAt };
    }
  },

  async metrics(externalId): Promise<Partial<MetricRow>> {
    const { token } = await auth();
    if (!token) return {};
    const r = await http(withToken(`${API}/${encodeURIComponent(externalId)}/insights?metric=views,likes,replies,reposts,quotes`, token));
    const v = insightValues(r.json);
    return { impressions: v.views ?? null, likes: v.likes ?? null, comments: v.replies ?? null, reposts: (v.reposts ?? 0) + (v.quotes ?? 0), raw: r.json };
  },
};

/** Meta insights: data[{name, values:[{value}]}] or data[{name, total_value:{value}}]. */
export function insightValues(json: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const data = (json as { data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] })?.data ?? [];
  for (const d of data) {
    const v = d.total_value?.value ?? d.values?.[d.values.length - 1]?.value;
    if (typeof v === "number") out[d.name] = v;
  }
  return out;
}

/**
 * Delete a live post (verified 2026-12-15 against developers.facebook.com/documentation/threads/posts/delete-posts):
 * DELETE /{threads-media-id} with access_token -> {success, deleted_id}. Needs the threads_delete permission;
 * at most 100 deletes a day. Threads does not let apps edit posts.
 */
export async function threadsDeleteLive(mediaId: string): Promise<void> {
  const { token } = await auth();
  if (!token) throw new Error("Threads account is not connected");
  try {
    await http(withToken(`${API}/${encodeURIComponent(mediaId)}`, token), { method: "DELETE" });
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return;
    if (err instanceof HttpError && (err.status === 403 || /threads_delete|permission/i.test(JSON.stringify(err.body ?? "")))) {
      throw new Error("Threads refused the delete: reconnect Threads with the delete permission (threads_delete) turned on");
    }
    throw err;
  }
}
