/**
 * Instagram publisher for a Business or Creator account.
 *
 * Verified 2026-12-15 against developers.facebook.com/docs/instagram-platform/content-publishing (examples use
 * graph.instagram.com/v25.0 and an Authorization: Bearer header) and the Graph API changelog (v26.0 released
 * 2026-07-29), and the token refresh against instagram-api-with-instagram-login/business-login.
 *
 * Host from accounts.meta.apiHost (default graph.instagram.com for "Instagram API with Instagram Login"; use
 * graph.facebook.com for Facebook Login), version from accounts.meta.graphVersion (default v26.0). The IG user
 * id is accounts.meta.igUserId.
 * Endpoints used:
 *   POST /{ig-user-id}/media           image_url + caption (no media_type for a single image), or
 *                                      image_url + is_carousel_item=true per slide, then
 *                                      media_type=CAROUSEL, children=<ids>, caption
 *   GET  /{container-id}?fields=status_code   IN_PROGRESS until FINISHED (ERROR / EXPIRED stop; docs: check for up to 5 min)
 *   POST /{ig-user-id}/media_publish   creation_id   <- the commit point; answers the media id
 *   GET  /{media-id}?fields=permalink
 *   GET  /{media-id}/insights?metric=views,reach,likes,comments,shares,saved   (metrics)
 *   GET  https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=...
 *        (Instagram Login tokens only; at least 24 h old and unexpired; new 60 days)
 *   GET  /{ig-user-id or me}?fields=id,username                 (check)
 * Limits: JPEG only, carousel up to 10 items (cropped to the first item's ratio), 100 API posts per 24 hours.
 * Not verified live: the media insights metric names on v26.0.
 */
import { noteStep } from "../pipeline/pub-progress.js";
import { loadConfig } from "../config.js";
import { getAccount, getSecret, saveAccount } from "../lib/accounts.js";
import { recordEvent } from "../lib/events.js";
import { PLATFORM_LIMITS, countChars } from "../lib/text-rules.js";
import { ensurePublicUrl } from "./assets.js";
import { HttpError, commitStep, http, pollUntil, pre, timing, waitForUrl } from "./http.js";
import { insightValues } from "./threads.js";
import { PublishError, type CheckResult, type MetricRow, type PublishInput, type PublishPlan, type PublishResult, type Publisher } from "./types.js";
import { REDACTED_AUTH, fillLink, metaTokenNeedsRefresh } from "./util.js";

export const DEFAULT_GRAPH_VERSION = "v26.0";

async function auth() {
  const acc = await getAccount("instagram");
  const secret = await getSecret("instagram");
  const token = typeof secret?.accessToken === "string" ? secret.accessToken : "";
  const host = typeof acc?.meta.apiHost === "string" && /^graph\.(instagram|facebook)\.com$/.test(acc.meta.apiHost) ? acc.meta.apiHost : "graph.instagram.com";
  const version = typeof acc?.meta.graphVersion === "string" && /^v\d+\.\d+$/.test(acc.meta.graphVersion) ? acc.meta.graphVersion : DEFAULT_GRAPH_VERSION;
  const igUserId = typeof acc?.meta.igUserId === "string" ? acc.meta.igUserId : "";
  return { acc, token, host, base: `https://${host}/${version}`, igUserId };
}

function caption(input: PublishInput): string {
  return fillLink(input.variant.body, null).trim();
}

function hashtagCount(text: string): number {
  return (text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
}

async function containerReady(base: string, token: string, id: string, step: string) {
  await pollUntil(
    step,
    async () => {
      const r = await http(`${base}/${id}?fields=status_code`, { headers: { Authorization: `Bearer ${token}` } });
      const s = (r.json as { status_code?: string }).status_code;
      if (s === "FINISHED") return { state: "done" };
      if (s === "ERROR" || s === "EXPIRED") return { state: "error", detail: s };
      if (s === "PUBLISHED") return { state: "error", detail: "container was already published" };
      return { state: "wait" };
    },
    { attempts: 30, intervalMs: 10_000 },
  );
}

export const instagram: Publisher = {
  platform: "instagram",
  account: "instagram",

  async validate(input, { live }) {
    const problems: string[] = [];
    const c = caption(input);
    if (countChars(c) > PLATFORM_LIMITS.instagram.maxChars) problems.push(`instagram: caption is ${countChars(c)} characters, limit ${PLATFORM_LIMITS.instagram.maxChars}`);
    if (hashtagCount(c) > 30) problems.push("instagram: more than 30 hashtags");
    if (!input.assets.length) problems.push("instagram: missing image");
    if (input.assets.length > 10) problems.push("instagram: carousel has more than 10 slides");
    if (live) {
      // Live only: the image pipeline renders Instagram assets as JPEG; a dry run just records the plan.
      for (const a of input.assets) {
        if (a.mime !== "image/jpeg") problems.push(`instagram: image ${a.id} is ${a.mime}; Instagram accepts JPEG only`);
      }
      const { token, igUserId } = await auth();
      if (!token) problems.push("instagram: account not connected (access token missing)");
      if (!igUserId) problems.push("instagram: account meta.igUserId is missing");
      if (input.assets.some((a) => !a.publicUrl) && !loadConfig().PUBLIC_URL) {
        problems.push("instagram: image has no public URL yet (blog not published and PUBLIC_URL not set)");
      }
    }
    return problems;
  },

  async plan(input): Promise<PublishPlan> {
    const { base, igUserId } = await auth();
    const user = igUserId || "<meta.igUserId>";
    const c = caption(input);
    const urls = input.assets.map((a) => a.publicUrl ?? `<public url of ${a.path}>`);
    const h = { ...REDACTED_AUTH, "Content-Type": "application/x-www-form-urlencoded" };
    const carousel = urls.length >= 2;
    return {
      platform: "instagram",
      steps: [
        ...(carousel ? urls.map((u) => ({ method: "POST", url: `${base}/${user}/media`, headers: h, body: { image_url: u, is_carousel_item: "true" } })) : []),
        {
          method: "POST",
          url: `${base}/${user}/media`,
          headers: h,
          body: carousel ? { media_type: "CAROUSEL", children: "<child container ids>", caption: c } : { image_url: urls[0] ?? "<missing image>", caption: c },
        },
        { method: "GET", url: `${base}/<container id>?fields=status_code`, headers: { ...REDACTED_AUTH }, note: "wait until FINISHED" },
        { method: "POST", url: `${base}/${user}/media_publish`, headers: h, body: { creation_id: "<container id>" } },
        { method: "GET", url: `${base}/<media id>?fields=permalink`, headers: { ...REDACTED_AUTH } },
      ],
      summary: { caption: c, images: urls },
    };
  },

  async publish(input): Promise<PublishResult> {
    const { token, base, igUserId } = await auth();
    if (!token || !igUserId) throw new PublishError("Instagram account is not connected", "definite");
    const c = caption(input);
    const urls: string[] = [];
    for (const a of input.assets) {
      const u = await ensurePublicUrl(a);
      if (!u) throw new PublishError(`image ${a.id} has no public URL`, "definite");
      urls.push(u);
    }
    if (urls.length) await noteStep(`Checking the image${urls.length === 1 ? " is" : "s are"} reachable online`);
    for (const u of urls) {
      if (!(await waitForUrl(u, timing.now() + 5 * 60_000, 15_000))) throw new PublishError(`image URL does not answer 200: ${u}`, "definite");
    }
    const authH = { Authorization: `Bearer ${token}` };
    const create = async (params: Record<string, string>) => {
      const r = await http(`${base}/${igUserId}/media`, { method: "POST", headers: authH, body: new URLSearchParams(params) });
      const id = (r.json as { id?: string }).id;
      if (!id) throw new Error("no container id in the answer");
      return id;
    };
    let containerId: string;
    const childIds: string[] = [];
    if (urls.length >= 2) {
      for (const u of urls) {
        const id = await pre("Instagram carousel item", () => create({ image_url: u, is_carousel_item: "true" }));
        await pre("Instagram carousel item processing", () => containerReady(base, token, id, "Instagram carousel item processing"));
        childIds.push(id);
      }
      containerId = await pre("Instagram carousel container", () => create({ media_type: "CAROUSEL", children: childIds.join(","), caption: c }));
    } else {
      containerId = await pre("Instagram container", () => create({ image_url: urls[0]!, caption: c }));
    }
    await pre("Instagram container processing", () => containerReady(base, token, containerId, "Instagram container processing"));

    const published = await commitStep("Instagram publish", () =>
      http(`${base}/${igUserId}/media_publish`, { method: "POST", headers: authH, body: new URLSearchParams({ creation_id: containerId }) }),
    );
    const mediaId = (published.json as { id?: string }).id;
    if (!mediaId) throw new PublishError("Instagram answered without a media id; check Instagram before retrying", "ambiguous", published.json);

    let permalink = "";
    const warnings: string[] = [];
    try {
      const r = await http(`${base}/${mediaId}?fields=permalink`, { headers: authH });
      permalink = (r.json as { permalink?: string }).permalink ?? "";
    } catch (err) {
      warnings.push(`Instagram post is live but its link could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { externalId: mediaId, url: permalink, raw: { mediaId, containerId, childIds, permalink }, warnings: warnings.length ? warnings : undefined };
  },

  async check(): Promise<CheckResult> {
    const { acc, token, host, base, igUserId } = await auth();
    if (!token || !acc) return { ok: false, detail: "Instagram token missing" };
    let current = token;
    let expiresAt = acc.expiresAt ?? undefined;
    const issuedRaw = acc.meta.tokenIssuedAt;
    const issued = typeof issuedRaw === "string" ? new Date(issuedRaw) : acc.updatedAt;
    const refresh = host === "graph.instagram.com" && metaTokenNeedsRefresh({ issuedAt: issued, expiresAt: acc.expiresAt ?? null });
    try {
      if (refresh) {
        const r = await http(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`);
        const j = r.json as { access_token: string; expires_in?: number };
        current = j.access_token;
        expiresAt = new Date(Date.now() + (j.expires_in ?? 60 * 86_400) * 1000);
        await saveAccount("instagram", { secret: { accessToken: current }, meta: { tokenIssuedAt: new Date().toISOString() }, expiresAt });
        await recordEvent({ type: "account.refreshed", entity: "account", data: { kind: "instagram" } });
      }
      const me = await http(`${base}/${igUserId || "me"}?fields=id,username`, { headers: { Authorization: `Bearer ${current}` } });
      const j = me.json as { username?: string };
      return { ok: true, detail: `connected as @${j.username ?? "?"}${refresh ? "; token refreshed" : ""}`, expiresAt };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err), expiresAt };
    }
  },

  async metrics(externalId): Promise<Partial<MetricRow>> {
    const { token, base } = await auth();
    if (!token) return {};
    const r = await http(`${base}/${encodeURIComponent(externalId)}/insights?metric=views,reach,likes,comments,shares,saved`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const v = insightValues(r.json);
    return { impressions: v.views ?? v.reach ?? null, likes: v.likes ?? null, comments: v.comments ?? null, reposts: v.shares ?? null, raw: r.json };
  },
};

/**
 * Instagram lets apps delete posts only for accounts connected through Facebook Login (graph.facebook.com,
 * instagram_manage_contents), verified 2026-12-15 against the IG Media reference and the 2025-12-03 changelog.
 * Captions cannot be changed through the API.
 */
export async function instagramCanDelete(): Promise<boolean> {
  const { host } = await auth();
  return host === "graph.facebook.com";
}

export async function instagramDeleteLive(mediaId: string): Promise<void> {
  const { token, host, base } = await auth();
  if (!token) throw new Error("Instagram account is not connected");
  if (host !== "graph.facebook.com") throw new Error("Instagram only lets apps delete posts for accounts connected through Facebook");
  try {
    await http(`${base}/${encodeURIComponent(mediaId)}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 404)) throw err;
  }
}
