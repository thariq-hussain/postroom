import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { Resvg } from "@resvg/resvg-js";
import { loadConfig } from "../config.js";
import { logger } from "../lib/logger.js";

/**
 * The icon of the owner's own site (blog.siteUrl, e.g. example.com), drawn in the corner of every card instead of initials.
 * Fetched from the site's <link rel="icon"> tags, made a PNG, and kept on disk for a day so a render never waits on
 * the network more than once. When the site can't be reached the last copy is used; with none, no mark is drawn.
 */
export type SiteIcon = {
  /** data: URI of a square-ish PNG. */
  src: string;
  /** The icon is mostly a dark shape on a clear background: draw it on a light tile so it shows on dark art. */
  needsTile: boolean;
};

const FRESH_MS = 24 * 60 * 60_000;
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const memo = new Map<string, { at: number; icon: SiteIcon | null }>();

type Candidate = { url: string; rank: number };

/** Icon links in a page, best first: apple-touch-icon, then bigger PNG icons, SVG, then the rest. Pure. */
export function iconCandidates(html: string, base: string): string[] {
  const out: Candidate[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = /\brel\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    if (!/\bicon\b|apple-touch-icon/.test(rel) || /mask-icon/.test(rel)) continue;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? /\bhref\s*=\s*([^\s>]+)/i.exec(tag)?.[1];
    if (!href) continue;
    let url: string;
    try {
      url = new URL(href, base).toString();
    } catch {
      continue;
    }
    const sizes = /\bsizes\s*=\s*["']?(\d+)x\d+/i.exec(tag)?.[1];
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    const isSvg = type.includes("svg") || /\.svg(\?|$)/i.test(url);
    const isIco = type.includes("x-icon") || type.includes("vnd.microsoft.icon") || /\.ico(\?|$)/i.test(url);
    let rank = 0;
    if (rel.includes("apple-touch-icon")) rank = 1000;
    else if (isSvg) rank = 900;
    else if (!isIco) rank = 100 + Math.min(Number(sizes ?? 32), 512);
    else rank = 10;
    out.push({ url, rank });
  }
  for (const [p, rank] of [
    ["/apple-touch-icon.png", 5],
    ["/favicon.svg", 4],
    ["/favicon.png", 3],
    ["/favicon.ico", 1],
  ] as const) {
    out.push({ url: new URL(p, base).toString(), rank });
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.rank - a.rank)
    .map((c) => c.url)
    .filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
}

/** A PNG from icon bytes (PNG as is, SVG drawn at 256px, ICO with a PNG inside). Null for anything else. Pure. */
export function iconToPng(data: Buffer): Buffer | null {
  if (data.length >= 8 && data.readUInt32BE(0) === 0x89504e47) return data;
  const head = data.subarray(0, 512).toString("utf8").trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
    try {
      return new Resvg(data.toString("utf8"), { fitTo: { mode: "width", value: 256 } }).render().asPng();
    } catch {
      return null;
    }
  }
  // ICO: pick the biggest entry stored as PNG.
  if (data.length >= 6 && data.readUInt16LE(0) === 0 && data.readUInt16LE(2) === 1) {
    const n = data.readUInt16LE(4);
    let best: Buffer | null = null;
    let bestSize = 0;
    for (let i = 0; i < n && 6 + i * 16 + 16 <= data.length; i++) {
      const e = 6 + i * 16;
      const w = data[e] || 256;
      const size = data.readUInt32LE(e + 8);
      const off = data.readUInt32LE(e + 12);
      if (off + size > data.length || size < 8) continue;
      const img = data.subarray(off, off + size);
      if (img.readUInt32BE(0) === 0x89504e47 && w > bestSize) {
        best = Buffer.from(img);
        bestSize = w;
      }
    }
    return best;
  }
  return null;
}

/** Whether a PNG icon is a dark shape on a mostly clear background (it would vanish on dark art). Pure. */
export function iconNeedsTile(png: Buffer): boolean {
  try {
    const img = PNG.sync.read(png);
    let clear = 0;
    let opaque = 0;
    let lum = 0;
    const px = img.width * img.height;
    for (let i = 0; i < img.data.length; i += 4) {
      const a = img.data[i + 3]! / 255;
      if (a < 0.1) {
        clear++;
        continue;
      }
      opaque++;
      lum += (0.2126 * img.data[i]! + 0.7152 * img.data[i + 1]! + 0.0722 * img.data[i + 2]!) / 255;
    }
    if (!opaque) return false;
    return clear / px > 0.2 && lum / opaque < 0.45;
  } catch {
    return false;
  }
}

async function get(url: string): Promise<{ data: Buffer; type: string } | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow", headers: { "User-Agent": "Postroom/1.0" } });
  if (!res.ok) return null;
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) return null;
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_BYTES) return null;
  return { data, type: res.headers.get("content-type") ?? "" };
}

async function fetchIconPng(siteUrl: string): Promise<Buffer | null> {
  const page = await get(siteUrl).catch(() => null);
  const html = page && page.type.includes("html") ? page.data.toString("utf8") : "";
  for (const url of iconCandidates(html, siteUrl).slice(0, 8)) {
    const got = await get(url).catch(() => null);
    const png = got ? iconToPng(got.data) : null;
    if (png) return png;
  }
  return null;
}

function cachePath(siteUrl: string): string {
  const host = (() => {
    try {
      return new URL(siteUrl).hostname.replace(/[^a-z0-9.-]/gi, "_");
    } catch {
      return "site";
    }
  })();
  return path.resolve(loadConfig().MEDIA_DIR, "brand", `icon-${host}.png`);
}

function toIcon(png: Buffer): SiteIcon {
  return { src: `data:image/png;base64,${png.toString("base64")}`, needsTile: iconNeedsTile(png) };
}

/** After a failed fetch, try again this soon rather than a day later. */
const RETRY_MS = 15 * 60_000;
let fetcher: (siteUrl: string) => Promise<Buffer | null> = fetchIconPng;

/** The owner's site icon for the cards, or null when there is none. Never throws. */
export async function siteIcon(siteUrl: string, now = Date.now()): Promise<SiteIcon | null> {
  if (!siteUrl) return null;
  // Tests never reach the network unless they set a fetcher.
  if (process.env.VITEST && fetcher === fetchIconPng) return null;
  const hit = memo.get(siteUrl);
  if (hit && now - hit.at < FRESH_MS) return hit.icon;
  const file = cachePath(siteUrl);
  let cached: Buffer | null = null;
  try {
    const st = await stat(file);
    cached = await readFile(file);
    if (now - st.mtimeMs < FRESH_MS) {
      const icon = toIcon(cached);
      memo.set(siteUrl, { at: now, icon });
      return icon;
    }
  } catch {
    // no copy yet
  }
  let icon: SiteIcon | null = cached ? toIcon(cached) : null;
  let fresh = false;
  try {
    const png = await fetcher(siteUrl);
    if (png) {
      icon = toIcon(png);
      fresh = true;
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, png);
    }
  } catch (err) {
    logger.warn({ err, siteUrl }, "could not fetch the site icon; using the last copy if any");
  }
  memo.set(siteUrl, { at: fresh ? now : now - FRESH_MS + RETRY_MS, icon });
  return icon;
}

export function setSiteIconFetcherForTests(fn: ((siteUrl: string) => Promise<Buffer | null>) | null): void {
  fetcher = fn ?? fetchIconPng;
  memo.clear();
}
