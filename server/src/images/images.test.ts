import jpeg from "jpeg-js";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setConfigForTests } from "../config.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { JOBS, testEnqueued } from "../jobs/queue.js";
import { fakeProviders } from "../providers/fake.js";
import { configureProviders } from "../providers/registry.js";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { contactSheet, generatePostImages, mediaPath, regenerateImages, renderTemplate, selectBackground, KEEP_OLD_BACKGROUNDS } from "./index.js";
import { TEMPLATE_SIZES } from "./layout.js";
import { pngSize, svgToPng } from "./templates.js";
import { ART_DIRECTIONS, directionFromPrompt } from "./directions.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { setSiteIconFetcherForTests } from "./site-icon.js";

const MEDIA = "/tmp/postroom-test-media-c";
const CONCEPT = "A single brass key glowing on a dark workbench, soft rim light, shallow depth of field.";

let imageCalls = 0;

/** Distinct, real PNGs at a fraction of the asked size, so every background has its own hash. */
function imageProvider(fail = false) {
  return {
    name: "gemini",
    async generate(req: { width: number; height: number; prompt: string }) {
      if (fail) throw new Error("image API down (key=sk-should-not-leak)");
      imageCalls++;
      const w = Math.round(req.width / 8);
      const h = Math.round(req.height / 8);
      const hue = (imageCalls * 47) % 360;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="hsl(${hue},40%,20%)"/><circle cx="${w * 0.7}" cy="${h * 0.4}" r="${Math.min(w, h) / 4}" fill="hsl(${hue},70%,60%)"/></svg>`;
      return { data: svgToPng(svg), mime: "image/png" };
    },
  };
}

function setup(opts: { imageFails?: boolean; llmFails?: boolean } = {}) {
  const fake = fakeProviders((req) => {
    if (opts.llmFails) throw new Error("llm down");
    return req.purpose === "image_prompt" ? CONCEPT : "{}";
  });
  fake.providers.image = { gemini: imageProvider(opts.imageFails) };
  configureProviders(fake.providers);
  return fake;
}

async function makePost(withCarousel = true): Promise<number> {
  const db = getDb();
  const [post] = await db
    .insert(schema.posts)
    .values({
      title: "Three things I learned running a research agent on my own server",
      slug: "research-agent-lessons",
      bodyMd: "---\ntitle: x\n---\nSmall models did most of the work.\n\n## Why\n\nReading and sorting is cheap.",
      tags: ["ai-agents", "automation"],
      angle: "What held up after a month of running it",
      status: "draft",
    })
    .returning();
  if (withCarousel) {
    await db.insert(schema.variants).values({
      postId: post!.id,
      platform: "instagram",
      body: "caption",
      extras: {
        carousel: [
          { heading: "Start with one source", body: "Three feeds and one topic are enough for a first week." },
          { heading: "One pipeline", body: "Clear stages, logged and retried." },
          { heading: "Full article", body: "Link in bio" },
        ],
      },
    });
  }
  return post!.id;
}

async function assetsOf(postId: number) {
  return getDb().select().from(schema.assets).where(eq(schema.assets.postId, postId));
}

beforeEach(async () => {
  await resetTestDb();
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: MEDIA });
  await rm(MEDIA, { recursive: true, force: true });
  testEnqueued.length = 0;
  imageCalls = 0;
});

afterAll(async () => {
  await closeDb();
});

describe("renderTemplate layouts", () => {
  it("renders every layout at the exact size, with and without the site icon", async () => {
    const bg = svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="135"><rect width="240" height="135" fill="#345"/></svg>`);
    const icon = { src: `data:image/png;base64,${svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="12" fill="#000"/></svg>`).toString("base64")}`, needsTile: true };
    for (const layout of ["classic", "panel", "float"] as const) {
      for (const kind of ["linkedin", "portrait"] as const) {
        const r = await renderTemplate(kind, { title: "Local models are good enough now", kicker: "AI AGENTS", background: bg, layout, theme: { icon } });
        expect(pngSize(r.png), `${layout} ${kind}`).toEqual(TEMPLATE_SIZES[kind]);
      }
      const cover = await renderTemplate("carousel", { title: "T", background: bg, layout, slide: { heading: "Cover", body: "", index: 1, total: 4, role: "cover" } });
      expect(pngSize(cover.png)).toEqual(TEMPLATE_SIZES.carousel);
    }
  }, 60_000);
});

describe("renderTemplate", () => {
  it("renders every format at its exact size", async () => {
    const bg = svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="#245"/></svg>`);
    for (const kind of ["banner", "og", "linkedin", "x", "portrait", "carousel"] as const) {
      const r = await renderTemplate(kind, { title: "Local models are good enough now", kicker: "AI AGENTS", background: bg });
      expect(pngSize(r.png), kind).toEqual(TEMPLATE_SIZES[kind]);
      expect(r.width).toBe(TEMPLATE_SIZES[kind].width);
      expect(r.height).toBe(TEMPLATE_SIZES[kind].height);
    }
    for (const role of ["cover", "point", "closing"] as const) {
      const r = await renderTemplate("carousel", { title: "T", slide: { heading: "Heading", body: "Body text", index: 2, total: 5, role } });
      expect(pngSize(r.png)).toEqual({ width: 1080, height: 1350 });
    }
  });

  it("renders without a background (typographic fallback)", async () => {
    const r = await renderTemplate("og", { title: "No image today" });
    expect(pngSize(r.png)).toEqual({ width: 1200, height: 630 });
  });

  it("refuses background kinds", async () => {
    await expect(renderTemplate("background_wide", { title: "x" })).rejects.toThrow();
  });
});

describe("mediaPath", () => {
  it("resolves inside MEDIA_DIR and refuses escapes", () => {
    expect(mediaPath("posts/1/banner-0-abc.png")).toBe(`${MEDIA}/posts/1/banner-0-abc.png`);
    expect(() => mediaPath("../etc/passwd")).toThrow();
    expect(() => mediaPath("posts/../../secret")).toThrow();
    expect(() => mediaPath("/etc/passwd")).toThrow();
    expect(() => mediaPath("")).toThrow();
    expect(() => mediaPath("..")).toThrow();
  });
});

describe("generatePostImages", () => {
  it("writes backgrounds and every template, then enqueues review.send", async () => {
    const fake = setup();
    const postId = await makePost();
    await generatePostImages(postId);

    const rows = await assetsOf(postId);
    const kinds = (k: string) => rows.filter((r) => r.kind === k);
    expect(kinds("background_wide")).toHaveLength(1);
    expect(kinds("background_tall")).toHaveLength(1);
    for (const k of ["banner", "og", "linkedin", "x", "portrait"]) expect(kinds(k), k).toHaveLength(1);
    // cover + 2 points + closing (writer's "link in bio" slide folded into ours)
    expect(kinds("carousel").map((r) => r.position).sort()).toEqual([1, 2, 3, 4]);

    for (const r of rows) {
      expect(r.path.startsWith(`posts/${postId}/`)).toBe(true);
      expect(r.path).toMatch(new RegExp(`^posts/${postId}/${r.kind}-${r.position}-[0-9a-f]{8}\\.(png|jpg)$`));
      const buf = await readFile(mediaPath(r.path));
      expect(createHash("sha256").update(buf).digest("hex")).toBe(r.sha256);
      if (!r.kind.startsWith("background")) {
        if (r.mime === "image/jpeg") {
          expect(["portrait", "carousel"]).toContain(r.kind);
          const d = jpeg.decode(buf, { useTArray: true });
          expect({ width: d.width, height: d.height }).toEqual({ width: r.width, height: r.height });
        } else {
          expect(pngSize(buf)).toEqual({ width: r.width, height: r.height });
        }
        expect(r.provider).toBe("template");
      }
    }
    const wide = kinds("background_wide")[0]!;
    expect(wide.selected).toBe(true);
    expect(wide.provider).toBe("gemini:gemini-nano-banana-3");
    expect(wide.prompt).toContain(CONCEPT);
    expect(wide.prompt).toContain("faces of real people");
    // Mix it up (the default): the art takes one of the rotating looks, named in the prompt.
    const dir = directionFromPrompt(wide.prompt);
    expect(ART_DIRECTIONS.map((d) => d.id)).toContain(dir);
    expect(wide.prompt).toContain(ART_DIRECTIONS.find((d) => d.id === dir)!.style);

    const promptCall = fake.calls.find((c) => c.purpose === "image_prompt");
    expect(promptCall?.tier).toBe("writer");
    expect(promptCall?.messages[0]?.content).toContain("research agent on my own server");
    expect(promptCall?.messages[0]?.content).toContain("Art direction:");

    expect(testEnqueued).toContainEqual(expect.objectContaining({ name: JOBS.reviewSend, data: { postId } }));
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("draft");
    const events = await getDb().select().from(schema.events).where(eq(schema.events.type, "images.generated"));
    expect(events).toHaveLength(1);
    expect(events[0]!.level).toBe("info");
  }, 120_000);

  it("falls back to typographic images when the image provider throws", async () => {
    setup({ imageFails: true });
    const postId = await makePost(false);
    await expect(generatePostImages(postId)).resolves.toBeUndefined();

    const rows = await assetsOf(postId);
    expect(rows.filter((r) => r.kind.startsWith("background"))).toHaveLength(0);
    expect(rows.filter((r) => r.kind === "banner")).toHaveLength(1);
    // no carousel extras: cover + slides from the article's h2 + closing
    expect(rows.filter((r) => r.kind === "carousel")).toHaveLength(3);
    expect(testEnqueued.map((j) => j.name)).toContain(JOBS.reviewSend);

    const [ev] = await getDb().select().from(schema.events).where(eq(schema.events.type, "images.generated"));
    expect(ev!.level).toBe("warn");
    const data = ev!.data as { backgrounds: Record<string, string>; errors: string[] };
    expect(data.backgrounds).toEqual({ wide: "fallback", tall: "fallback" });
    expect(JSON.stringify(data.errors)).not.toContain("sk-should-not-leak");
  }, 120_000);

  it("still works when the LLM is unavailable", async () => {
    setup({ llmFails: true });
    const postId = await makePost(false);
    await generatePostImages(postId);
    const [wide] = await getDb()
      .select()
      .from(schema.assets)
      .where(and(eq(schema.assets.postId, postId), eq(schema.assets.kind, "background_wide")));
    expect(wide!.prompt).toContain("abstract editorial illustration");
  }, 120_000);
});

describe("regenerateImages", () => {
  it("replaces templates, keeps up to 3 old wide backgrounds unselected", async () => {
    const fake = setup();
    const postId = await makePost(false);
    await generatePostImages(postId);
    const first = await assetsOf(postId);
    const firstBanner = first.find((r) => r.kind === "banner")!;
    const firstTall = first.find((r) => r.kind === "background_tall")!;

    for (let i = 0; i < 4; i++) await regenerateImages(postId, { prompt: `A lighthouse made of fiber cables, version ${i}` });

    const rows = await assetsOf(postId);
    const wide = rows.filter((r) => r.kind === "background_wide").sort((a, b) => b.id - a.id);
    expect(wide).toHaveLength(1 + KEEP_OLD_BACKGROUNDS);
    expect(wide.filter((r) => r.selected)).toHaveLength(1);
    expect(wide[0]!.selected).toBe(true);
    expect(wide[0]!.prompt).toContain("version 3");
    expect(wide.slice(1).every((r) => !r.selected)).toBe(true);
    for (const r of wide) expect(existsSync(mediaPath(r.path))).toBe(true);

    expect(rows.filter((r) => r.kind === "background_tall")).toHaveLength(1);
    expect(existsSync(mediaPath(firstTall.path))).toBe(false);
    expect(rows.filter((r) => r.kind === "banner")).toHaveLength(1);
    expect(rows.some((r) => r.id === firstBanner.id)).toBe(false);

    // the prompt override skips the LLM for regenerations
    expect(fake.calls.filter((c) => c.purpose === "image_prompt")).toHaveLength(1);
    expect(testEnqueued.filter((j) => j.name === JOBS.reviewSend)).toHaveLength(5);
    const evs = await getDb().select().from(schema.events).where(eq(schema.events.type, "images.regenerated"));
    expect(evs).toHaveLength(4);
  }, 180_000);

  it("keeps the previous background when the provider fails on regenerate", async () => {
    setup();
    const postId = await makePost(false);
    await generatePostImages(postId);
    const before = (await assetsOf(postId)).find((r) => r.kind === "background_wide")!;
    setup({ imageFails: true });
    await regenerateImages(postId, { style: "Bright watercolor" });
    const rows = await assetsOf(postId);
    const wide = rows.filter((r) => r.kind === "background_wide");
    expect(wide).toHaveLength(1);
    expect(wide[0]!.id).toBe(before.id);
    expect(wide[0]!.selected).toBe(true);
    const [ev] = await getDb().select().from(schema.events).where(eq(schema.events.type, "images.regenerated"));
    expect((ev!.data as { backgrounds: Record<string, string> }).backgrounds).toEqual({ wide: "previous", tall: "previous" });
  }, 120_000);
});

describe("art variety", () => {
  it("gives a remake a different look and tells the writer what to steer away from", async () => {
    const fake = setup();
    const postId = await makePost(false);
    await generatePostImages(postId);
    await regenerateImages(postId);
    await regenerateImages(postId);
    const wides = (await assetsOf(postId)).filter((r) => r.kind === "background_wide").sort((a, b) => a.id - b.id);
    const dirs = wides.map((w) => directionFromPrompt(w.prompt));
    expect(new Set(dirs).size).toBe(3);
    const calls = fake.calls.filter((c) => c.purpose === "image_prompt");
    expect(calls).toHaveLength(3);
    expect(String(calls[1]!.messages[0]!.content)).toContain("Recent concepts, do something clearly different");
    expect(String(calls[1]!.messages[0]!.content)).toContain(CONCEPT);
  }, 180_000);

  it("keeps the owner's own image style when Art look is set to their style", async () => {
    setup();
    const s = await getSettings();
    await updateSetting("brand", { ...s.brand, imageVariety: "house", imageStyle: "Charcoal pencil sketch on grey paper" });
    const postId = await makePost(false);
    await generatePostImages(postId);
    const wide = (await assetsOf(postId)).find((r) => r.kind === "background_wide")!;
    expect(wide.prompt).toContain("Style (house): Charcoal pencil sketch on grey paper.");
  }, 120_000);

  it("draws the owner's site icon on the cards when the site has one", async () => {
    setup();
    let asked = 0;
    const icon = svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#e33"/></svg>`);
    setSiteIconFetcherForTests(async () => {
      asked++;
      return icon;
    });
    try {
      const postId = await makePost(false);
      await generatePostImages(postId);
      await regenerateImages(postId);
      expect(asked).toBe(1);
      expect(existsSync(`${MEDIA}/brand/icon-example.com.png`)).toBe(true);
    } finally {
      setSiteIconFetcherForTests(null);
    }
  }, 180_000);
});

describe("selectBackground", () => {
  it("switches the selected wide background and re-renders templates", async () => {
    setup();
    const postId = await makePost(false);
    await generatePostImages(postId);
    await regenerateImages(postId, { prompt: "A second idea for the background art" });
    const wides = (await assetsOf(postId)).filter((r) => r.kind === "background_wide").sort((a, b) => a.id - b.id);
    const oldBanner = (await assetsOf(postId)).find((r) => r.kind === "banner")!;
    expect(wides.map((w) => w.selected)).toEqual([false, true]);
    await selectBackground(wides[0]!.id);
    const after = await assetsOf(postId);
    expect(after.filter((r) => r.kind === "background_wide" && r.selected).map((r) => r.id)).toEqual([wides[0]!.id]);
    const banner = after.find((r) => r.kind === "banner")!;
    expect(banner.id).not.toBe(oldBanner.id);
    expect(banner.sha256).not.toBe(oldBanner.sha256);
  }, 120_000);
});

describe("contactSheet", () => {
  it("tiles the main formats into one PNG", async () => {
    setup();
    const postId = await makePost();
    expect(await contactSheet(postId)).toBeNull();
    await generatePostImages(postId);
    const png = await contactSheet(postId);
    const size = pngSize(png!);
    expect(size?.width).toBe(1800);
    expect(size!.height).toBeGreaterThan(600);
  }, 120_000);
});
