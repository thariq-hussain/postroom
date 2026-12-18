/**
 * LinkedIn publisher (member posts).
 *
 * Verified 2026-12-15 against learn.microsoft.com/linkedin/marketing/community-management/shares/
 * (posts-api, images-api, vector-asset-api upload section, comments-api, little-text-format) and
 * learn.microsoft.com/linkedin/shared/authentication/programmatic-refresh-tokens. Latest version listed: 202611.
 *
 * Versioned REST API: header LinkedIn-Version (default 202611, override with accounts.meta.linkedinVersion;
 * each version is supported for about a year), X-Restli-Protocol-Version: 2.0.0.
 * Endpoints used:
 *   POST /rest/images?action=initializeUpload   {initializeUploadRequest: {owner: urn:li:person:..}} -> value.uploadUrl, value.image
 *   PUT  <uploadUrl>                            raw image bytes, Authorization: Bearer (JPG, PNG, GIF)
 *   GET  /rest/images/{imageUrn}                status: WAITING_UPLOAD | PROCESSING | AVAILABLE | PROCESSING_FAILED
 *   POST /rest/posts                            the commit point; 201 with the post URN in the x-restli-id header
 *   POST /rest/socialActions/{postUrn}/comments {actor, object, message: {text}} (plain text) first comment with the link
 *   GET  /rest/socialActions/{postUrn}          likesSummary / commentsSummary (metrics)
 *   GET  /v2/userinfo                           account check (OpenID Connect)
 *   POST https://www.linkedin.com/oauth/v2/accessToken  grant_type=refresh_token (only for apps LinkedIn has
 *                                               approved for programmatic refresh tokens; others reconnect every 60 days)
 * Commentary is "little text": the 15 reserved characters | { } @ [ ] ( ) < > # \ * _ ~ are escaped and
 * hashtags become {hashtag|\#|tag}.
 * Not verified live: the socialActions summary field names used for metrics.
 */
import { noteStep } from "../pipeline/pub-progress.js";
import { getAccount, getSecret, saveAccount } from "../lib/accounts.js";
import { recordEvent } from "../lib/events.js";
import { PLATFORM_LIMITS, countChars } from "../lib/text-rules.js";
import { readAssetBytes } from "./assets.js";
import { HttpError, commitStep, http, pollUntil, pre } from "./http.js";
import { PublishError, type CheckResult, type MetricRow, type PublishInput, type PublishPlan, type PublishResult, type Publisher } from "./types.js";
import { REDACTED_AUTH, fillLink } from "./util.js";

const API = "https://api.linkedin.com";
export const DEFAULT_LINKEDIN_VERSION = "202611";
const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
/** Refresh (where possible) when the access token has less than this left. */
const REFRESH_BEFORE_MS = 10 * 86_400_000;
const COMMENT_MAX = 1250;

async function versionHeader(): Promise<string> {
  const acc = await getAccount("linkedin");
  const v = acc?.meta.linkedinVersion;
  return typeof v === "string" && /^\d{6}$/.test(v) ? v : DEFAULT_LINKEDIN_VERSION;
}

function restHeaders(token: string, version: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": version,
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  };
}

/** LinkedIn "little text": reserved characters are escaped; #word becomes a hashtag template. */
export function toLittleText(text: string): string {
  const parts: string[] = [];
  const re = /#([\p{L}\p{N}_]+)/gu;
  let last = 0;
  const esc = (s: string) => s.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);
  for (const m of text.matchAll(re)) {
    parts.push(esc(text.slice(last, m.index)));
    parts.push(`{hashtag|\\#|${m[1]}}`);
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(esc(text.slice(last)));
  return parts.join("");
}

/** The scope LinkedIn needs for POST /rest/socialActions/{urn}/comments (Community Management API product). */
export const LINKEDIN_COMMENT_SCOPE = "w_member_social_feed";

/** True only when the saved sign-in was granted comment access; older sign-ins never were. */
export function linkedinCanComment(meta: Record<string, unknown> | undefined): boolean {
  const granted = typeof meta?.grantedScopes === "string" ? meta.grantedScopes : "";
  return granted.split(/[\s,]+/).includes(LINKEDIN_COMMENT_SCOPE);
}

/**
 * Post text and first comment. Without comment access LinkedIn refuses every comment (403
 * partnerApiSocialActions.CREATE), which would leave the post without its link, so the comment text
 * (which carries the link) goes at the end of the post instead.
 */
export function linkedinTexts(input: Pick<PublishInput, "variant" | "link">, canComment: boolean) {
  let body = fillLink(input.variant.body, input.link).trim();
  let comment = fillLink(input.variant.extras.firstComment ?? "", input.link).trim();
  if (input.link && !comment.includes(input.link)) comment = comment ? `${comment}\n${input.link}` : input.link;
  if (!canComment && comment) {
    body = body ? `${body}\n\n${comment}` : comment;
    comment = "";
  }
  return { body, comment };
}

async function texts(input: PublishInput) {
  const acc = await getAccount("linkedin");
  return linkedinTexts(input, linkedinCanComment(acc?.meta));
}

async function auth(): Promise<{ token: string; personUrn: string; expiresAt: Date | null }> {
  const acc = await getAccount("linkedin");
  const secret = await getSecret("linkedin");
  const token = typeof secret?.accessToken === "string" ? secret.accessToken : "";
  const personUrn = typeof acc?.meta.personUrn === "string" ? acc.meta.personUrn : "";
  return { token, personUrn, expiresAt: acc?.expiresAt ?? null };
}

type LinkedInSecret = { accessToken?: string; refreshToken?: string; clientId?: string; clientSecret?: string };

/**
 * Programmatic refresh. LinkedIn only returns refresh tokens to approved partner apps; when the account has
 * no refresh token (the usual case for a personal app) the token must be reconnected before it expires.
 */
async function refreshIfPossible(): Promise<{ refreshed: boolean; expiresAt: Date | null }> {
  const acc = await getAccount("linkedin");
  const s = (await getSecret("linkedin")) as LinkedInSecret | undefined;
  const expiresAt = acc?.expiresAt ?? null;
  if (!s?.refreshToken || !s.clientId || !s.clientSecret) return { refreshed: false, expiresAt };
  if (expiresAt && expiresAt.getTime() - Date.now() > REFRESH_BEFORE_MS) return { refreshed: false, expiresAt };
  const r = await http(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: s.refreshToken, client_id: s.clientId, client_secret: s.clientSecret }),
  });
  const j = r.json as { access_token?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number };
  if (!j.access_token) throw new Error("LinkedIn refresh answered without an access token");
  const next = new Date(Date.now() + (j.expires_in ?? 60 * 86_400) * 1000);
  await saveAccount("linkedin", {
    secret: { accessToken: j.access_token, ...(j.refresh_token ? { refreshToken: j.refresh_token } : {}) },
    meta: j.refresh_token_expires_in ? { refreshTokenExpiresAt: new Date(Date.now() + j.refresh_token_expires_in * 1000).toISOString() } : {},
    expiresAt: next,
  });
  await recordEvent({ type: "account.refreshed", entity: "account", data: { kind: "linkedin" } });
  return { refreshed: true, expiresAt: next };
}

function postBody(author: string, commentary: string, imageUrn: string, title: string) {
  return {
    author,
    commentary,
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    content: { media: { id: imageUrn, title } },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
}

export const linkedin: Publisher = {
  platform: "linkedin",
  account: "linkedin",

  async validate(input, { live }) {
    const problems: string[] = [];
    const { body, comment } = await texts(input);
    if (!body) problems.push("linkedin: post text is empty");
    if (countChars(body) > PLATFORM_LIMITS.linkedin.maxChars) problems.push(`linkedin: post is ${countChars(body)} characters, limit ${PLATFORM_LIMITS.linkedin.maxChars}`);
    if (countChars(comment) > COMMENT_MAX) problems.push(`linkedin: first comment is longer than ${COMMENT_MAX} characters`);
    if (!input.assets[0]) problems.push("linkedin: missing image");
    if (live) {
      const a = await auth();
      if (!a.token) problems.push("linkedin: account not connected (access token missing)");
      if (!/^urn:li:(person|organization):/.test(a.personUrn)) problems.push("linkedin: account meta.personUrn is missing");
      if (a.expiresAt && a.expiresAt.getTime() <= input.now.getTime()) problems.push("linkedin: access token has expired; reconnect the account");
    }
    return problems;
  },

  async plan(input): Promise<PublishPlan> {
    const version = await versionHeader();
    const { personUrn } = await auth();
    const author = personUrn || "<meta.personUrn>";
    const { body, comment } = await texts(input);
    const h = { ...REDACTED_AUTH, "LinkedIn-Version": version, "X-Restli-Protocol-Version": "2.0.0" };
    const img = input.assets[0];
    return {
      platform: "linkedin",
      steps: [
        { method: "POST", url: `${API}/rest/images?action=initializeUpload`, headers: h, body: { initializeUploadRequest: { owner: author } } },
        { method: "PUT", url: "<uploadUrl>", headers: { ...REDACTED_AUTH }, body: img ? `<${img.mime} ${img.sha256}>` : undefined },
        { method: "GET", url: `${API}/rest/images/<image urn>`, headers: h, note: "wait until AVAILABLE" },
        { method: "POST", url: `${API}/rest/posts`, headers: h, body: postBody(author, toLittleText(body), "<image urn>", input.post.title) },
        ...(comment
          ? [
              {
                method: "POST",
                url: `${API}/rest/socialActions/<post urn>/comments`,
                headers: h,
                body: { actor: author, object: "<post urn>", message: { text: comment } },
              },
            ]
          : []),
      ],
      summary: { text: body, firstComment: comment, image: img?.path },
    };
  },

  async publish(input): Promise<PublishResult> {
    const { token, personUrn } = await auth();
    if (!token || !personUrn) throw new PublishError("LinkedIn account is not connected", "definite");
    const version = await versionHeader();
    const h = restHeaders(token, version);
    const { body, comment } = await texts(input);
    const asset = input.assets[0];
    if (!asset) throw new PublishError("LinkedIn post has no image", "definite");
    const bytes = await readAssetBytes(asset);

    const { uploadUrl, image } = await pre("LinkedIn image upload init", async () => {
      const r = await http(`${API}/rest/images?action=initializeUpload`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ initializeUploadRequest: { owner: personUrn } }),
      });
      const v = (r.json as { value: { uploadUrl: string; image: string } }).value;
      return v;
    });
    await pre("LinkedIn image upload", () =>
      http(uploadUrl, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": asset.mime }, body: new Uint8Array(bytes), timeoutMs: 120_000 }),
    );
    await pre("LinkedIn image processing", () =>
      pollUntil(
        "LinkedIn image processing",
        async () => {
          const r = await http(`${API}/rest/images/${encodeURIComponent(image)}`, { headers: h });
          const status = (r.json as { status?: string }).status;
          if (status === "AVAILABLE") return { state: "done" };
          if (status === "PROCESSING_FAILED") return { state: "error", detail: "image processing failed" };
          return { state: "wait" };
        },
        { attempts: 20, intervalMs: 3000 },
      ),
    );

    const created = await commitStep("LinkedIn create post", () =>
      http(`${API}/rest/posts`, { method: "POST", headers: h, body: JSON.stringify(postBody(personUrn, toLittleText(body), image, input.post.title)) }),
    );
    const postUrn = created.headers.get("x-restli-id") ?? (created.json as { id?: string } | undefined)?.id ?? "";
    if (!postUrn) {
      throw new PublishError("LinkedIn accepted the post but returned no id; check LinkedIn before retrying", "ambiguous", created.json);
    }
    const url = `https://www.linkedin.com/feed/update/${postUrn}/`;

    // After the commit point: a failed comment does not undo the post.
    let commentResult: unknown = null;
    let commentError: string | null = null;
    if (comment) {
      await noteStep("Adding the first comment on LinkedIn");
      try {
        const r = await http(`${API}/rest/socialActions/${encodeURIComponent(postUrn)}/comments`, {
          method: "POST",
          headers: h,
          body: JSON.stringify({ actor: personUrn, object: postUrn, message: { text: comment } }),
        });
        commentResult = r.headers.get("x-restli-id") ?? r.json ?? null;
      } catch (err) {
        commentError = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      externalId: postUrn,
      url,
      raw: { postUrn, image, firstComment: commentResult, firstCommentError: commentError },
      warnings: commentError ? [`LinkedIn post is live but the first comment failed: ${commentError}`] : undefined,
    };
  },

  async check(): Promise<CheckResult> {
    const first = await auth();
    if (!first.token) return { ok: false, detail: "LinkedIn access token missing" };
    let expiresAt = first.expiresAt;
    try {
      const refresh = await refreshIfPossible();
      expiresAt = refresh.expiresAt;
      const { token, personUrn } = refresh.refreshed ? await auth() : first;
      const r = await http(`${API}/v2/userinfo`, { headers: { Authorization: `Bearer ${token}` } });
      const sub = (r.json as { sub?: string }).sub;
      const who = personUrn ? `connected as ${personUrn}` : `connected (sub ${sub ?? "?"}); set meta.personUrn to urn:li:person:${sub ?? "<id>"}`;
      const detail = refresh.refreshed ? `${who}; token refreshed` : who;
      return { ok: true, detail, expiresAt: expiresAt ?? undefined };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err), expiresAt: expiresAt ?? undefined };
    }
  },

  async metrics(externalId): Promise<Partial<MetricRow>> {
    const { token } = await auth();
    if (!token) return {};
    const r = await http(`${API}/rest/socialActions/${encodeURIComponent(externalId)}`, { headers: restHeaders(token, await versionHeader()) });
    const j = r.json as {
      likesSummary?: { totalLikes?: number };
      commentsSummary?: { aggregatedTotalComments?: number; totalFirstLevelComments?: number };
    };
    return {
      likes: j.likesSummary?.totalLikes ?? null,
      comments: j.commentsSummary?.aggregatedTotalComments ?? j.commentsSummary?.totalFirstLevelComments ?? null,
      raw: j,
    };
  },
};

/**
 * Edit or delete a live post (verified 2026-12-15 against learn.microsoft.com linkedin posts-api):
 *   POST   /rest/posts/{encoded urn}  X-RestLi-Method: PARTIAL_UPDATE  {patch: {$set: {commentary}}}  -> 204
 *   DELETE /rest/posts/{encoded urn}  -> 204 (idempotent)
 * Needs w_member_social, the same scope as posting.
 */
export async function linkedinEditLive(postUrn: string, text: string): Promise<void> {
  const { token } = await auth();
  if (!token) throw new Error("LinkedIn account is not connected");
  const h = { ...restHeaders(token, await versionHeader()), "X-RestLi-Method": "PARTIAL_UPDATE" };
  await http(`${API}/rest/posts/${encodeURIComponent(postUrn)}`, {
    method: "POST",
    headers: h,
    body: JSON.stringify({ patch: { $set: { commentary: toLittleText(text.trim()) } } }),
  });
}

export async function linkedinDeleteLive(postUrn: string): Promise<void> {
  const { token } = await auth();
  if (!token) throw new Error("LinkedIn account is not connected");
  try {
    await http(`${API}/rest/posts/${encodeURIComponent(postUrn)}`, { method: "DELETE", headers: restHeaders(token, await versionHeader()) });
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 404)) throw err;
  }
}

/** The text that was posted (body with the link filled in), for the edit box. */
export function linkedinPostedText(input: Pick<PublishInput, "variant" | "link">): string {
  return fillLink(input.variant.body, input.link).trim();
}
