// Draws the Postroom app icons (PNG) from one SVG mark, with resvg from the server package.
// Run from the repo root: node scripts/make-icons.mjs   (outputs to web/public/icons, which are committed)
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "server/package.json"));
const { Resvg } = require("@resvg/resvg-js");
const out = path.join(root, "web/public/icons");
mkdirSync(out, { recursive: true });

const COBALT = "#2340FF";
const PAPER = "#F2F1EC";
const HI = "#E4FF3B";
const INK = "#0D0D12";

// The mark on a 512 grid: a heavy condensed P (paper on the cobalt press field) with a highlighter stroke.
// Kept inside the central 80% so it survives any launcher mask.
const P = "M150 112 H292 C356 112 396 152 396 210 C396 268 356 308 292 308 H226 V400 H150 Z M226 176 V244 H284 C306 244 318 230 318 210 C318 190 306 176 284 176 Z";
const BAR = "M252 352 L402 336 L410 392 L260 408 Z";
const mark = (fg, hi) => `<path d="${BAR}" fill="${hi}"/><path d="${P}" fill="${fg}" fill-rule="evenodd"/>`;

/** Scale the 512 artwork about its centre (maskable icons need a smaller mark). */
const scaled = (s, inner) => `<g transform="translate(${256 - 256 * s} ${256 - 256 * s}) scale(${s})">${inner}</g>`;

const svgs = {
  // purpose "any": rounded field, as most launchers and the install dialog show it.
  any: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="116" fill="${COBALT}"/>${mark(PAPER, HI)}</svg>`,
  // purpose "maskable": full bleed, mark inside the 40% radius safe circle.
  maskable: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${COBALT}"/>${scaled(0.78, mark(PAPER, HI))}</svg>`,
  // purpose "monochrome": Android themed icons use only the alpha channel.
  monochrome: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${scaled(0.78, mark("#FFFFFF", "#FFFFFF"))}</svg>`,
  // Status bar badge for notifications: white on transparent, a little heavier.
  badge: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${scaled(1.08, mark("#FFFFFF", "#FFFFFF"))}</svg>`,
  // iOS ignores transparency and rounds by itself.
  apple: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${COBALT}"/>${scaled(0.86, mark(PAPER, HI))}</svg>`,
};

// Shortcut glyphs: ink field, paper glyph, highlighter accent.
const glyph = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="48" fill="${INK}"/>${inner}</svg>`;
const shortcuts = {
  today: glyph(`<circle cx="48" cy="48" r="15" fill="${HI}"/><g stroke="${PAPER}" stroke-width="6" stroke-linecap="round"><path d="M48 16v8M48 72v8M16 48h8M72 48h8M25 25l6 6M65 65l6 6M25 71l6-6M65 31l6-6"/></g>`),
  queue: glyph(`<g fill="${PAPER}"><rect x="24" y="28" width="48" height="8" rx="4"/><rect x="24" y="44" width="36" height="8" rx="4"/><rect x="24" y="60" width="28" height="8" rx="4"/></g><circle cx="68" cy="64" r="8" fill="${HI}"/>`),
  review: glyph(`<path d="M26 50l14 14 30-32" fill="none" stroke="${HI}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`),
};

function png(svg, size) {
  return new Resvg(svg, { fitTo: { mode: "width", value: size }, background: "rgba(0,0,0,0)" }).render().asPng();
}

const files = [
  ["icon-192.png", svgs.any, 192],
  ["icon-512.png", svgs.any, 512],
  ["maskable-192.png", svgs.maskable, 192],
  ["maskable-512.png", svgs.maskable, 512],
  ["monochrome-512.png", svgs.monochrome, 512],
  ["badge-96.png", svgs.badge, 96],
  ["apple-touch-icon.png", svgs.apple, 180],
  ["shortcut-today.png", shortcuts.today, 96],
  ["shortcut-queue.png", shortcuts.queue, 96],
  ["shortcut-review.png", shortcuts.review, 96],
];
for (const [name, svg, size] of files) writeFileSync(path.join(out, name), png(svg, size));
// The favicon stays an SVG.
writeFileSync(path.join(root, "web/public/favicon.svg"), svgs.any.replace('viewBox="0 0 512 512"', 'viewBox="0 0 512 512" width="32" height="32"') + "\n");
writeFileSync(path.join(out, "mark.svg"), svgs.any + "\n");
console.log(`wrote ${files.length} icons to ${path.relative(root, out)}`);
