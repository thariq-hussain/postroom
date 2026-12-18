/**
 * Edit or delete a post that already went out, where the platform allows it.
 *
 *   Blog       edit the article body, delete the article and its images (GitHub commit)
 *   LinkedIn   edit the text, delete
 *   X          delete only (the whole thread); X does not let apps edit posts
 *   Threads    delete only; needs the threads_delete permission
 *   Instagram  delete only, and only for accounts connected through Facebook Login; captions cannot be changed
 *
 * A dry-run publication was never live, so edits and deletes only change the record here. A live publication
 * is never touched while DRY_RUN or the kill switch is on. Nothing here runs on its own: each call comes from
 * the owner's press in the app, after a confirm step there.
 */
import { eq } from "drizzle-orm";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import type { Platform } from "../db/schema.js";
import { recordEvent } from "../lib/events.js";
import { getSettings, type Settings } from "../lib/settings.js";
import { PLATFORM_LIMITS, countChars } from "../lib/text-rules.js";
import { blogDeleteLive, blogEditLive } from "../publishers/blog-github.js";
import { HttpError, NetworkError } from "../publishers/http.js";
import { instagramCanDelete, instagramDeleteLive } from "../publishers/instagram.js";
import { linkedinDeleteLive, linkedinEditLive, linkedinPostedText } from "../publishers/linkedin.js";
import { threadsDeleteLive } from "../publishers/threads.js";
import type { ManageCaps, PostRow, PublicationRow, VariantRow } from "../publishers/types.js";
import { articleUrl, fillLink } from "../publishers/util.js";
import { xDeleteLive } from "../publishers/x.js";
import { refreshPostStatus } from "./publish.js";

export type ManageResult = { ok: true; message: string } | { ok: false; code: "not_found" | "conflict"; message: string };

const NAMES: Record<Platform, string> = { blog: "the blog", linkedin: "LinkedIn", x: "X", threads: "Threads", instagram: "Instagram" };

function stripFrontmatter(md: string): string {
  return md.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/^\s+/, "");
}

/** What the platform allows for a live post. Static except Instagram, which depends on how it was connected. */
export async function capsFor(platform: Platform): Promise<ManageCaps> {
  switch (platform) {
    case "blog":
      return { edit: true, delete: true };
    case "linkedin":
      return { edit: true, delete: true };
    case "x":
      return { edit: false, delete: true, editNote: "X doesn't let apps edit posts. You can delete it and post a corrected version." };
    case "threads":
      return { edit: false, delete: true, editNote: "Threads doesn't let apps edit posts. You can edit it in the Threads app." };
    case "instagram": {
      const canDelete = await instagramCanDelete().catch(() => false);
      return {
        edit: false,
        delete: canDelete,
        editNote: "Instagram doesn't let apps change a caption. You can edit it in the Instagram app.",
        ...(canDelete ? {} : { deleteNote: "Instagram only lets apps delete posts for accounts connected through Facebook. You can delete it in the Instagram app." }),
      };
    }
  }
}

async function load(pubId: number) {
  const db = getDb();
  const [pub] = await db.select().from(schema.publications).where(eq(schema.publications.id, pubId));
  if (!pub) return null;
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, pub.postId));
  const [variant] = await db.select().from(schema.variants).where(eq(schema.variants.id, pub.variantId));
  if (!post || !variant) return null;
  return { pub, post, variant, settings: await getSettings() };
}

/** The text as it stands on the platform: the last edit made here, or what was approved. */
export function currentText(pub: PublicationRow, post: PostRow, variant: VariantRow, settings: Settings): string {
  if (pub.liveText != null) return pub.liveText;
  if (pub.platform === "blog") return stripFrontmatter(post.bodyMd).trim();
  const link = articleUrl(settings, post);
  if (pub.platform === "linkedin") return linkedinPostedText({ variant, link });
  if (pub.platform === "instagram") return fillLink(variant.body, null).trim();
  return fillLink(variant.body, link).trim();
}

export type ManageInfo = {
  publicationId: number;
  platform: Platform;
  status: PublicationRow["status"];
  dryRun: boolean;
  caps: ManageCaps;
  /** Live posts can't be changed while test mode or the kill switch is on. */
  blockedReason: string | null;
  text: string;
  maxChars: number;
  editedAt: Date | null;
  deletedAt: Date | null;
};

function liveBlock(settings: Settings): string | null {
  if (loadConfig().DRY_RUN) return "Test mode is on, so the app can't change live posts. Turn test mode off first.";
  if (settings.platforms.killSwitch) return "The kill switch is on, so the app can't change live posts. Turn it off first.";
  return null;
}

export async function manageInfo(pubId: number): Promise<ManageInfo | null> {
  const ctx = await load(pubId);
  if (!ctx) return null;
  const { pub, post, variant, settings } = ctx;
  return {
    publicationId: pub.id,
    platform: pub.platform,
    status: pub.status,
    dryRun: pub.dryRun,
    caps: await capsFor(pub.platform),
    blockedReason: pub.dryRun ? null : liveBlock(settings),
    text: currentText(pub, post, variant, settings),
    maxChars: PLATFORM_LIMITS[pub.platform].maxChars,
    editedAt: pub.editedAt,
    deletedAt: pub.deletedAt,
  };
}

/** A platform error in plain words. A lost answer may still have gone through. */
function explain(platform: Platform, err: unknown, verb: "edit" | "delete"): string {
  const name = NAMES[platform];
  if (err instanceof NetworkError) return `${name} didn't answer, so the ${verb} may or may not have gone through. Check the post on ${name}.`;
  if (err instanceof HttpError) {
    if (err.status === 401) return `${name} turned down the account token. Reconnect ${name} on the Accounts screen and try again.`;
    if (err.status === 403) return `${name} refused the ${verb}. The connected account may be missing the permission for it.`;
    if (err.status === 429) return `${name} says too many requests right now. Try again in a few minutes.`;
    return `${name} refused the ${verb} (HTTP ${err.status}).`;
  }
  return err instanceof Error ? err.message : String(err);
}

function gate(pub: PublicationRow, settings: Settings): ManageResult | null {
  if (pub.status === "deleted") return { ok: false, code: "conflict", message: "This one is already deleted." };
  if (pub.status !== "published") return { ok: false, code: "conflict", message: "Only published posts can be changed here." };
  if (!pub.dryRun) {
    const block = liveBlock(settings);
    if (block) return { ok: false, code: "conflict", message: block };
  }
  return null;
}

export async function editPublication(pubId: number, rawText: string, via: "web" | "telegram"): Promise<ManageResult> {
  const ctx = await load(pubId);
  if (!ctx) return { ok: false, code: "not_found", message: "Publication not found." };
  const { pub, post, variant, settings } = ctx;
  const blocked = gate(pub, settings);
  if (blocked) return blocked;
  const caps = await capsFor(pub.platform);
  if (!caps.edit) return { ok: false, code: "conflict", message: caps.editNote ?? "This platform doesn't allow edits." };
  const text = rawText.replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, code: "conflict", message: "The text is empty." };
  const max = PLATFORM_LIMITS[pub.platform].maxChars;
  if (countChars(text) > max) return { ok: false, code: "conflict", message: `That's ${countChars(text)} characters; ${NAMES[pub.platform]} allows ${max}.` };
  if (text === currentText(pub, post, variant, settings)) return { ok: true, message: "No changes to save." };

  let raw: unknown = { dryRun: true };
  if (!pub.dryRun) {
    try {
      if (pub.platform === "linkedin") {
        if (!pub.externalId) return { ok: false, code: "conflict", message: "There's no LinkedIn post id on record for this one." };
        await linkedinEditLive(pub.externalId, text);
        raw = { postUrn: pub.externalId };
      } else if (pub.platform === "blog") {
        raw = await blogEditLive(settings, post.slug, post.title, text);
      }
    } catch (err) {
      const message = explain(pub.platform, err, "edit");
      await recordEvent({ actor: via, type: "publication.edit_failed", level: "warn", entity: "publication", entityId: pub.id, data: { platform: pub.platform, message } });
      return { ok: false, code: "conflict", message };
    }
  }
  await getDb().update(schema.publications).set({ liveText: text, editedAt: new Date() }).where(eq(schema.publications.id, pub.id));
  await recordEvent({ actor: via, type: "publication.edited", entity: "publication", entityId: pub.id, data: { platform: pub.platform, dryRun: pub.dryRun, raw } });
  return { ok: true, message: pub.dryRun ? "Saved. This was a test post, so nothing live changed." : `Updated on ${NAMES[pub.platform]}.` };
}

function responseRaw(pub: PublicationRow): Record<string, unknown> {
  const r = pub.response as { raw?: unknown } | null;
  return r && typeof r.raw === "object" && r.raw ? (r.raw as Record<string, unknown>) : {};
}

export async function deletePublication(pubId: number, via: "web" | "telegram"): Promise<ManageResult> {
  const ctx = await load(pubId);
  if (!ctx) return { ok: false, code: "not_found", message: "Publication not found." };
  const { pub, post, settings } = ctx;
  const blocked = gate(pub, settings);
  if (blocked) return blocked;
  const caps = await capsFor(pub.platform);
  if (!caps.delete) return { ok: false, code: "conflict", message: caps.deleteNote ?? "This platform doesn't allow deletes." };

  let raw: unknown = { dryRun: true };
  if (!pub.dryRun) {
    const id = pub.externalId ?? "";
    try {
      switch (pub.platform) {
        case "blog": {
          const files = Array.isArray(responseRaw(pub).files) ? (responseRaw(pub).files as { path?: string }[]) : [];
          raw = await blogDeleteLive(settings, post.slug, post.title, files.map((f) => f.path ?? ""));
          break;
        }
        case "linkedin":
          if (!id) return { ok: false, code: "conflict", message: "There's no LinkedIn post id on record for this one." };
          await linkedinDeleteLive(id);
          raw = { postUrn: id };
          break;
        case "x": {
          const ids = Array.isArray(responseRaw(pub).ids) ? (responseRaw(pub).ids as string[]) : id ? [id] : [];
          if (!ids.length) return { ok: false, code: "conflict", message: "There's no X post id on record for this one." };
          raw = await xDeleteLive(ids);
          break;
        }
        case "threads":
          if (!id) return { ok: false, code: "conflict", message: "There's no Threads post id on record for this one." };
          await threadsDeleteLive(id);
          raw = { mediaId: id };
          break;
        case "instagram":
          if (!id) return { ok: false, code: "conflict", message: "There's no Instagram post id on record for this one." };
          await instagramDeleteLive(id);
          raw = { mediaId: id };
          break;
      }
    } catch (err) {
      const message = explain(pub.platform, err, "delete");
      await recordEvent({ actor: via, type: "publication.delete_failed", level: "warn", entity: "publication", entityId: pub.id, data: { platform: pub.platform, message } });
      return { ok: false, code: "conflict", message };
    }
  }
  await getDb().update(schema.publications).set({ status: "deleted", deletedAt: new Date() }).where(eq(schema.publications.id, pub.id));
  await refreshPostStatus(pub.postId);
  await recordEvent({ actor: via, type: "publication.deleted", entity: "publication", entityId: pub.id, data: { platform: pub.platform, dryRun: pub.dryRun, raw } });
  return { ok: true, message: pub.dryRun ? "Removed. This was a test post, so nothing live changed." : `Deleted from ${NAMES[pub.platform]}.` };
}
