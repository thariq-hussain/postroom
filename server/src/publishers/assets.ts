import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import type { AssetKind, Platform } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import type { Settings } from "../lib/settings.js";
import { fillTemplate } from "./util.js";
import { PublishError, type AssetRow, type VariantRow } from "./types.js";

/**
 * Which selected assets each platform sends, in order of preference. The first kind that has a selected
 * asset wins (carousel sends every selected slide). The approval hash covers exactly this list.
 */
const SINGLE_PREFS: Record<Exclude<Platform, "blog">, AssetKind[]> = {
  linkedin: ["linkedin", "og", "banner"],
  x: ["x", "banner"],
  threads: ["portrait"],
  instagram: ["portrait"],
};

/** Images committed with the blog post, so Instagram and Threads can fetch them by URL. */
const BLOG_KINDS: AssetKind[] = ["banner", "og", "portrait", "carousel"];

const INSTAGRAM_MAX_CAROUSEL = 10;
const THREADS_MAX_CAROUSEL = 20;

async function selectedAssets(postId: number): Promise<AssetRow[]> {
  return getDb()
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.postId, postId), eq(schema.assets.selected, true)))
    .orderBy(asc(schema.assets.position), asc(schema.assets.id));
}

/** Latest selected asset of a kind (highest id). */
function latestOf(all: AssetRow[], kind: AssetKind): AssetRow | undefined {
  return all.filter((a) => a.kind === kind).sort((a, b) => b.id - a.id)[0];
}

/** Carousel slides: one per position (latest id wins), ordered by position. */
function carouselOf(all: AssetRow[]): AssetRow[] {
  const byPos = new Map<number, AssetRow>();
  for (const a of all.filter((x) => x.kind === "carousel")) {
    const cur = byPos.get(a.position);
    if (!cur || a.id > cur.id) byPos.set(a.position, a);
  }
  return [...byPos.values()].sort((a, b) => a.position - b.position);
}

export async function assetsForPlatform(postId: number, platform: Platform, variant?: VariantRow): Promise<AssetRow[]> {
  const all = await selectedAssets(postId);
  if (platform === "blog") {
    const out: AssetRow[] = [];
    for (const kind of BLOG_KINDS) {
      if (kind === "carousel") out.push(...carouselOf(all));
      else {
        const a = latestOf(all, kind);
        if (a) out.push(a);
      }
    }
    return out;
  }
  const slides = carouselOf(all);
  if (platform === "instagram" && slides.length >= 2) return slides.slice(0, INSTAGRAM_MAX_CAROUSEL);
  if (platform === "threads" && slides.length >= 2 && (variant?.extras.carousel?.length ?? 0) > 0) {
    return slides.slice(0, THREADS_MAX_CAROUSEL);
  }
  for (const kind of SINGLE_PREFS[platform]) {
    const a = latestOf(all, kind);
    if (a) return [a];
  }
  return [];
}

export function mediaFile(asset: Pick<AssetRow, "path">): string {
  return path.resolve(loadConfig().MEDIA_DIR, asset.path);
}

/** Read an asset and make sure it is the exact file that was approved. */
export async function readAssetBytes(asset: AssetRow): Promise<Buffer> {
  let buf: Buffer;
  try {
    buf = await readFile(mediaFile(asset));
  } catch (err) {
    throw new PublishError(`image file missing for asset ${asset.id} (${asset.path})`, "definite", String(err));
  }
  if (sha256(buf) !== asset.sha256) {
    throw new PublishError(`image file for asset ${asset.id} changed on disk after approval`, "definite");
  }
  return buf;
}

function extFor(mime: string): string {
  if (mime === "image/jpeg") return ".jpg";
  if (mime === "image/webp") return ".webp";
  return ".png";
}

function withExt(p: string, ext: string): string {
  return /\.(png|jpe?g|webp)$/i.test(p) ? p.replace(/\.(png|jpe?g|webp)$/i, ext) : p + ext;
}

/** The {slug} value used for an asset's file name in the blog repo. */
function slugFor(slug: string, asset: AssetRow): string {
  if (asset.kind === "banner") return slug;
  if (asset.kind === "carousel") return `${slug}-carousel-${asset.position + 1}`;
  return `${slug}-${asset.kind}`;
}

/** Repo path and public URL of an asset committed with the blog post. */
export function blogAssetLocation(settings: Settings, slug: string, asset: AssetRow): { repoPath: string; publicUrl: string } {
  const values = { slug: slugFor(slug, asset), siteUrl: settings.blog.siteUrl.replace(/\/+$/, "") };
  const ext = extFor(asset.mime);
  return {
    repoPath: withExt(fillTemplate(settings.blog.imagePathTemplate, values), ext),
    publicUrl: withExt(fillTemplate(settings.blog.imageUrlTemplate, values), ext),
  };
}

/**
 * Public URL for an image that Instagram or Threads must fetch: the blog copy, or the /media fallback
 * through PUBLIC_URL (the asset is then marked public so the media route serves it).
 */
export async function ensurePublicUrl(asset: AssetRow): Promise<string | null> {
  if (asset.publicUrl) return asset.publicUrl;
  const base = loadConfig().PUBLIC_URL.replace(/\/+$/, "");
  if (!base) return null;
  const url = `${base}/media/${asset.path.split("/").map(encodeURIComponent).join("/")}`;
  await getDb().update(schema.assets).set({ publicUrl: url }).where(eq(schema.assets.id, asset.id));
  asset.publicUrl = url;
  return url;
}
