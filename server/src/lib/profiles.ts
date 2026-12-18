/**
 * The public profile of each connected social account (name, handle, profile picture), so post previews
 * look like the real account. Read-only calls to each platform's "who am I" endpoint; the picture is copied
 * into MEDIA_DIR/avatars so previews never depend on a platform CDN link that expires.
 * Best effort: a failure here never breaks a sign-in, a test or a check, and never logs a token.
 */
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { mediaPath } from "../images/index.js";
import { logger } from "./logger.js";
import { recordXCall } from "./x-usage.js";
import { getAccount, getSecret, mergeAccountMeta } from "./accounts.js";

export const PROFILE_KINDS = ["x", "linkedin", "instagram", "threads"] as const;
export type ProfileKind = (typeof PROFILE_KINDS)[number];

export type Profile = { name: string; username: string; pictureUrl: string };

type FetchLike = (input: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;
let fetchOverride: FetchLike | undefined;
/** For tests: replace fetch. Pass nothing to go back to the global fetch. */
export function setProfileFetch(f?: FetchLike): void {
  fetchOverride = f;
}
// Tests never reach a real platform: without an override, fetch fails under vitest.
const offline: FetchLike = async () => {
  throw new Error("network is off in tests");
};
const doFetch = (url: string, init?: Parameters<FetchLike>[1]) =>
  (fetchOverride ?? (process.env.VITEST ? offline : (globalThis.fetch as unknown as FetchLike)))(url, { ...init, signal: AbortSignal.timeout(10_000) });

const MAX_PICTURE_BYTES = 2_000_000;
const REFRESH_AFTER_MS = 7 * 86_400_000;
const PICTURE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
/** Picture links are only fetched from the platform's own image hosts. */
const PICTURE_HOSTS: Record<ProfileKind, string[]> = {
  x: ["twimg.com"],
  linkedin: ["licdn.com"],
  instagram: ["cdninstagram.com", "fbcdn.net"],
  threads: ["cdninstagram.com", "fbcdn.net"],
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

async function getJson(url: string, token: string): Promise<Record<string, unknown>> {
  const res = await doFetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`profile request answered ${res.status}`);
  const json = (await res.json()) as unknown;
  return json && typeof json === "object" ? (json as Record<string, unknown>) : {};
}

/** Ask the platform who the saved token belongs to. Returns blanks for what it does not say. */
export async function fetchProfile(kind: ProfileKind, token: string, meta: Record<string, unknown> = {}): Promise<Profile> {
  if (kind === "linkedin") {
    const me = await getJson("https://api.linkedin.com/v2/userinfo", token);
    const name = str(me.name) || [str(me.given_name), str(me.family_name)].filter(Boolean).join(" ");
    return { name, username: "", pictureUrl: str(me.picture) };
  }
  if (kind === "x") {
    const me = await getJson("https://api.x.com/2/users/me?user.fields=profile_image_url,name,username", token);
    const d = (me.data ?? {}) as Record<string, unknown>;
    await recordXCall({ kind: "user-read", id: str(d.id) || str(d.username) || "me" });
    // X gives a 48px "_normal" picture; the same link with "_400x400" is the full size one.
    return { name: str(d.name), username: str(d.username), pictureUrl: str(d.profile_image_url).replace(/_normal(\.\w+)$/, "_400x400$1") };
  }
  if (kind === "threads") {
    const me = await getJson("https://graph.threads.net/v1.0/me?fields=id,username,name,threads_profile_picture_url", token);
    return { name: str(me.name), username: str(me.username), pictureUrl: str(me.threads_profile_picture_url) };
  }
  // Instagram Login tokens use graph.instagram.com; older Facebook Login setups have no profile call here.
  if (str(meta.apiHost) && str(meta.apiHost) !== "graph.instagram.com") return { name: "", username: str(meta.username), pictureUrl: "" };
  const me = await getJson("https://graph.instagram.com/me?fields=user_id,username,name,profile_picture_url", token);
  return { name: str(me.name), username: str(me.username), pictureUrl: str(me.profile_picture_url) };
}

function allowedPicture(kind: ProfileKind, url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && PICTURE_HOSTS[kind].some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** Copy the picture into MEDIA_DIR/avatars/<kind>.<ext>. Returns the media path, or "" when it can't. */
async function savePicture(kind: ProfileKind, url: string): Promise<string> {
  if (!allowedPicture(kind, url)) return "";
  const res = await doFetch(url);
  if (!res.ok) return "";
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = PICTURE_TYPES[type];
  if (!ext) return "";
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length || buf.length > MAX_PICTURE_BYTES) return "";
  const rel = `avatars/${kind}.${ext}`;
  const abs = mediaPath(rel);
  await mkdir(path.dirname(abs), { recursive: true });
  // Drop an older picture saved with another extension.
  for (const f of await readdir(path.dirname(abs)).catch(() => [] as string[])) {
    if (f.startsWith(`${kind}.`) && f !== `${kind}.${ext}`) await unlink(path.join(path.dirname(abs), f)).catch(() => {});
  }
  await writeFile(abs, buf);
  return rel;
}

/**
 * Save the profile the platform reports for a connected account: profileName, username, avatar (media path)
 * and profileAt. Pass a token when it is already at hand (sign-in); otherwise the saved one is used.
 * Never throws.
 */
export async function refreshProfile(kind: ProfileKind, token?: string): Promise<boolean> {
  try {
    const acc = await getAccount(kind);
    if (!acc?.secretEnc) return false;
    const accessToken = token || str((await getSecret(kind))?.accessToken);
    if (!accessToken) return false;
    const p = await fetchProfile(kind, accessToken, acc.meta ?? {});
    const avatar = p.pictureUrl ? await savePicture(kind, p.pictureUrl).catch(() => "") : "";
    const meta: Record<string, unknown> = { profileAt: new Date().toISOString() };
    if (p.name) meta.profileName = p.name;
    if (p.username) meta.username = p.username;
    if (avatar) meta.avatar = avatar;
    await mergeAccountMeta(kind, meta);
    return true;
  } catch (err) {
    // Only the kind and the error's own words (status codes), never the token or the answer body.
    logger.warn({ kind, err: err instanceof Error ? err.message : "unknown" }, "profile refresh failed");
    return false;
  }
}

/** Refresh profiles that were never fetched or are over a week old. Used at start-up and by the daily check. */
export async function refreshStaleProfiles(): Promise<void> {
  for (const kind of PROFILE_KINDS) {
    const acc = await getAccount(kind);
    if (!acc?.secretEnc) continue;
    const at = Date.parse(str(acc.meta?.profileAt));
    if (Number.isFinite(at) && Date.now() - at < REFRESH_AFTER_MS) continue;
    await refreshProfile(kind);
  }
}
