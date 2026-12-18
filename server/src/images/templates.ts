import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import type { ReactNode } from "react";
import type { AssetKind } from "../db/schema.js";
import { getSettings } from "../lib/settings.js";
import { MONO, SANS, fontFile, measureText, sanitizeForFont, satoriFonts, type FontKey } from "./fonts.js";
import type { CardLayout } from "./directions.js";
import type { SiteIcon } from "./site-icon.js";
import { CLOSING_LINE, TEMPLATE_SIZES, fitText, isTemplateKind, siteDomain, type FitResult, type TemplateKind } from "./layout.js";

/** Colors and names drawn on every template. Missing fields are read from settings. */
export type Theme = {
  background: string;
  foreground: string;
  accent: string;
  muted: string;
  author: string;
  /** Site domain shown in the author line, e.g. "example.com". */
  site: string;
  /** The owner's site icon, drawn in the corner. None: no mark. */
  icon?: SiteIcon | null;
};

export type SlideInput = {
  heading: string;
  body: string;
  /** 1-based position in the deck. */
  index: number;
  total: number;
  /** cover: title slide, point: one key point, closing: "Full article: link in bio". Default point. */
  role?: "cover" | "point" | "closing";
};

export type TemplateInput = {
  title: string;
  kicker?: string;
  background?: Buffer;
  slide?: SlideInput;
  theme?: Partial<Theme>;
  /** How the headline sits on the art. Default classic. */
  layout?: CardLayout;
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

type El = { type: string; props: Record<string, unknown> };
type Style = Record<string, string | number>;

function div(style: Style, children?: El | string | (El | string | null | undefined | false)[] | null): El {
  const kids = Array.isArray(children) ? children.filter((c): c is El | string => Boolean(c)) : children;
  return { type: "div", props: { style: { display: "flex", ...style }, children: kids ?? undefined } };
}

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = Number.parseInt(h.slice(0, 6), 16);
  if (!/^[0-9a-f]{6}/i.test(h) || Number.isNaN(n)) return [14, 15, 18];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function imageMime(buf: Buffer): "image/png" | "image/jpeg" | null {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  return null;
}

function dataUri(buf: Buffer): string | null {
  const mime = imageMime(buf);
  return mime ? `data:${mime};base64,${buf.toString("base64")}` : null;
}

let fontsCached: ReturnType<typeof satoriFonts> | undefined;

async function rasterize(el: El, width: number, height: number): Promise<Buffer> {
  fontsCached ??= satoriFonts();
  const svg = await satori(el as unknown as ReactNode, { width, height, fonts: fontsCached });
  return svgToPng(svg);
}

export function svgToPng(svg: string, fontFiles: string[] = []): Buffer {
  return new Resvg(svg, { fitTo: { mode: "original" }, font: { loadSystemFonts: false, fontFiles }, shapeRendering: 2, textRendering: 1 })
    .render()
    .asPng();
}

function fit(text: string, font: FontKey, o: { maxWidth: number; maxLines: number; maxSize: number; minSize: number; lineHeight: number; maxHeight?: number; tracking?: number }): FitResult {
  const tracking = o.tracking ?? 0;
  return fitText(text, { ...o, step: 2, measure: (t, size) => measureText(t, font, size, tracking) });
}

function lines(fr: FitResult, style: Style): El {
  return div(
    { flexDirection: "column", ...style },
    fr.lines.map((l) => div({ whiteSpace: "nowrap", height: Math.round(fr.fontSize * Number(style.lineHeight ?? 1.1)) }, l)),
  );
}

// ---------------------------------------------------------------------------
// Backgrounds drawn by code
// ---------------------------------------------------------------------------

/** Clean typographic background: solid brand color, faint grid, soft accent glow. */
export function fallbackBackgroundSvg(width: number, height: number, theme: Pick<Theme, "background" | "foreground" | "accent" | "muted">): string {
  const cell = Math.round(Math.min(width, height) / 13.5);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <pattern id="grid" width="${cell}" height="${cell}" patternUnits="userSpaceOnUse">
      <path d="M ${cell} 0 L 0 0 0 ${cell}" fill="none" stroke="${theme.foreground}" stroke-opacity="0.07" stroke-width="1.5"/>
    </pattern>
    <linearGradient id="fade" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="1"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0.15"/>
    </linearGradient>
    <mask id="m"><rect width="${width}" height="${height}" fill="url(#fade)"/></mask>
    <radialGradient id="glow" cx="0.85" cy="0.1" r="0.7">
      <stop offset="0" stop-color="${theme.accent}" stop-opacity="0.22"/>
      <stop offset="1" stop-color="${theme.accent}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="0.05" cy="1.05" r="0.6">
      <stop offset="0" stop-color="${theme.muted}" stop-opacity="0.14"/>
      <stop offset="1" stop-color="${theme.muted}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="${theme.background}"/>
  <rect width="${width}" height="${height}" fill="url(#grid)" mask="url(#m)"/>
  <rect width="${width}" height="${height}" fill="url(#glow)"/>
  <rect width="${width}" height="${height}" fill="url(#glow2)"/>
</svg>`;
}

const fallbackCache = new Map<string, Buffer>();

export function fallbackBackground(width: number, height: number, theme: Pick<Theme, "background" | "foreground" | "accent" | "muted">): Buffer {
  const key = `${width}x${height}:${theme.background}:${theme.foreground}:${theme.accent}:${theme.muted}`;
  let png = fallbackCache.get(key);
  if (!png) {
    png = svgToPng(fallbackBackgroundSvg(width, height, theme));
    fallbackCache.set(key, png);
  }
  return png;
}

/**
 * Abstract gradient art, used for the design samples in docs/samples (stands in for a model
 * image so the layout can be reviewed without an image provider).
 */
export function sampleArtSvg(width: number, height: number, theme: Pick<Theme, "background" | "accent">): string {
  const s = Math.min(width, height);
  const cx = width * 0.68;
  const cy = height * 0.4;
  const rings = [0.18, 0.27, 0.36, 0.45, 0.54]
    .map((r, i) => `<circle cx="${cx}" cy="${cy}" r="${s * r}" fill="none" stroke="${theme.accent}" stroke-opacity="${0.28 - i * 0.045}" stroke-width="${2 + i * 0.4}"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${s * 0.08}"/></filter>
    <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#15302C"/>
      <stop offset="0.55" stop-color="${theme.background}"/>
      <stop offset="1" stop-color="#0A0B0E"/>
    </linearGradient>
    <linearGradient id="beam" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${theme.accent}" stop-opacity="0"/>
      <stop offset="0.5" stop-color="${theme.accent}" stop-opacity="0.35"/>
      <stop offset="1" stop-color="${theme.accent}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#sky)"/>
  <g filter="url(#blur)">
    <circle cx="${cx}" cy="${cy}" r="${s * 0.22}" fill="${theme.accent}" fill-opacity="0.55"/>
    <circle cx="${width * 0.9}" cy="${height * 0.12}" r="${s * 0.2}" fill="#2F7DD1" fill-opacity="0.35"/>
    <circle cx="${width * 0.15}" cy="${height * 0.95}" r="${s * 0.3}" fill="#3B2F7A" fill-opacity="0.45"/>
  </g>
  ${rings}
  <rect x="${-width * 0.2}" y="${cy - s * 0.006}" width="${width * 1.4}" height="${s * 0.012}" fill="url(#beam)" transform="rotate(-18 ${cx} ${cy})"/>
  <circle cx="${cx}" cy="${cy}" r="${s * 0.075}" fill="${theme.accent}" fill-opacity="0.9"/>
  <circle cx="${cx}" cy="${cy}" r="${s * 0.04}" fill="#E9FFF6"/>
</svg>`;
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

const THEME_KEYS: (keyof Theme)[] = ["background", "foreground", "accent", "muted", "author", "site"];

export async function resolveTheme(partial?: Partial<Theme>): Promise<Theme> {
  if (partial && THEME_KEYS.every((k) => typeof partial[k] === "string" && partial[k])) return partial as Theme;
  const s = await getSettings();
  return {
    icon: partial?.icon ?? null,
    background: s.brand.background,
    foreground: s.brand.foreground,
    accent: s.brand.accent,
    muted: s.brand.muted,
    author: s.profile.name,
    site: siteDomain(s.blog.siteUrl),
    ...Object.fromEntries(Object.entries(partial ?? {}).filter(([, v]) => typeof v === "string" && v)),
  };
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

function backgroundLayer(src: string, width: number, height: number): El {
  return { type: "img", props: { src, width, height, style: { position: "absolute", left: 0, top: 0, width, height, objectFit: "cover" } } };
}

function overlay(style: Style, width: number, height: number): El {
  return div({ position: "absolute", left: 0, top: 0, width, height, ...style });
}

function kickerEl(kicker: string | undefined, u: number, t: Theme): El | null {
  if (!kicker) return null;
  return div({ alignItems: "center" }, [
    div({ width: Math.round(32 * u), height: Math.max(2, Math.round(4 * u)), backgroundColor: t.accent, marginRight: Math.round(16 * u), borderRadius: 2 }),
    div({ fontFamily: MONO, fontWeight: 500, fontSize: Math.round(21 * u), letterSpacing: "0.14em", color: t.accent, whiteSpace: "nowrap" }, kicker),
  ]);
}

/** The owner's site icon in the corner, or nothing when there is none. */
function siteMark(u: number, t: Theme): El {
  const icon = t.icon;
  if (!icon) return div({});
  const size = Math.round(52 * u);
  if (icon.needsTile) {
    const inner = Math.round(36 * u);
    return div(
      { width: size, height: size, borderRadius: Math.round(14 * u), backgroundColor: rgba(t.foreground, 0.94), alignItems: "center", justifyContent: "center" },
      [{ type: "img", props: { src: icon.src, width: inner, height: inner, style: { width: inner, height: inner, objectFit: "contain" } } }],
    );
  }
  return { type: "img", props: { src: icon.src, width: size, height: size, style: { width: size, height: size, borderRadius: Math.round(12 * u), objectFit: "contain" } } };
}

function authorLine(u: number, t: Theme, right?: El | null): El {
  return div({ alignItems: "center", justifyContent: "space-between", width: "100%" }, [
    div({ alignItems: "center" }, [
      div({ width: Math.round(10 * u), height: Math.round(10 * u), borderRadius: 999, backgroundColor: t.accent, marginRight: Math.round(14 * u) }),
      div({ fontFamily: SANS, fontWeight: 600, fontSize: Math.round(24 * u), color: t.foreground, whiteSpace: "nowrap" }, t.author),
      div({ fontFamily: SANS, fontWeight: 400, fontSize: Math.round(24 * u), color: rgba(t.muted, 0.9), margin: `0 ${Math.round(14 * u)}px` }, "/"),
      div({ fontFamily: MONO, fontWeight: 400, fontSize: Math.round(21 * u), color: rgba(t.foreground, 0.72), whiteSpace: "nowrap" }, t.site),
    ]),
    right ?? null,
  ]);
}

function counter(index: number, total: number, u: number, t: Theme): El {
  const pad = (n: number) => String(n).padStart(2, "0");
  return div({ fontFamily: MONO, fontWeight: 500, fontSize: Math.round(22 * u), letterSpacing: "0.08em", color: rgba(t.foreground, 0.7), whiteSpace: "nowrap" }, `${pad(index)} / ${pad(total)}`);
}

function progressDots(index: number, total: number, u: number, t: Theme): El {
  const dots: El[] = [];
  for (let i = 1; i <= total; i++) {
    const on = i === index;
    dots.push(
      div({
        width: Math.round((on ? 28 : 9) * u),
        height: Math.round(9 * u),
        borderRadius: 999,
        backgroundColor: on ? t.accent : rgba(t.foreground, 0.25),
        marginLeft: i === 1 ? 0 : Math.round(8 * u),
      }),
    );
  }
  return div({ alignItems: "center" }, dots);
}

function clean(text: string, font: FontKey = "bold"): string {
  return sanitizeForFont(text, font);
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

/** Where the headline goes and how big it may be, for one card size and layout. */
type TextBox = { maxWidth: number; maxLines: number; maxSize: number; minSize: number; maxHeight: number };

function textBox(kind: TemplateKind, layout: CardLayout): TextBox {
  const { width: W, height: H } = TEMPLATE_SIZES[kind];
  const portrait = H > W;
  const u = portrait ? W / 1080 : W / 1200;
  const pad = Math.round((portrait ? 84 : 68) * u);
  const topBar = Math.round(52 * u);
  const footer = Math.round(34 * u);
  const gaps = Math.round((portrait ? 56 : 40) * u) + Math.round((portrait ? 44 : 30) * u);
  if (layout === "panel") {
    if (portrait) {
      const textH = H - Math.round(H * PANEL_ART_TALL);
      return { maxWidth: W - 2 * pad, maxLines: 4, maxSize: Math.round(80 * u), minSize: Math.round(44 * u), maxHeight: textH - 2 * pad - footer - gaps };
    }
    const textW = Math.round(W * PANEL_TEXT_WIDE);
    return { maxWidth: textW - 2 * pad, maxLines: 5, maxSize: Math.round(64 * u), minSize: Math.round(34 * u), maxHeight: H - 2 * pad - topBar - footer - gaps };
  }
  if (layout === "float") {
    const cp = Math.round(40 * u);
    const cardW = portrait ? W - 2 * pad : Math.round(W * 0.6);
    const kick = Math.round(48 * u);
    return {
      maxWidth: cardW - 2 * cp,
      maxLines: portrait ? 5 : 4,
      maxSize: Math.round((portrait ? 74 : 58) * u),
      minSize: Math.round((portrait ? 42 : 32) * u),
      maxHeight: Math.round(H * (portrait ? 0.5 : 0.58)) - 2 * cp - kick - footer - gaps,
    };
  }
  return {
    maxWidth: portrait ? W - 2 * pad : Math.min(W - 2 * pad, Math.round(W * 0.8)),
    maxLines: portrait ? 6 : 4,
    maxSize: Math.round((portrait ? 96 : 74) * u),
    minSize: Math.round((portrait ? 50 : 38) * u),
    maxHeight: H - 2 * pad - topBar - footer - gaps - (portrait ? Math.round(160 * u) : 0),
  };
}

/** Share of a tall card the art takes in the panel layout, and of a wide card the text panel takes. */
const PANEL_ART_TALL = 0.5;
const PANEL_TEXT_WIDE = 0.54;

/** Measured layout numbers for a landscape or portrait card. Exported so tests can check the fit. */
export function titleFitFor(kind: TemplateKind, title: string, layout: CardLayout = "classic"): FitResult {
  const b = textBox(kind, layout);
  return fit(clean(title), "bold", { ...b, lineHeight: 1.08, tracking: -0.02 });
}

function titleBlock(fr: FitResult, t: Theme): El {
  return lines(fr, { fontFamily: SANS, fontWeight: 700, fontSize: fr.fontSize, lineHeight: 1.08, letterSpacing: "-0.02em", color: t.foreground });
}

function cardLayout(kind: TemplateKind, input: TemplateInput, t: Theme, bg: string, opts: { cover?: SlideInput } = {}): El {
  if (input.layout === "panel") return panelLayout(kind, input, t, bg, opts);
  if (input.layout === "float") return floatLayout(kind, input, t, bg, opts);
  return classicLayout(kind, input, t, bg, opts);
}

/** Top-right corner: the slide counter on a carousel cover, else the owner's site icon. */
function cornerEl(u: number, t: Theme, cover?: SlideInput): El {
  return cover ? counter(cover.index, cover.total, u, t) : siteMark(u, t);
}

function swipeEl(u: number, t: Theme, cover?: SlideInput): El | null {
  return cover ? div({ alignItems: "center", fontFamily: MONO, fontWeight: 500, fontSize: Math.round(22 * u), color: t.accent, letterSpacing: "0.08em" }, "SWIPE →") : null;
}

/** Art in its own block (right half, or the top on tall cards); headline on a solid panel beside it. */
function panelLayout(kind: TemplateKind, input: TemplateInput, t: Theme, bg: string, opts: { cover?: SlideInput }): El {
  const { width: W, height: H } = TEMPLATE_SIZES[kind];
  const portrait = H > W;
  const u = portrait ? W / 1080 : W / 1200;
  const pad = Math.round((portrait ? 84 : 68) * u);
  const fr = titleFitFor(kind, input.title, "panel");
  const kicker = input.kicker ? clean(input.kicker, "monoMedium") : undefined;
  const rule = div({ width: Math.round(72 * u), height: Math.max(3, Math.round(5 * u)), backgroundColor: t.accent, borderRadius: 3, marginTop: Math.round((portrait ? 32 : 26) * u), marginBottom: Math.round((portrait ? 30 : 24) * u) });
  if (portrait) {
    const artH = Math.round(H * PANEL_ART_TALL);
    const img = { type: "img", props: { src: bg, width: W, height: artH, style: { position: "absolute", left: 0, top: 0, width: W, height: artH, objectFit: "cover" } } };
    return div({ width: W, height: H, position: "relative", backgroundColor: t.background, fontFamily: SANS }, [
      img,
      overlay({ backgroundImage: `linear-gradient(180deg, ${rgba(t.background, 0.55)} 0%, ${rgba(t.background, 0)} 30%)`, height: artH }, W, artH),
      div({ position: "absolute", left: 0, top: artH - Math.max(3, Math.round(6 * u)), width: W, height: Math.max(3, Math.round(6 * u)), backgroundColor: t.accent }),
      div({ position: "absolute", left: pad, top: pad, width: W - 2 * pad, height: Math.round(52 * u), alignItems: "center", justifyContent: "space-between" }, [
        kickerEl(kicker, u, t) ?? div({}),
        cornerEl(u, t, opts.cover),
      ]),
      div({ position: "absolute", left: pad, top: artH + pad, width: W - 2 * pad, height: H - artH - 2 * pad, flexDirection: "column", justifyContent: "space-between" }, [
        div({ flexDirection: "column", width: "100%" }, [titleBlock(fr, t), rule]),
        authorLine(u, t, swipeEl(u, t, opts.cover)),
      ]),
    ]);
  }
  const textW = Math.round(W * PANEL_TEXT_WIDE);
  const artW = W - textW;
  const img = { type: "img", props: { src: bg, width: artW, height: H, style: { position: "absolute", left: textW, top: 0, width: artW, height: H, objectFit: "cover", objectPosition: "right center" } } };
  return div({ width: W, height: H, position: "relative", backgroundColor: t.background, fontFamily: SANS }, [
    img,
    div({ position: "absolute", left: textW, top: 0, width: Math.max(3, Math.round(6 * u)), height: H, backgroundColor: t.accent }),
    div({ position: "absolute", left: W - pad - Math.round(52 * u), top: pad, width: Math.round(52 * u), height: Math.round(52 * u) }, [cornerEl(u, t, opts.cover)]),
    div({ position: "absolute", left: pad, top: pad, width: textW - 2 * pad, height: H - 2 * pad, flexDirection: "column", justifyContent: "space-between" }, [
      div({ alignItems: "center", height: Math.round(52 * u) }, [kickerEl(kicker, u, t) ?? div({})]),
      div({ flexDirection: "column", width: "100%" }, [titleBlock(fr, t), rule, authorLine(u * 0.9, t, swipeEl(u * 0.9, t, opts.cover))]),
    ]),
  ]);
}

/** Art full bleed and barely tinted; headline in a rounded card near the bottom. */
function floatLayout(kind: TemplateKind, input: TemplateInput, t: Theme, bg: string, opts: { cover?: SlideInput }): El {
  const { width: W, height: H } = TEMPLATE_SIZES[kind];
  const portrait = H > W;
  const u = portrait ? W / 1080 : W / 1200;
  const pad = Math.round((portrait ? 84 : 68) * u);
  const cp = Math.round(40 * u);
  const cardW = portrait ? W - 2 * pad : Math.round(W * 0.6);
  const fr = titleFitFor(kind, input.title, "float");
  const kicker = input.kicker ? clean(input.kicker, "monoMedium") : undefined;
  return div({ width: W, height: H, position: "relative", backgroundColor: t.background, fontFamily: SANS }, [
    backgroundLayer(bg, W, H),
    overlay({ backgroundImage: `linear-gradient(180deg, ${rgba(t.background, 0.35)} 0%, ${rgba(t.background, 0)} 18%, ${rgba(t.background, 0)} 60%, ${rgba(t.background, 0.45)} 100%)` }, W, H),
    div({ position: "absolute", left: W - pad - Math.round(52 * u), top: pad, width: Math.round(52 * u), height: Math.round(52 * u) }, [cornerEl(u, t, opts.cover)]),
    div(
      {
        position: "absolute",
        left: pad,
        bottom: pad,
        // Satori sizes boxes without their padding and border, so take those off the card's outer width.
        width: cardW - 2 * cp - 2 * Math.max(1, Math.round(1.5 * u)),
        flexDirection: "column",
        padding: cp,
        borderRadius: Math.round(28 * u),
        backgroundColor: rgba(t.background, 0.88),
        border: `${Math.max(1, Math.round(1.5 * u))}px solid ${rgba(t.foreground, 0.12)}`,
      },
      [
        kicker ? div({ marginBottom: Math.round(22 * u) }, [kickerEl(kicker, u * 0.9, t)!]) : null,
        titleBlock(fr, t),
        div({ width: Math.round(56 * u), height: Math.max(3, Math.round(4 * u)), backgroundColor: t.accent, borderRadius: 3, marginTop: Math.round(24 * u), marginBottom: Math.round(20 * u) }),
        authorLine(u * 0.86, t, swipeEl(u * 0.86, t, opts.cover)),
      ],
    ),
  ]);
}

function classicLayout(kind: TemplateKind, input: TemplateInput, t: Theme, bg: string, opts: { cover?: SlideInput } = {}): El {
  const { width: W, height: H } = TEMPLATE_SIZES[kind];
  const portrait = H > W;
  const u = portrait ? W / 1080 : W / 1200;
  const pad = Math.round((portrait ? 84 : 68) * u);
  const fr = titleFitFor(kind, input.title);
  const kicker = input.kicker ? clean(input.kicker, "monoMedium") : undefined;
  const right = swipeEl(u, t, opts.cover);
  return div({ width: W, height: H, position: "relative", backgroundColor: t.background, fontFamily: SANS }, [
    backgroundLayer(bg, W, H),
    // Even tint, then a strong fade where the text sits so it always reads.
    overlay({ backgroundColor: rgba(t.background, 0.18) }, W, H),
    portrait
      ? overlay({ backgroundImage: `linear-gradient(180deg, ${rgba(t.background, 0.55)} 0%, ${rgba(t.background, 0)} 22%, ${rgba(t.background, 0.1)} 38%, ${rgba(t.background, 0.82)} 62%, ${rgba(t.background, 0.97)} 100%)` }, W, H)
      : overlay({ backgroundImage: `linear-gradient(90deg, ${rgba(t.background, 0.9)} 0%, ${rgba(t.background, 0.62)} 45%, ${rgba(t.background, 0.05)} 85%)` }, W, H),
    portrait ? null : overlay({ backgroundImage: `linear-gradient(180deg, ${rgba(t.background, 0.35)} 0%, ${rgba(t.background, 0)} 30%, ${rgba(t.background, 0.3)} 55%, ${rgba(t.background, 0.92)} 100%)` }, W, H),
    div({ position: "absolute", left: pad, top: pad, width: W - 2 * pad, height: H - 2 * pad, flexDirection: "column", justifyContent: "space-between" }, [
      div({ alignItems: "center", justifyContent: "space-between", width: "100%", height: Math.round(52 * u) }, [
        kickerEl(kicker, u, t) ?? div({}),
        cornerEl(u, t, opts.cover),
      ]),
      div({ flexDirection: "column", width: "100%" }, [
        titleBlock(fr, t),
        div({ width: Math.round(72 * u), height: Math.max(3, Math.round(5 * u)), backgroundColor: t.accent, borderRadius: 3, marginTop: Math.round((portrait ? 36 : 26) * u), marginBottom: Math.round((portrait ? 34 : 24) * u) }),
        authorLine(u, t, right),
      ]),
    ]),
  ]);
}

/** Heading and body sizes for a point slide. Exported for tests. */
export function slideFit(heading: string, body: string): { heading: FitResult; body: FitResult } {
  const { width: W, height: H } = TEMPLATE_SIZES.carousel;
  const pad = 88;
  const inner = W - 2 * pad;
  const h = fit(clean(heading), "bold", { maxWidth: inner, maxLines: 4, maxSize: 74, minSize: 44, lineHeight: 1.1, tracking: -0.02 });
  // top bar 52, number 120, gaps, rule, footer 40
  const used = 52 + 70 + 118 + 40 + h.height + 48 + 6 + 48 + 40;
  const b = fit(clean(body, "regular"), "regular", { maxWidth: inner, maxLines: 11, maxSize: 42, minSize: 28, lineHeight: 1.42, maxHeight: H - 2 * pad - used });
  return { heading: h, body: b };
}

function pointSlide(input: TemplateInput, slide: SlideInput, t: Theme, bg: string): El {
  const { width: W, height: H } = TEMPLATE_SIZES.carousel;
  const pad = 88;
  const u = 1;
  const { heading, body } = slideFit(slide.heading, slide.body);
  const num = String(Math.max(1, slide.index - 1)).padStart(2, "0");
  const kicker = input.kicker ? clean(input.kicker, "monoMedium") : undefined;
  return div({ width: W, height: H, position: "relative", backgroundColor: t.background }, [
    backgroundLayer(bg, W, H),
    div({ position: "absolute", left: pad, top: pad, width: W - 2 * pad, height: H - 2 * pad, flexDirection: "column", justifyContent: "space-between" }, [
      div({ alignItems: "center", justifyContent: "space-between", width: "100%", height: 52 }, [kickerEl(kicker, u, t) ?? div({}), counter(slide.index, slide.total, u, t)]),
      div({ flexDirection: "column", width: "100%", flexGrow: 1, marginTop: 70 }, [
        div({ fontFamily: MONO, fontWeight: 500, fontSize: 104, lineHeight: 1, color: t.accent, height: 118, letterSpacing: "-0.02em" }, num),
        div({ height: 40 }),
        lines(heading, { fontFamily: SANS, fontWeight: 700, fontSize: heading.fontSize, lineHeight: 1.1, letterSpacing: "-0.02em", color: t.foreground }),
        div({ width: 72, height: 6, backgroundColor: t.accent, borderRadius: 3, marginTop: 48, marginBottom: 48 }),
        lines(body, { fontFamily: SANS, fontWeight: 400, fontSize: body.fontSize, lineHeight: 1.42, color: rgba(t.foreground, 0.86) }),
      ]),
      authorLine(u * 0.92, t, progressDots(slide.index, slide.total, u, t)),
    ]),
  ]);
}

export function closingFit(title: string): { heading: FitResult; title: FitResult } {
  const inner = 1080 - 2 * 88;
  return {
    heading: fit(CLOSING_LINE, "bold", { maxWidth: inner, maxLines: 3, maxSize: 96, minSize: 56, lineHeight: 1.06, tracking: -0.02 }),
    title: fit(clean(title, "regular"), "regular", { maxWidth: inner, maxLines: 4, maxSize: 38, minSize: 28, lineHeight: 1.35 }),
  };
}

function closingSlide(input: TemplateInput, slide: SlideInput, t: Theme, bg: string): El {
  const { width: W, height: H } = TEMPLATE_SIZES.carousel;
  const pad = 88;
  const f = closingFit(slide.body || input.title);
  const kicker = input.kicker ? clean(input.kicker, "monoMedium") : undefined;
  return div({ width: W, height: H, position: "relative", backgroundColor: t.background }, [
    backgroundLayer(bg, W, H),
    overlay({ backgroundColor: rgba(t.background, 0.55) }, W, H),
    overlay({ backgroundImage: `linear-gradient(180deg, ${rgba(t.background, 0.4)} 0%, ${rgba(t.background, 0.75)} 50%, ${rgba(t.background, 0.97)} 100%)` }, W, H),
    div({ position: "absolute", left: pad, top: pad, width: W - 2 * pad, height: H - 2 * pad, flexDirection: "column", justifyContent: "space-between" }, [
      div({ alignItems: "center", justifyContent: "space-between", width: "100%", height: 52 }, [kickerEl(kicker, 1, t) ?? div({}), counter(slide.index, slide.total, 1, t)]),
      div({ flexDirection: "column", width: "100%" }, [
        div({ fontFamily: MONO, fontWeight: 500, fontSize: 24, letterSpacing: "0.14em", color: t.accent, marginBottom: 28 }, "READ MORE"),
        lines(f.heading, { fontFamily: SANS, fontWeight: 700, fontSize: f.heading.fontSize, lineHeight: 1.06, letterSpacing: "-0.02em", color: t.foreground }),
        div({ width: 72, height: 6, backgroundColor: t.accent, borderRadius: 3, marginTop: 40, marginBottom: 36 }),
        lines(f.title, { fontFamily: SANS, fontWeight: 400, fontSize: f.title.fontSize, lineHeight: 1.35, color: rgba(t.foreground, 0.8) }),
        div({ height: 64 }),
        authorLine(1, t, progressDots(slide.index, slide.total, 1, t)),
      ]),
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Render one templated image. `background` is the model image (PNG or JPEG); without it, or for
 * carousel point slides, a clean typographic background is drawn instead.
 */
export async function renderTemplate(kind: AssetKind, input: TemplateInput): Promise<{ png: Buffer; width: number; height: number }> {
  if (!isTemplateKind(kind)) throw new Error(`no template for asset kind ${kind}`);
  const t = await resolveTheme(input.theme);
  const { width, height } = TEMPLATE_SIZES[kind];
  const fallback = () => `data:image/png;base64,${fallbackBackground(width, height, t).toString("base64")}`;
  const art = input.background ? dataUri(input.background) : null;

  let el: El;
  if (kind === "carousel") {
    const slide: SlideInput = input.slide ?? { heading: input.title, body: "", index: 1, total: 1, role: "cover" };
    const role = slide.role ?? (input.slide ? "point" : "cover");
    if (role === "cover") el = cardLayout("carousel", { ...input, title: slide.heading || input.title }, t, art ?? fallback(), { cover: slide });
    else if (role === "closing") el = closingSlide(input, slide, t, art ?? fallback());
    else el = pointSlide(input, slide, t, fallback());
  } else {
    el = cardLayout(kind, input, t, art ?? fallback());
  }
  const png = await rasterize(el, width, height);
  return { png, width, height };
}

// ---------------------------------------------------------------------------
// Contact sheet
// ---------------------------------------------------------------------------

export type SheetItem = { png: Buffer; width: number; height: number; label: string };

/**
 * Tile images into one PNG: justified rows (each row scaled to the same width), small labels
 * under each tile. Rows are given by the caller.
 */
export function composeSheet(rows: SheetItem[][], theme: Pick<Theme, "background" | "foreground" | "muted">, sheetWidth = 1800): { png: Buffer; width: number; height: number } {
  const pad = 32;
  const gap = 20;
  const labelH = 34;
  const inner = sheetWidth - 2 * pad;
  let y = pad;
  const parts: string[] = [];
  for (const row of rows.filter((r) => r.length > 0)) {
    const aspectSum = row.reduce((a, it) => a + it.width / it.height, 0);
    const h = Math.round((inner - gap * (row.length - 1)) / aspectSum);
    let x = pad;
    for (const it of row) {
      const w = Math.round((it.width / it.height) * h);
      parts.push(`<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="data:${it.png[0] === 0xff ? "image/jpeg" : "image/png"};base64,${it.png.toString("base64")}"/>`);
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${theme.foreground}" stroke-opacity="0.12"/>`);
      parts.push(`<text x="${x}" y="${y + h + 24}" font-family="JetBrains Mono" font-size="17" fill="${theme.muted}">${escapeXml(it.label)}</text>`);
      x += w + gap;
    }
    y += h + labelH + gap;
  }
  const height = y - gap + pad - 8;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetWidth}" height="${height}" viewBox="0 0 ${sheetWidth} ${height}"><rect width="${sheetWidth}" height="${height}" fill="${theme.background}"/>${parts.join("")}</svg>`;
  return { png: svgToPng(svg, [fontFile("mono")]), width: sheetWidth, height };
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}
