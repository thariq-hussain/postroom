import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import type { AssetKind } from "../db/schema.js";
import { recordEvent } from "../lib/events.js";
import { logger, redact } from "../lib/logger.js";
import { getSettings, type Settings } from "../lib/settings.js";
import { JOBS, enqueue } from "../jobs/queue.js";
import { withImageWork } from "../lib/image-runs.js";
import { voidChangedApprovals } from "../pipeline/approve.js";
import { generateImage } from "../providers/registry.js";
import { BACKGROUND_SIZES, carouselSlides, kickerFromTags, siteDomain, type TemplateKind } from "./layout.js";
import { composeImagePrompt, imageConcept, neverList } from "./prompt.js";
import { CUSTOM_DIRECTION, HOUSE_DIRECTION, directionById, conceptFromPrompt, directionFromPrompt, layoutFor, pickDirection, type CardLayout } from "./directions.js";
import { siteIcon } from "./site-icon.js";
import { composeSheet, imageMime, renderTemplate, type SheetItem, type Theme } from "./templates.js";

export { renderTemplate } from "./templates.js";
export type { TemplateInput, Theme, SlideInput } from "./templates.js";
export { TEMPLATE_SIZES, carouselSlides, fitText } from "./layout.js";

type AssetRow = typeof schema.assets.$inferSelect;
type PostRow = typeof schema.posts.$inferSelect;

/** How many earlier wide backgrounds are kept (unselected) so the web view can offer a choice. */
export const KEEP_OLD_BACKGROUNDS = 3;

// ---------------------------------------------------------------------------
// Media paths and files
// ---------------------------------------------------------------------------

export function mediaRoot(): string {
  return path.resolve(loadConfig().MEDIA_DIR);
}

/** Absolute path under MEDIA_DIR for a stored relative path. Refuses anything that escapes it. */
export function mediaPath(relative: string): string {
  if (typeof relative !== "string" || !relative.trim() || relative.includes("\0")) throw new Error("invalid media path");
  if (path.isAbsolute(relative) || /^[a-zA-Z]:[\\/]/.test(relative) || relative.startsWith("\\")) throw new Error("media path must be relative");
  const root = mediaRoot();
  const abs = path.resolve(root, relative);
  const rel = path.relative(root, abs);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error("media path escapes MEDIA_DIR");
  return abs;
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function extFor(mime: string): string {
  return mime === "image/jpeg" ? "jpg" : "png";
}

async function storeFile(postId: number, kind: AssetKind, position: number, data: Buffer, mime: string): Promise<{ rel: string; sha: string }> {
  const sha = sha256(data);
  const rel = path.posix.join("posts", String(postId), `${kind}-${position}-${sha.slice(0, 8)}.${extFor(mime)}`);
  const abs = mediaPath(rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, data);
  return { rel, sha };
}

/** Delete rows, then their files unless another row still points at the same file. */
async function deleteAssets(rows: AssetRow[]): Promise<void> {
  if (rows.length === 0) return;
  const db = getDb();
  await db.delete(schema.assets).where(inArray(schema.assets.id, rows.map((r) => r.id)));
  const paths = [...new Set(rows.map((r) => r.path))];
  const stillUsed = await db.select({ path: schema.assets.path }).from(schema.assets).where(inArray(schema.assets.path, paths));
  const keep = new Set(stillUsed.map((r) => r.path));
  for (const p of paths) {
    if (keep.has(p)) continue;
    try {
      await unlink(mediaPath(p));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") logger.warn({ err, path: p }, "could not delete media file");
    }
  }
}

function themeFrom(s: Settings): Theme {
  return {
    background: s.brand.background,
    foreground: s.brand.foreground,
    accent: s.brand.accent,
    muted: s.brand.muted,
    author: s.profile.name,
    site: siteDomain(s.blog.siteUrl),
  };
}

async function loadPost(postId: number): Promise<PostRow> {
  const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new Error(`post ${postId} not found`);
  return post;
}

function shortError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return redact(msg).slice(0, 300);
}

// ---------------------------------------------------------------------------
// Backgrounds
// ---------------------------------------------------------------------------

type BgOutcome = "new" | "previous" | "fallback";
type Orientation = "wide" | "tall";
const BG_KIND: Record<Orientation, "background_wide" | "background_tall"> = { wide: "background_wide", tall: "background_tall" };

async function makeBackground(prompt: string, o: Orientation): Promise<{ data: Buffer; mime: string; provider: string } | { error: string }> {
  try {
    const size = BACKGROUND_SIZES[BG_KIND[o]];
    const out = await generateImage({ prompt, width: size.width, height: size.height });
    const mime = imageMime(out.data);
    if (!mime) return { error: `image provider returned an unsupported format (${out.mime})` };
    return { data: out.data, mime, provider: `${out.provider}:${out.model}` };
  } catch (err) {
    return { error: shortError(err) };
  }
}

/**
 * Ask the image provider for new wide and tall backgrounds and store them as the selected ones.
 * Older wide backgrounds stay as unselected options (newest 3); older tall ones are removed.
 * When a background cannot be made, whatever was selected before stays selected.
 */
async function refreshBackgrounds(post: PostRow, s: Settings, opts: { prompt?: string; style?: string }) {
  const errors: string[] = [];
  const recent = await recentArt(post.id);
  // The owner's own style for this one wins; else the house style when they chose it; else a different look each time.
  const ownStyle = opts.style?.trim();
  const direction = ownStyle || s.brand.imageVariety === "house" ? null : pickDirection(recent.directions);
  const directionId = ownStyle ? CUSTOM_DIRECTION : direction ? direction.id : HOUSE_DIRECTION;
  const style = ownStyle || direction?.style || s.brand.imageStyle;
  const layout: CardLayout = direction?.layout ?? "classic";
  const concept = await imageConcept({ title: post.title, angle: post.angle, bodyMd: post.bodyMd, tags: post.tags, seed: post.seed }, opts.prompt, {
    direction: direction ? { name: direction.name, style: direction.style } : { name: "house style", style },
    recent: recent.concepts,
  });
  if (concept.error) errors.push(`image prompt: ${shortError(concept.error)}`);
  const never = neverList(s.brand.imageNever);
  const prompts: Record<Orientation, string> = {
    wide: composeImagePrompt(concept.concept, style, never, "wide", { direction: directionId, layout }),
    tall: composeImagePrompt(concept.concept, style, never, "tall", { direction: directionId, layout }),
  };

  // Both sizes are asked for at the same time.
  const [wide, tall] = await Promise.all([makeBackground(prompts.wide, "wide"), makeBackground(prompts.tall, "tall")]);
  const results = { wide, tall };

  const db = getDb();
  const outcome: Record<Orientation, BgOutcome> = { wide: "fallback", tall: "fallback" };
  let provider: string | null = null;
  for (const o of ["wide", "tall"] as const) {
    const kind = BG_KIND[o];
    const r = results[o];
    const existing = await db.select().from(schema.assets).where(and(eq(schema.assets.postId, post.id), eq(schema.assets.kind, kind)));
    if ("error" in r) {
      errors.push(`${kind}: ${r.error}`);
      outcome[o] = existing.some((e) => e.selected) ? "previous" : "fallback";
      continue;
    }
    provider = r.provider;
    const size = BACKGROUND_SIZES[kind];
    const { rel, sha } = await storeFile(post.id, kind, 0, r.data, r.mime);
    const dims = pngDims(r.data) ?? size;
    const [row] = await db
      .insert(schema.assets)
      .values({ postId: post.id, kind, position: 0, path: rel, mime: r.mime, width: dims.width, height: dims.height, sha256: sha, prompt: prompts[o], provider: r.provider, selected: true })
      .returning();
    const older = existing.filter((e) => e.id !== row!.id);
    if (o === "wide") {
      const sorted = [...older].sort((a, b) => b.id - a.id);
      const keep = sorted.slice(0, KEEP_OLD_BACKGROUNDS);
      const drop = sorted.slice(KEEP_OLD_BACKGROUNDS);
      if (keep.length) await db.update(schema.assets).set({ selected: false }).where(inArray(schema.assets.id, keep.map((k) => k.id)));
      await deleteAssets(drop);
    } else {
      await deleteAssets(older);
    }
    outcome[o] = "new";
  }
  return { outcome, errors, provider, conceptSource: concept.source };
}

/**
 * Looks and concepts of the newest art, newest first: the post's own art first (a remake should look different
 * from what the owner just saw), then other posts'. Read from the stored prompts.
 */
async function recentArt(postId: number): Promise<{ directions: string[]; concepts: string[] }> {
  const rows = await getDb()
    .select({ postId: schema.assets.postId, prompt: schema.assets.prompt })
    .from(schema.assets)
    .where(eq(schema.assets.kind, "background_wide"))
    .orderBy(desc(schema.assets.id))
    .limit(12);
  const ordered = [...rows.filter((r) => r.postId === postId), ...rows.filter((r) => r.postId !== postId)];
  const directions: string[] = [];
  const concepts: string[] = [];
  for (const r of ordered) {
    const d = directionFromPrompt(r.prompt);
    if (d && directionById(d) && !directions.includes(d)) directions.push(d);
    const c = conceptFromPrompt(r.prompt);
    if (c && !concepts.includes(c)) concepts.push(c);
  }
  return { directions, concepts: concepts.slice(0, 6) };
}

function pngDims(buf: Buffer): { width: number; height: number } | null {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  return null;
}

type SelectedBg = { data: Buffer; id: number; prompt: string | null };

async function selectedBackground(postId: number, kind: "background_wide" | "background_tall"): Promise<SelectedBg | undefined> {
  const rows = await getDb()
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.postId, postId), eq(schema.assets.kind, kind), eq(schema.assets.selected, true)));
  const row = rows.sort((a, b) => b.id - a.id)[0];
  if (!row) return undefined;
  try {
    return { data: await readFile(mediaPath(row.path)), id: row.id, prompt: row.prompt };
  } catch (err) {
    logger.warn({ err, postId, kind }, "selected background file missing");
    return undefined;
  }
}

/** Card layout for a picked background: its art direction's, else a steady pick from its id. Plain design: classic. */
function layoutOf(bg: SelectedBg | undefined): CardLayout {
  return bg ? layoutFor(directionFromPrompt(bg.prompt), bg.id) : "classic";
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const TEMPLATE_ASSET_KINDS: TemplateKind[] = ["banner", "og", "linkedin", "x", "portrait", "carousel"];

/**
 * Render every templated size from the currently selected backgrounds and replace the post's
 * previous template assets. Call after the owner picks another background in the web view.
 */
export async function renderPostTemplates(postId: number): Promise<{ rendered: number }> {
  return withImageWork(postId, () => renderTemplatesNow(postId));
}

async function renderTemplatesNow(postId: number): Promise<{ rendered: number }> {
  const post = await loadPost(postId);
  const s = await getSettings();
  const theme: Theme = { ...themeFrom(s), icon: await siteIcon(s.blog.siteUrl) };
  const wide = await selectedBackground(postId, "background_wide");
  const tall = await selectedBackground(postId, "background_tall");
  const wideSel = wide ?? tall;
  const tallSel = tall ?? wide;
  const bgWide = wideSel?.data;
  const bgTall = tallSel?.data;
  const layoutWide = layoutOf(wideSel);
  const layoutTall = layoutOf(tallSel);
  const kicker = kickerFromTags(post.tags);
  const title = post.title || post.seed || "Untitled";

  const [ig] = await getDb()
    .select()
    .from(schema.variants)
    .where(and(eq(schema.variants.postId, postId), eq(schema.variants.platform, "instagram")));

  const outputs: { kind: TemplateKind; position: number; png: Buffer; width: number; height: number }[] = [];
  for (const kind of ["banner", "og", "linkedin", "x"] as const) {
    outputs.push({ kind, position: 0, ...(await renderTemplate(kind, { title, kicker, background: bgWide, theme, layout: layoutWide })) });
  }
  outputs.push({ kind: "portrait", position: 0, ...(await renderTemplate("portrait", { title, kicker, background: bgTall, theme, layout: layoutTall })) });
  const slides = carouselSlides(title, ig?.extras?.carousel, post.bodyMd);
  for (const [i, slide] of slides.entries()) {
    const r = await renderTemplate("carousel", {
      title,
      kicker,
      background: bgTall,
      theme,
      layout: layoutTall,
      slide: { heading: slide.heading, body: slide.body, index: i + 1, total: slides.length, role: slide.role },
    });
    outputs.push({ kind: "carousel", position: i + 1, ...r });
  }

  const db = getDb();
  const old = await db.select().from(schema.assets).where(and(eq(schema.assets.postId, postId), inArray(schema.assets.kind, TEMPLATE_ASSET_KINDS)));
  for (const o of outputs) {
    // Instagram's Graph API takes JPEG only, so the formats it (and Threads) uses are stored as JPEG.
    const asJpeg = o.kind === "portrait" || o.kind === "carousel";
    const data = asJpeg ? pngToJpeg(o.png) : o.png;
    const mime = asJpeg ? "image/jpeg" : "image/png";
    const { rel, sha } = await storeFile(postId, o.kind, o.position, data, mime);
    await db
      .insert(schema.assets)
      .values({ postId, kind: o.kind, position: o.position, path: rel, mime, width: o.width, height: o.height, sha256: sha, prompt: null, provider: "template", selected: true });
  }
  await deleteAssets(old);
  return { rendered: outputs.length };
}

/**
 * Make one stored background the selected one for its post (the web image picker), unselect the
 * others of the same kind and re-render every template from it. Returns the post id.
 */
export async function selectBackground(assetId: number): Promise<number> {
  const db = getDb();
  const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId));
  if (!asset) throw new Error(`asset ${assetId} not found`);
  if (asset.kind !== "background_wide" && asset.kind !== "background_tall") throw new Error(`asset ${assetId} is not a background`);
  await db.update(schema.assets).set({ selected: false }).where(and(eq(schema.assets.postId, asset.postId), eq(schema.assets.kind, asset.kind)));
  await db.update(schema.assets).set({ selected: true }).where(eq(schema.assets.id, assetId));
  await renderPostTemplates(asset.postId);
  await recordEvent({ type: "images.background_selected", entity: "post", entityId: asset.postId, data: { assetId, kind: asset.kind } });
  return asset.postId;
}

// ---------------------------------------------------------------------------
// Pipeline entry points
// ---------------------------------------------------------------------------

type BackgroundsResult = Awaited<ReturnType<typeof refreshBackgrounds>>;

/** New wide and tall background art for a post. Never throws because of the image provider or storage. */
export async function makePostBackgrounds(postId: number, opts: { prompt?: string; style?: string } = {}): Promise<BackgroundsResult> {
  return withImageWork(postId, () => makeBackgroundsNow(postId, opts));
}

async function makeBackgroundsNow(postId: number, opts: { prompt?: string; style?: string }): Promise<BackgroundsResult> {
  const post = await loadPost(postId);
  const s = await getSettings();
  let bg: BackgroundsResult;
  try {
    bg = await refreshBackgrounds(post, s, opts);
  } catch (err) {
    // Storage or database trouble while saving backgrounds: still render with what exists.
    logger.error({ err, postId }, "background step failed");
    bg = { outcome: { wide: "fallback", tall: "fallback" }, errors: [`backgrounds: ${shortError(err)}`], provider: null, conceptSource: "fallback" };
  }
  if (bg.errors.length) logger.warn({ postId, errors: bg.errors }, "image generation had problems; using fallback where needed");
  return bg;
}

/** Whether the post has any background art made by an image model (selected or not). */
export async function hasArt(postId: number): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: schema.assets.id })
    .from(schema.assets)
    .where(and(eq(schema.assets.postId, postId), inArray(schema.assets.kind, ["background_wide", "background_tall"])))
    .limit(1);
  return Boolean(row);
}

/** No new art: keep whatever background is selected (or the plain design). Costs nothing. */
export async function keepBackgrounds(postId: number): Promise<BackgroundsResult> {
  const db = getDb();
  const outcome: Record<Orientation, BgOutcome> = { wide: "fallback", tall: "fallback" };
  for (const o of ["wide", "tall"] as const) {
    const rows = await db.select({ selected: schema.assets.selected }).from(schema.assets).where(and(eq(schema.assets.postId, postId), eq(schema.assets.kind, BG_KIND[o])));
    if (rows.some((r) => r.selected)) outcome[o] = "previous";
  }
  return { outcome, errors: [], provider: null, conceptSource: "fallback" };
}

/**
 * Art made as the owner approves a post that has none yet: backgrounds, then every card size, in one piece of image
 * work. Doesn't queue a review card (the owner is approving) or void anything (approvePost hashes what this leaves).
 * Never throws because of the image provider: on failure the cards keep the plain design.
 */
export async function makeArtForApproval(postId: number): Promise<BackgroundsResult> {
  return withImageWork(postId, async () => {
    const bg = await makePostBackgrounds(postId);
    const { rendered } = await renderPostTemplates(postId);
    await recordEvent({
      type: "images.generated",
      entity: "post",
      entityId: postId,
      level: bg.errors.length ? "warn" : "info",
      data: { backgrounds: bg.outcome, provider: bg.provider, prompt: bg.conceptSource, templates: rendered, errors: bg.errors, on: "approve" },
    });
    return bg;
  });
}

/** Render every templated size from the selected art, record the event and queue review.send. */
export async function finishPostImages(
  postId: number,
  bg: BackgroundsResult,
  mode: "generate" | "regenerate",
  opts: { prompt?: string; style?: string } = {},
): Promise<{ rendered: number }> {
  const { rendered } = await renderPostTemplates(postId);

  await recordEvent({
    type: mode === "generate" ? "images.generated" : "images.regenerated",
    entity: "post",
    entityId: postId,
    level: bg.errors.length ? "warn" : "info",
    data: {
      backgrounds: bg.outcome,
      provider: bg.provider,
      prompt: bg.conceptSource,
      promptOverride: Boolean(opts.prompt),
      styleOverride: Boolean(opts.style),
      templates: rendered,
      errors: bg.errors,
    },
  });
  // New images change what every platform sends: an approval of the old ones is void now, not at publish time.
  await voidChangedApprovals(postId, { cause: `images ${mode === "generate" ? "made" : "remade"}`, label: "new images" });
  await enqueue(JOBS.reviewSend, { postId });
  return { rendered };
}

async function runImages(postId: number, mode: "generate" | "regenerate", opts: { prompt?: string; style?: string } = {}): Promise<BackgroundsResult> {
  // One piece of image work from the first background to the last card, so no approval slips in between.
  return withImageWork(postId, async () => {
    const bg = await makePostBackgrounds(postId, opts);
    await finishPostImages(postId, bg, mode, opts);
    return bg;
  });
}

/** Background art plus every templated size. Never throws because of the image provider. Enqueues review.send. */
export async function generatePostImages(postId: number): Promise<void> {
  await runImages(postId, "generate");
}

/** New backgrounds with the owner's prompt or style override, re-rendered templates, then review.send. */
export async function regenerateImages(postId: number, opts: { prompt?: string; style?: string } = {}): Promise<{ made: number; errors: string[] }> {
  const bg = await runImages(postId, "regenerate", opts);
  const made = Object.values(bg.outcome).filter((o) => o === "new").length;
  return { made, errors: bg.errors };
}

/**
 * One PNG that tiles the main formats (banner, portrait, LinkedIn, X and the first carousel
 * slides), for the Telegram review card. Null when the post has no rendered images yet.
 */
/** Re-encode a PNG as a high quality JPEG (pure JS, no native dependency). */
export function pngToJpeg(png: Buffer, quality = 92): Buffer {
  const img = PNG.sync.read(png);
  return Buffer.from(jpeg.encode({ data: img.data, width: img.width, height: img.height }, quality).data);
}

export async function contactSheet(postId: number): Promise<Buffer | null> {
  const rows = await getDb()
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.postId, postId), eq(schema.assets.selected, true), inArray(schema.assets.kind, TEMPLATE_ASSET_KINDS)));
  if (rows.length === 0) return null;
  const pick = (kind: AssetKind, position = 0) => rows.filter((r) => r.kind === kind && r.position === position).sort((a, b) => b.id - a.id)[0];
  const load = async (row: AssetRow | undefined, label: string): Promise<SheetItem | null> => {
    if (!row) return null;
    try {
      return { png: await readFile(mediaPath(row.path)), width: row.width, height: row.height, label: `${label} ${row.width}x${row.height}` };
    } catch {
      return null;
    }
  };
  const top = [await load(pick("banner"), "banner"), await load(pick("portrait"), "portrait")];
  const bottom = [await load(pick("linkedin"), "linkedin"), await load(pick("x"), "x"), await load(pick("carousel", 1), "carousel 1"), await load(pick("carousel", 2), "carousel 2")];
  const clean = (r: (SheetItem | null)[]) => r.filter((x): x is SheetItem => x !== null);
  const sheetRows = [clean(top), clean(bottom)].filter((r) => r.length > 0);
  if (sheetRows.length === 0) return null;
  const s = await getSettings();
  return composeSheet(sheetRows, themeFrom(s)).png;
}

export { TEMPLATE_ASSET_KINDS };
