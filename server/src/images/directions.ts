import { randomInt } from "node:crypto";

/**
 * How the text sits on the art.
 * classic: art full bleed, headline over a dark fade (subject on the right or top).
 * panel: art in its own block (right half, or top on tall formats), headline on a solid panel beside it.
 * float: art full bleed and barely tinted, headline in a rounded card near the bottom.
 */
export type CardLayout = "classic" | "panel" | "float";
export const CARD_LAYOUTS: CardLayout[] = ["classic", "panel", "float"];

export type ArtDirection = { id: string; name: string; style: string; layout: CardLayout };

/**
 * Looks the background art rotates through, so posts don't all come out as the same glowing abstract shape.
 * Each one names a medium and a light, and the layout that suits it.
 */
export const ART_DIRECTIONS: ArtDirection[] = [
  { id: "clay-3d", name: "soft 3D render", layout: "float", style: "Soft 3D render of matte clay-like objects on a simple set, gentle studio light, soft shadows, muted warm neutrals with one mint green object" },
  { id: "macro-photo", name: "macro photograph", layout: "classic", style: "Macro photograph of real physical materials and objects, shallow depth of field, cinematic side light, rich texture, dark surroundings" },
  { id: "paper-collage", name: "cut-paper collage", layout: "panel", style: "Layered cut-paper collage with torn edges and visible paper fibres, flat even light, muted earthy palette with one mint green piece" },
  { id: "isometric", name: "isometric diorama", layout: "panel", style: "Clean isometric miniature diorama on a floating slab, tiny precise details, soft ambient occlusion, calm desaturated colors" },
  { id: "risograph", name: "risograph print", layout: "float", style: "Two-color risograph print, grainy halftone texture, bold flat shapes, slight misregistration, deep teal and warm orange" },
  { id: "night-photo", name: "long-exposure night photograph", layout: "classic", style: "Long-exposure night photograph, light trails and reflections, deep blue shadows with mint and amber highlights" },
  { id: "architecture", name: "architectural photograph", layout: "panel", style: "Minimal architectural photograph, concrete, glass and steel, strong geometric shadows, overcast soft light, quiet and spacious" },
  { id: "ink-wash", name: "ink and watercolor", layout: "panel", style: "Loose ink and watercolor wash illustration on textured off-white paper, expressive brush marks, generous empty space" },
  { id: "matte-painting", name: "surreal matte painting", layout: "classic", style: "Surreal wide landscape as a painterly matte painting, calm dusk light, atmospheric haze, one impossible object in a real place" },
  { id: "film-still", name: "35mm film still", layout: "float", style: "Cinematic 35mm film still, natural grain, moody practical lighting, a quiet everyday scene with a story in it" },
  { id: "line-sculpture", name: "generative line sculpture", layout: "classic", style: "Abstract generative sculpture made of thousands of thin lines and particles, dark background, mint green and soft amber light" },
  { id: "bauhaus", name: "Bauhaus poster shapes", layout: "panel", style: "Bauhaus-inspired composition of bold geometric shapes and primary forms, flat color, paper texture, strong balance" },
];

/** A custom style (the owner's own words) uses this id, so it can still be recognised later. */
export const CUSTOM_DIRECTION = "custom";
/** The owner's fixed house style from settings. */
export const HOUSE_DIRECTION = "house";

/**
 * Pick a direction, skipping the ones used most recently (newest first) so consecutive posts look different.
 * `rand` is injectable for tests.
 */
export function pickDirection(recent: string[], rand: (n: number) => number = (n) => randomInt(n)): ArtDirection {
  const avoid = new Set(recent.slice(0, Math.min(recent.length, ART_DIRECTIONS.length - 3)));
  const pool = ART_DIRECTIONS.filter((d) => !avoid.has(d.id));
  const from = pool.length ? pool : ART_DIRECTIONS;
  return from[rand(from.length)]!;
}

export function directionById(id: string | null | undefined): ArtDirection | undefined {
  return ART_DIRECTIONS.find((d) => d.id === id);
}

/** The direction id written into a stored prompt by composeImagePrompt ("Style (id): ..."). */
export function directionFromPrompt(prompt: string | null | undefined): string | null {
  const m = prompt?.match(/^Style \(([a-z0-9-]+)\):/m);
  return m ? m[1]! : null;
}

/** The concept paragraph of a stored prompt (everything before the style line). */
export function conceptFromPrompt(prompt: string | null | undefined): string | null {
  if (!prompt) return null;
  const head = prompt.split(/\n\s*\nStyle/)[0]?.trim();
  return head && head.length >= 15 ? head : null;
}

/** Layout for rendered cards: the art direction's, else one picked from the art so it stays the same on every re-render. */
export function layoutFor(direction: string | null | undefined, seed: number): CardLayout {
  const d = directionById(direction);
  if (d) return d.layout;
  if (direction === HOUSE_DIRECTION || !direction) return "classic";
  return CARD_LAYOUTS[Math.abs(seed) % CARD_LAYOUTS.length]!;
}
