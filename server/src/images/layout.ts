import type { AssetKind, VariantExtras } from "../db/schema.js";

/** Output sizes for every templated format. */
export const TEMPLATE_SIZES = {
  banner: { width: 1920, height: 1080 },
  og: { width: 1200, height: 630 },
  linkedin: { width: 1200, height: 627 },
  x: { width: 1600, height: 900 },
  portrait: { width: 1080, height: 1350 },
  carousel: { width: 1080, height: 1350 },
} as const;

export type TemplateKind = keyof typeof TEMPLATE_SIZES;
export const TEMPLATE_KINDS = Object.keys(TEMPLATE_SIZES) as TemplateKind[];
export const LANDSCAPE_KINDS: TemplateKind[] = ["banner", "og", "linkedin", "x"];

export function isTemplateKind(kind: AssetKind | string): kind is TemplateKind {
  return Object.prototype.hasOwnProperty.call(TEMPLATE_SIZES, kind);
}

/** Size asked from the image model for each background. */
export const BACKGROUND_SIZES = {
  background_wide: { width: 1920, height: 1080 },
  background_tall: { width: 1080, height: 1350 },
} as const;

// ---------------------------------------------------------------------------
// Text fitting: balanced wrapping plus auto-shrink so a title never overflows.
// Pure: the caller passes a measure function (real font metrics in production).
// ---------------------------------------------------------------------------

export type Measure = (text: string, size: number) => number;

export type FitOptions = {
  maxWidth: number;
  maxLines: number;
  maxSize: number;
  minSize: number;
  /** Line height as a multiple of font size. */
  lineHeight: number;
  /** Optional height limit for the whole block. */
  maxHeight?: number;
  /** Size decrement per try. */
  step?: number;
  measure: Measure;
};

export type FitResult = { fontSize: number; lines: string[]; truncated: boolean; height: number; widest: number };

/** Safety margin: kerning and rounding in the renderer may differ slightly from our metrics. */
const SAFETY = 1.03;

function words(text: string): string[] {
  return text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
}

/** Greedy wrap at a given width. Words wider than the width get a line of their own. */
export function wrapGreedy(ws: string[], width: number, size: number, measure: Measure): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of ws) {
    const next = cur ? `${cur} ${w}` : w;
    if (!cur || measure(next, size) * SAFETY <= width) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Wrap into exactly the number of lines greedy wrapping needs at maxWidth, but at the narrowest
 * width that still gives that count, so lines come out about equal (balanced, no orphan word).
 */
export function wrapBalanced(ws: string[], maxWidth: number, size: number, measure: Measure): string[] {
  const greedy = wrapGreedy(ws, maxWidth, size, measure);
  if (greedy.length <= 1) return greedy;
  const target = greedy.length;
  let lo = Math.max(...ws.map((w) => measure(w, size) * SAFETY));
  let hi = maxWidth;
  for (let i = 0; i < 24 && hi - lo > 0.5; i++) {
    const mid = (lo + hi) / 2;
    if (wrapGreedy(ws, mid, size, measure).length <= target) hi = mid;
    else lo = mid;
  }
  return wrapGreedy(ws, hi, size, measure);
}

/** Break one word that is too wide for the box into pieces (very long URLs, compound words). */
function breakLongWords(ws: string[], width: number, size: number, measure: Measure): string[] {
  const out: string[] = [];
  for (const w of ws) {
    if (measure(w, size) * SAFETY <= width) {
      out.push(w);
      continue;
    }
    let piece = "";
    for (const ch of w) {
      if (piece && measure(piece + ch + "-", size) * SAFETY > width) {
        out.push(piece + "-");
        piece = ch;
      } else piece += ch;
    }
    if (piece) out.push(piece);
  }
  return out;
}

function ellipsize(line: string, width: number, size: number, measure: Measure): string {
  let ws = words(line);
  while (ws.length > 1 && measure(`${ws.join(" ")}…`, size) * SAFETY > width) ws = ws.slice(0, -1);
  let s = ws.join(" ").replace(/[\s,.;:!?-]+$/, "");
  while (s.length > 1 && measure(`${s}…`, size) * SAFETY > width) s = s.slice(0, -1);
  return `${s}…`;
}

function result(lines: string[], size: number, o: FitOptions, truncated: boolean): FitResult {
  return {
    fontSize: size,
    lines,
    truncated,
    height: lines.length * size * o.lineHeight,
    widest: Math.max(0, ...lines.map((l) => o.measure(l, size))),
  };
}

/** Largest size (maxSize down to minSize) at which the text fits; truncates with an ellipsis as a last resort. */
export function fitText(text: string, o: FitOptions): FitResult {
  const ws = words(text);
  if (ws.length === 0) return result([], o.maxSize, o, false);
  const step = o.step ?? 2;
  const fits = (n: number, size: number) => n <= o.maxLines && (o.maxHeight === undefined || n * size * o.lineHeight <= o.maxHeight);
  for (let size = o.maxSize; size >= o.minSize; size -= step) {
    if (ws.some((w) => o.measure(w, size) * SAFETY > o.maxWidth)) continue;
    const lines = wrapBalanced(ws, o.maxWidth, size, o.measure);
    if (fits(lines.length, size)) return result(lines, size, o, false);
  }
  // Last resort at the minimum size: break long words, then cut to the lines that fit.
  const size = o.minSize;
  const pieces = breakLongWords(ws, o.maxWidth, size, o.measure);
  const lines = wrapGreedy(pieces, o.maxWidth, size, o.measure);
  let allowed = o.maxLines;
  if (o.maxHeight !== undefined) allowed = Math.min(allowed, Math.max(1, Math.floor(o.maxHeight / (size * o.lineHeight))));
  if (lines.length <= allowed) return result(lines, size, o, false);
  const kept = lines.slice(0, allowed);
  kept[kept.length - 1] = ellipsize(`${kept[kept.length - 1]} ${lines[allowed]}`, o.maxWidth, size, o.measure);
  return result(kept, size, o, true);
}

// ---------------------------------------------------------------------------
// Content helpers
// ---------------------------------------------------------------------------

/** "ai-agents" -> "AI AGENTS". */
export function kickerFromTags(tags: string[] | undefined): string | undefined {
  const t = tags?.find((x) => x && x.trim());
  if (!t) return undefined;
  return t.replace(/^#/, "").replace(/[-_]+/g, " ").trim().toUpperCase().slice(0, 40);
}

/** "https://www.example.com/" -> "example.com" */
export function siteDomain(siteUrl: string): string {
  try {
    return new URL(siteUrl).hostname.replace(/^www\./, "");
  } catch {
    return siteUrl.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  }
}

/** Strip frontmatter and markdown syntax; return the first paragraphs as plain text. */
export function leadParagraphs(bodyMd: string, maxChars = 900): string {
  const noFront = bodyMd.replace(/^---\n[\s\S]*?\n---\n?/, "");
  const paras = noFront
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith("#") && !p.startsWith("```") && !p.startsWith("!["))
    .map((p) =>
      p
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[*_`>#]/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
  let out = "";
  for (const p of paras) {
    if (out.length + p.length > maxChars) {
      if (!out) out = p.slice(0, maxChars);
      break;
    }
    out += (out ? "\n\n" : "") + p;
  }
  return out;
}

export type CarouselSlide =
  | { role: "cover"; heading: string; body: string }
  | { role: "point"; heading: string; body: string }
  | { role: "closing"; heading: string; body: string };

export const CLOSING_LINE = "Full article: link in bio";
const MAX_POINTS = 8;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Point slides from the h2 sections of an article, used when the writer gave no carousel. */
function pointsFromArticle(bodyMd: string): { heading: string; body: string }[] {
  const noFront = bodyMd.replace(/^---\n[\s\S]*?\n---\n?/, "");
  const out: { heading: string; body: string }[] = [];
  const re = /^##\s+(.+)$/gm;
  const heads = [...noFront.matchAll(re)];
  heads.forEach((m, i) => {
    const start = (m.index ?? 0) + m[0].length;
    const end = heads[i + 1]?.index ?? noFront.length;
    const body = leadParagraphs(noFront.slice(start, end), 260).split("\n\n")[0] ?? "";
    out.push({ heading: m[1]!.replace(/[*_`]/g, "").trim(), body });
  });
  return out.slice(0, 5);
}

/**
 * Slides for the Instagram carousel: a cover with the title, one slide per point and a closing
 * slide. If the writer already put a title slide first or a "link in bio" slide last, those are
 * folded into ours instead of being repeated.
 */
export function carouselSlides(title: string, carousel: VariantExtras["carousel"], bodyMd = ""): CarouselSlide[] {
  let points = (carousel ?? []).filter((c) => c && (c.heading?.trim() || c.body?.trim())).map((c) => ({ heading: (c.heading ?? "").trim(), body: (c.body ?? "").trim() }));
  if (points.length === 0) points = pointsFromArticle(bodyMd);
  let cover = { heading: title, body: "" };
  const first = points[0];
  if (first && (norm(first.heading) === norm(title) || /^(title|cover)$/i.test(first.heading))) {
    cover = { heading: title, body: first.body };
    points = points.slice(1);
  }
  const last = points[points.length - 1];
  if (last && /link in bio|full article/i.test(`${last.heading} ${last.body}`)) points = points.slice(0, -1);
  points = points.slice(0, MAX_POINTS);
  return [
    { role: "cover", heading: cover.heading, body: cover.body },
    ...points.map((p) => ({ role: "point" as const, heading: p.heading, body: p.body })),
    { role: "closing", heading: CLOSING_LINE, body: title },
  ];
}
