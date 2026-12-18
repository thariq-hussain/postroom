/**
 * X publisher: single post or thread with one image on the first post.
 *
 * Verified 2026-12-15 against docs.x.com: x-api/media/upload-media, x-api/posts/create-post,
 * x-api/media/quickstart/best-practices and fundamentals/authentication/oauth-2-0/authorization-code.
 *
 * API v2 on api.x.com, OAuth 2.0 user context token (scopes tweet.read, tweet.write, users.read,
 * media.write, offline.access). Access tokens last 2 hours; offline.access gives a refresh token.
 * Endpoints used:
 *   POST /2/oauth2/token          form: grant_type=refresh_token, refresh_token, client_id (public client);
 *                                 confidential clients add HTTP Basic client_id:client_secret
 *   POST /2/media/upload          multipart/form-data: media (raw bytes), media_category=tweet_image -> data.id
 *                                 (no other fields allowed; images up to 5 MB, JPG PNG GIF WEBP)
 *   POST /2/tweets                {text, media: {media_ids: [id]}} then {text, reply: {in_reply_to_tweet_id}} -> 201 data.id
 *   GET  /2/tweets/{id}?tweet.fields=public_metrics   (metrics)
 *   GET  /2/users/me              (check)
 * The daily accounts check refreshes the token, so the refresh token is used at least once a day.
 * Not verified live: whether refresh tokens rotate on every use (a new one is saved whenever it is returned).
 * Monthly write cap: counted from events of type "x.write" in the current UTC month; cap in
 * accounts.meta.monthlyWriteCap (default 500).
 */
import { noteStep } from "../pipeline/pub-progress.js";
import { and, count, eq, gte } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getAccount, getSecret, saveAccount } from "../lib/accounts.js";
import { recordEvent } from "../lib/events.js";
import { recordXCall } from "../lib/x-usage.js";
import { readAssetBytes } from "./assets.js";
import { HttpError, commitStep, http, pre } from "./http.js";
import { PublishError, type CheckResult, type MetricRow, type PublishInput, type PublishPlan, type PublishResult, type Publisher } from "./types.js";
import { REDACTED_AUTH, fillLink, xLength } from "./util.js";

const API = "https://api.x.com";
export const DEFAULT_X_MONTHLY_CAP = 500;
const X_MAX = 280;
/** Simple (non chunked) image upload limit. */
export const X_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Posts in order: body first, then thread items (a thread that repeats the body is not doubled). */
export function xPosts(input: Pick<PublishInput, "variant" | "link">): string[] {
  const body = fillLink(input.variant.body, input.link).trim();
  const thread = (input.variant.extras.thread ?? []).map((t) => fillLink(t, input.link).trim()).filter(Boolean);
  if (!thread.length) return body ? [body] : [];
  // Compare ignoring spacing, so an edit that only changed whitespace doesn't post the opening twice.
  const same = (a: string, b: string) => a.replace(/\s+/g, " ") === b.replace(/\s+/g, " ");
  if (!body || same(thread[0]!, body)) return thread;
  return [body, ...thread];
}

function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function xWritesThisMonth(now = new Date()): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(schema.events)
    .where(and(eq(schema.events.type, "x.write"), gte(schema.events.at, monthStartUtc(now))));
  return Number(row?.n ?? 0);
}

async function monthlyCap(): Promise<number> {
  const acc = await getAccount("x");
  const cap = Number(acc?.meta.monthlyWriteCap);
  return Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_X_MONTHLY_CAP;
}

type XSecret = { accessToken?: string; refreshToken?: string; clientId?: string; clientSecret?: string };

// One refresh at a time: X rotates the refresh token on use, so two overlapping refreshes (a post and the
// metrics pull, say) would spend the same refresh token twice and the second would fail.
let refreshing: Promise<string> | null = null;

function refresh(secret: XSecret): Promise<string> {
  if (!refreshing) {
    refreshing = doRefresh(secret).finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

async function doRefresh(secret: XSecret): Promise<string> {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (secret.clientSecret) {
    headers.Authorization = `Basic ${Buffer.from(`${secret.clientId}:${secret.clientSecret}`).toString("base64")}`;
  }
  const r = await http(`${API}/2/oauth2/token`, {
    method: "POST",
    headers,
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: secret.refreshToken ?? "", client_id: secret.clientId ?? "" }),
  });
  const j = r.json as { access_token: string; refresh_token?: string; expires_in?: number };
  await saveAccount("x", {
    secret: { accessToken: j.access_token, ...(j.refresh_token ? { refreshToken: j.refresh_token } : {}) },
    expiresAt: j.expires_in ? new Date(Date.now() + j.expires_in * 1000) : null,
  });
  await recordEvent({ type: "account.refreshed", entity: "account", data: { kind: "x" } });
  return j.access_token;
}

/** A usable access token, refreshed when it expires within 5 minutes. */
async function accessToken(): Promise<string> {
  const acc = await getAccount("x");
  const secret = (await getSecret("x")) as XSecret | undefined;
  if (!secret?.accessToken && !secret?.refreshToken) return "";
  const soon = !acc?.expiresAt || acc.expiresAt.getTime() - Date.now() < 5 * 60_000;
  if (soon && secret.refreshToken && secret.clientId) return refresh(secret);
  return secret.accessToken ?? "";
}

export const x: Publisher = {
  platform: "x",
  account: "x",

  async validate(input, { live }) {
    const problems: string[] = [];
    const posts = xPosts(input);
    if (!posts.length) problems.push("x: post text is empty");
    if (posts.length > 25) problems.push("x: thread has more than 25 posts");
    posts.forEach((p, i) => {
      const n = xLength(p);
      if (n > X_MAX) problems.push(`x: post ${i + 1} is ${n} characters, limit ${X_MAX}`);
    });
    if (!input.assets[0]) problems.push("x: missing image");
    if (live) {
      const acc = await getAccount("x");
      const secret = (await getSecret("x")) as XSecret | undefined;
      if (!secret?.accessToken && !secret?.refreshToken) problems.push("x: account not connected (token missing)");
      const expired = acc?.expiresAt && acc.expiresAt.getTime() <= input.now.getTime();
      if (expired && !(secret?.refreshToken && secret?.clientId)) problems.push("x: token expired and no refresh token; reconnect the account");
      const used = await xWritesThisMonth(input.now);
      const cap = await monthlyCap();
      if (used + posts.length > cap) problems.push(`x: monthly write cap reached (${used} of ${cap} used, this needs ${posts.length})`);
    }
    return problems;
  },

  async plan(input): Promise<PublishPlan> {
    const posts = xPosts(input);
    const img = input.assets[0];
    const steps = [
      {
        method: "POST",
        url: `${API}/2/media/upload`,
        headers: { ...REDACTED_AUTH },
        body: { media: img ? `<${img.mime} ${img.sha256}>` : undefined, media_category: "tweet_image" },
      },
      ...posts.map((text, i) => ({
        method: "POST",
        url: `${API}/2/tweets`,
        headers: { ...REDACTED_AUTH, "Content-Type": "application/json" },
        body: i === 0 ? { text, media: { media_ids: ["<media id>"] } } : { text, reply: { in_reply_to_tweet_id: `<id of post ${i}>` } },
      })),
    ];
    return { platform: "x", steps, summary: { posts, image: img?.path } };
  },

  async publish(input): Promise<PublishResult> {
    const posts = xPosts(input);
    if (!posts.length) throw new PublishError("X post is empty", "definite");
    const used = await xWritesThisMonth(input.now);
    const cap = await monthlyCap();
    if (used + posts.length > cap) {
      throw new PublishError(`X monthly write cap reached: ${used} of ${cap} used, this post needs ${posts.length}`, "definite");
    }
    const token = await pre("X token", accessToken);
    if (!token) throw new PublishError("X account is not connected", "definite");
    const auth = { Authorization: `Bearer ${token}` };

    let mediaId: string | undefined;
    const asset = input.assets[0];
    if (asset) {
      const bytes = await readAssetBytes(asset);
      if (bytes.length > X_MAX_IMAGE_BYTES) {
        throw new PublishError(`X image is ${(bytes.length / 1048576).toFixed(1)} MB; the limit is 5 MB`, "definite");
      }
      mediaId = await pre("X media upload", async () => {
        const form = new FormData();
        form.append("media", new Blob([new Uint8Array(bytes)], { type: asset.mime }), asset.path.split("/").pop() ?? "image.png");
        form.append("media_category", "tweet_image");
        const r = await http(`${API}/2/media/upload`, { method: "POST", headers: auth, body: form, timeoutMs: 120_000 });
        const id = (r.json as { data?: { id?: string } }).data?.id;
        if (!id) throw new Error("upload returned no media id");
        return id;
      });
    }

    const ids: string[] = [];
    const post = async (text: string, i: number) => {
      const body = i === 0 ? { text, ...(mediaId ? { media: { media_ids: [mediaId] } } : {}) } : { text, reply: { in_reply_to_tweet_id: ids[i - 1] } };
      const r = await http(`${API}/2/tweets`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const id = (r.json as { data?: { id?: string } }).data?.id;
      if (!id) throw new Error("no post id in the answer");
      ids.push(id);
      await recordXCall({ kind: "post", text });
      await recordEvent({ type: "x.write", entity: "publication", entityId: input.publicationId, data: { postId: id, index: i } });
    };

    const acc = await getAccount("x");
    const user = typeof acc?.meta.username === "string" && acc.meta.username ? acc.meta.username : "i";
    const urlOf = (id: string) => (user === "i" ? `https://x.com/i/status/${id}` : `https://x.com/${user}/status/${id}`);

    await commitStep("X create post", () => post(posts[0]!, 0));
    for (let i = 1; i < posts.length; i++) {
      try {
        await noteStep(`Posting reply ${i} of ${posts.length - 1} to the X thread`);
        await post(posts[i]!, i);
      } catch (err) {
        throw new PublishError(
          `X thread partly posted: ${ids.length} of ${posts.length} posts are live (${err instanceof Error ? err.message : String(err)}). Finish or delete it by hand.`,
          "ambiguous",
          { ids },
          { externalId: ids[0], url: urlOf(ids[0]!) },
        );
      }
    }
    return { externalId: ids[0]!, url: urlOf(ids[0]!), raw: { ids, mediaId } };
  },

  async check(): Promise<CheckResult> {
    const acc = await getAccount("x");
    try {
      const token = await accessToken();
      if (!token) return { ok: false, detail: "X token missing" };
      const r = await http(`${API}/2/users/me`, { headers: { Authorization: `Bearer ${token}` } });
      const me = (r.json as { data?: { username?: string; id?: string } }).data;
      const username = me?.username;
      await recordXCall({ kind: "user-read", id: me?.id ?? username ?? "me" });
      const fresh = await getAccount("x");
      if (username && fresh && fresh.meta.username !== username) await saveAccount("x", { meta: { username } });
      const used = await xWritesThisMonth();
      const secret = (await getSecret("x")) as XSecret | undefined;
      return {
        ok: true,
        detail: `connected as @${username ?? "?"}; ${used} of ${await monthlyCap()} writes used this month`,
        expiresAt: fresh?.expiresAt ?? undefined,
        renewable: Boolean(secret?.refreshToken && secret.clientId),
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err), expiresAt: acc?.expiresAt ?? undefined };
    }
  },

  async metrics(externalId): Promise<Partial<MetricRow>> {
    const token = await accessToken();
    if (!token) return {};
    const r = await http(`${API}/2/tweets/${encodeURIComponent(externalId)}?tweet.fields=public_metrics`, { headers: { Authorization: `Bearer ${token}` } });
    await recordXCall({ kind: "post-read", id: externalId });
    const m = (r.json as { data?: { public_metrics?: Record<string, number> } }).data?.public_metrics ?? {};
    return {
      impressions: m.impression_count ?? null,
      likes: m.like_count ?? null,
      comments: m.reply_count ?? null,
      reposts: (m.retweet_count ?? 0) + (m.quote_count ?? 0),
      raw: m,
    };
  },
};

/**
 * Delete a live post (and the rest of its thread, last first). X does not let apps edit posts.
 * DELETE /2/tweets/{id} (verified 2026-12-15 against docs.x.com x-api/posts/delete-post): 200 {data: {deleted}}.
 * A post that is already gone (404) counts as deleted.
 */
export async function xDeleteLive(ids: string[]): Promise<{ deleted: string[] }> {
  const token = await accessToken();
  if (!token) throw new Error("X account is not connected");
  const deleted: string[] = [];
  for (const id of [...ids].reverse()) {
    if (!/^\d{1,19}$/.test(id)) continue;
    try {
      await http(`${API}/2/tweets/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
      await recordXCall({ kind: "delete" });
    } catch (err) {
      if (!(err instanceof HttpError && err.status === 404)) throw err;
    }
    deleted.push(id);
    await recordEvent({ type: "x.write", entity: "publication", data: { deletedPostId: id } });
  }
  return { deleted };
}

export type XPostRead = {
  id: string;
  text: string;
  author: { username: string; name: string } | null;
  createdAt: string | null;
  /** Photos and the poster frame of videos, plus a playable mp4 for videos and GIFs. */
  media: { type: "photo" | "video"; url: string }[];
  /** The post it quotes, when there is one. */
  quoted: { text: string; author: string | null } | null;
};

type XMedia = {
  media_key?: string;
  type?: string;
  url?: string;
  preview_image_url?: string;
  variants?: { bit_rate?: number; content_type?: string; url?: string }[];
};

/** The mp4 to look at: the best one up to about 2 Mbps, so a minute of video stays well under the size cap. */
export function pickXVideo(variants: XMedia["variants"]): string | null {
  const mp4 = (variants ?? []).filter((v) => v.content_type === "video/mp4" && v.url);
  if (!mp4.length) return null;
  mp4.sort((a, b) => (a.bit_rate ?? 0) - (b.bit_rate ?? 0));
  const ok = mp4.filter((v) => (v.bit_rate ?? 0) <= 2_200_000);
  return (ok.length ? ok[ok.length - 1]! : mp4[0]!).url!;
}

/**
 * Read one post the owner shared, with its author, media and the post it quotes.
 * GET /2/tweets/{id} with expansions author_id, attachments.media_keys, referenced_tweets.id and
 * media.fields variants (verified 2026-12-17 against docs.x.com x-api/posts/get-post-by-id and
 * fundamentals/data-dictionary#media). Returns null without a connected X account or when X refuses.
 * Counted as one post read, one user read and one more post read for a quoted post.
 */
export async function xReadPost(id: string): Promise<XPostRead | null> {
  const token = await accessToken();
  if (!token) return null;
  const q = new URLSearchParams({
    "tweet.fields": "created_at,author_id,note_tweet,referenced_tweets,attachments",
    expansions: "author_id,attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id",
    "media.fields": "type,url,preview_image_url,variants",
    "user.fields": "username,name",
  });
  const r = await http(`${API}/2/tweets/${encodeURIComponent(id)}?${q}`, { headers: { Authorization: `Bearer ${token}` } });
  await recordXCall({ kind: "post-read", id });
  type T = { id?: string; text?: string; author_id?: string; created_at?: string; note_tweet?: { text?: string }; referenced_tweets?: { type?: string; id?: string }[]; attachments?: { media_keys?: string[] } };
  const j = r.json as { data?: T; includes?: { users?: { id?: string; username?: string; name?: string }[]; media?: XMedia[]; tweets?: T[] } };
  const d = j.data;
  if (!d?.id) return null;
  const users = j.includes?.users ?? [];
  const userOf = (uid?: string) => users.find((u) => u.id === uid);
  const author = userOf(d.author_id);
  if (author?.id) await recordXCall({ kind: "user-read", id: author.id });
  const media: XPostRead["media"] = [];
  for (const key of d.attachments?.media_keys ?? []) {
    const m = (j.includes?.media ?? []).find((x) => x.media_key === key);
    if (!m) continue;
    if (m.type === "photo" && m.url) media.push({ type: "photo", url: m.url });
    else if (m.type === "video" || m.type === "animated_gif") {
      const v = pickXVideo(m.variants);
      if (v) media.push({ type: "video", url: v });
      else if (m.preview_image_url) media.push({ type: "photo", url: m.preview_image_url });
    }
  }
  const qRef = d.referenced_tweets?.find((t) => t.type === "quoted");
  const qt = qRef ? (j.includes?.tweets ?? []).find((t) => t.id === qRef.id) : undefined;
  if (qt?.id) await recordXCall({ kind: "post-read", id: qt.id });
  return {
    id: d.id,
    text: d.note_tweet?.text || d.text || "",
    author: author?.username ? { username: author.username, name: author.name ?? author.username } : null,
    createdAt: d.created_at ?? null,
    media,
    quoted: qt ? { text: qt.note_tweet?.text || qt.text || "", author: userOf(qt.author_id)?.username ?? null } : null,
  };
}
