import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Fonts for the image templates. Inter (OFL 1.1) and JetBrains Mono (OFL 1.1) live in
 * server/assets/fonts with their license files. Satori needs TTF/OTF/WOFF, so we ship TTF.
 */

export type FontKey = "regular" | "semibold" | "bold" | "mono" | "monoMedium";

const FILES: Record<FontKey, { file: string; family: string; weight: 400 | 500 | 600 | 700 }> = {
  regular: { file: "Inter-Regular.ttf", family: "Inter", weight: 400 },
  semibold: { file: "Inter-SemiBold.ttf", family: "Inter", weight: 600 },
  bold: { file: "Inter-Bold.ttf", family: "Inter", weight: 700 },
  mono: { file: "JetBrainsMono-Regular.ttf", family: "JetBrains Mono", weight: 400 },
  monoMedium: { file: "JetBrainsMono-Medium.ttf", family: "JetBrains Mono", weight: 500 },
};

export const SANS = "Inter";
export const MONO = "JetBrains Mono";

/** src/images -> ../../assets/fonts ; dist/images -> ../../assets/fonts */
export function fontsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../assets/fonts");
}

export function fontFile(key: FontKey): string {
  return path.join(fontsDir(), FILES[key].file);
}

const dataCache = new Map<FontKey, Buffer>();

export function fontData(key: FontKey): Buffer {
  let buf = dataCache.get(key);
  if (!buf) {
    buf = readFileSync(fontFile(key));
    dataCache.set(key, buf);
  }
  return buf;
}

/** Font list in the shape satori wants. */
export function satoriFonts(): { name: string; data: Buffer; weight: 400 | 500 | 600 | 700; style: "normal" }[] {
  return (Object.keys(FILES) as FontKey[]).map((k) => ({ name: FILES[k].family, data: fontData(k), weight: FILES[k].weight, style: "normal" as const }));
}

// ---------------------------------------------------------------------------
// Minimal TrueType metrics reader (cmap + hmtx) so layout can measure text with
// the same advance widths satori uses, without another dependency.
// ---------------------------------------------------------------------------

export type FontMetrics = {
  unitsPerEm: number;
  /** Glyph id for a code point (0 means missing). */
  glyph(cp: number): number;
  /** Advance width in font units for a code point. */
  advance(cp: number): number;
};

export function parseFontMetrics(buf: Buffer): FontMetrics {
  const numTables = buf.readUInt16BE(4);
  const tables: Record<string, number> = {};
  for (let i = 0; i < numTables; i++) {
    const o = 12 + 16 * i;
    tables[buf.toString("latin1", o, o + 4)] = buf.readUInt32BE(o + 8);
  }
  const head = tables["head"];
  const hhea = tables["hhea"];
  const hmtx = tables["hmtx"];
  const cmap = tables["cmap"];
  if (head === undefined || hhea === undefined || hmtx === undefined || cmap === undefined) {
    throw new Error("font is missing required tables");
  }
  const unitsPerEm = buf.readUInt16BE(head + 18);
  const numHMetrics = buf.readUInt16BE(hhea + 34);

  // Pick the best cmap subtable: (3,10) format 12, then (3,1)/(0,x) format 4.
  const nSub = buf.readUInt16BE(cmap + 2);
  let fmt12: number | undefined;
  let fmt4: number | undefined;
  for (let i = 0; i < nSub; i++) {
    const r = cmap + 4 + 8 * i;
    const platform = buf.readUInt16BE(r);
    const encoding = buf.readUInt16BE(r + 2);
    const sub = cmap + buf.readUInt32BE(r + 4);
    const format = buf.readUInt16BE(sub);
    if (format === 12 && (platform === 3 || platform === 0) && fmt12 === undefined) fmt12 = sub;
    if (format === 4 && ((platform === 3 && encoding === 1) || platform === 0) && fmt4 === undefined) fmt4 = sub;
  }

  const glyphCache = new Map<number, number>();
  const lookup = (cp: number): number => {
    if (fmt12 !== undefined) {
      const nGroups = buf.readUInt32BE(fmt12 + 12);
      let lo = 0;
      let hi = nGroups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const g = fmt12 + 16 + 12 * mid;
        const start = buf.readUInt32BE(g);
        const end = buf.readUInt32BE(g + 4);
        if (cp < start) hi = mid - 1;
        else if (cp > end) lo = mid + 1;
        else return buf.readUInt32BE(g + 8) + (cp - start);
      }
      return 0;
    }
    if (fmt4 !== undefined && cp <= 0xffff) {
      const segX2 = buf.readUInt16BE(fmt4 + 6);
      const ends = fmt4 + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const ranges = deltas + segX2;
      for (let i = 0; i < segX2; i += 2) {
        const end = buf.readUInt16BE(ends + i);
        if (cp > end) continue;
        const start = buf.readUInt16BE(starts + i);
        if (cp < start) return 0;
        const delta = buf.readUInt16BE(deltas + i);
        const ro = buf.readUInt16BE(ranges + i);
        if (ro === 0) return (cp + delta) & 0xffff;
        const g = buf.readUInt16BE(ranges + i + ro + 2 * (cp - start));
        return g === 0 ? 0 : (g + delta) & 0xffff;
      }
    }
    return 0;
  };

  const glyph = (cp: number): number => {
    let g = glyphCache.get(cp);
    if (g === undefined) {
      g = lookup(cp);
      glyphCache.set(cp, g);
    }
    return g;
  };

  const advance = (cp: number): number => {
    const g = glyph(cp);
    const idx = Math.min(g, numHMetrics - 1);
    return buf.readUInt16BE(hmtx + 4 * idx);
  };

  return { unitsPerEm, glyph, advance };
}

const metricsCache = new Map<FontKey, FontMetrics>();

export function fontMetrics(key: FontKey): FontMetrics {
  let m = metricsCache.get(key);
  if (!m) {
    m = parseFontMetrics(fontData(key));
    metricsCache.set(key, m);
  }
  return m;
}

/** Width in px of a single line of text. letterSpacing is in em. */
export function measureText(text: string, key: FontKey, size: number, letterSpacingEm = 0): number {
  const m = fontMetrics(key);
  let units = 0;
  let count = 0;
  for (const ch of text) {
    units += m.advance(ch.codePointAt(0)!);
    count++;
  }
  return (units / m.unitsPerEm) * size + letterSpacingEm * size * count;
}

/**
 * Drop characters the font cannot draw (emoji and rare symbols), so no empty boxes
 * appear on an image. Whitespace is normalised.
 */
export function sanitizeForFont(text: string, key: FontKey = "bold"): string {
  const m = fontMetrics(key);
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (/\s/.test(ch)) out += " ";
    else if (m.glyph(cp) !== 0) out += ch;
  }
  return out.replace(/\s+/g, " ").trim();
}
