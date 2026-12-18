/**
 * Writes design samples to docs/samples so the templates can be reviewed without an image
 * provider or a database. Run: pnpm --filter @postroom/server exec tsx src/images/samples.ts
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SettingsSchema } from "../lib/settings.js";
import { carouselSlides, siteDomain } from "./layout.js";
import { renderTemplate, sampleArtSvg, svgToPng, type Theme } from "./templates.js";

export const SAMPLE_POST = {
  title: "Three things I learned running a research agent on my own server",
  tags: ["ai-agents", "automation", "homelab"],
  carousel: [
    { heading: "Small models do most of the work", body: "A local model handled reading, sorting and summing up the feeds. Only the final write-up needed a larger hosted model." },
    { heading: "Logs beat guesswork", body: "Every step writes what it read, what it decided and how long it took, so a bad result can be traced back in minutes." },
    { heading: "A human still signs off", body: "Nothing goes public without an approval tap, and an edit after approval means approving again." },
  ],
};

export function sampleTheme(): Theme {
  const s = SettingsSchema.parse({});
  return {
    background: s.brand.background,
    foreground: s.brand.foreground,
    accent: s.brand.accent,
    muted: s.brand.muted,
    author: s.profile.name,
    site: siteDomain(s.blog.siteUrl),
  };
}

export async function writeSamples(outDir: string): Promise<string[]> {
  const theme = sampleTheme();
  await mkdir(outDir, { recursive: true });
  const wide = svgToPng(sampleArtSvg(1920, 1080, theme));
  const tall = svgToPng(sampleArtSvg(1080, 1350, theme));
  const kicker = "AI AGENTS";
  const out: string[] = [];
  const save = async (name: string, png: Buffer) => {
    const p = path.join(outDir, name);
    await writeFile(p, png);
    out.push(p);
  };
  await save("banner.png", (await renderTemplate("banner", { title: SAMPLE_POST.title, kicker, background: wide, theme })).png);
  await save("linkedin.png", (await renderTemplate("linkedin", { title: SAMPLE_POST.title, kicker, background: wide, theme })).png);
  const slides = carouselSlides(SAMPLE_POST.title, SAMPLE_POST.carousel);
  const s2 = slides[1]!;
  await save(
    "carousel-2.png",
    (await renderTemplate("carousel", { title: SAMPLE_POST.title, kicker, background: tall, theme, slide: { heading: s2.heading, body: s2.body, index: 2, total: slides.length, role: s2.role } })).png,
  );
  // Extra: what a post looks like when the image provider is down.
  await save("banner-fallback.png", (await renderTemplate("banner", { title: SAMPLE_POST.title, kicker, theme })).png);
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = path.resolve(here, "../../../docs/samples");
  writeSamples(dir)
    .then((files) => console.log(files.join("\n")))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
