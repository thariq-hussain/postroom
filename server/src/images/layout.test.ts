import { describe, expect, it } from "vitest";
import { measureText, parseFontMetrics, fontData, sanitizeForFont } from "./fonts.js";
import { carouselSlides, CLOSING_LINE, fitText, kickerFromTags, leadParagraphs, siteDomain, wrapBalanced } from "./layout.js";
import { titleFitFor, slideFit, pngSize, rgba } from "./templates.js";
import { cleanConcept, composeImagePrompt, neverList } from "./prompt.js";

// A simple monospace-like measure keeps these tests independent of font files.
const mono = (t: string, size: number) => t.length * size * 0.6;

describe("fitText", () => {
  it("keeps a short title at the largest size on one line", () => {
    const r = fitText("Short title", { maxWidth: 1000, maxLines: 3, maxSize: 80, minSize: 40, lineHeight: 1.1, measure: mono });
    expect(r.fontSize).toBe(80);
    expect(r.lines).toEqual(["Short title"]);
    expect(r.truncated).toBe(false);
  });

  it("shrinks a long title so it fits the box", () => {
    const title = "This is a much longer title that will not fit on three lines at the biggest size we allow";
    const r = fitText(title, { maxWidth: 800, maxLines: 3, maxSize: 80, minSize: 30, lineHeight: 1.1, measure: mono });
    expect(r.fontSize).toBeLessThan(80);
    expect(r.lines.length).toBeLessThanOrEqual(3);
    for (const l of r.lines) expect(mono(l, r.fontSize)).toBeLessThanOrEqual(800);
    expect(r.lines.join(" ")).toBe(title);
  });

  it("respects a height limit", () => {
    const r = fitText("one two three four five six seven eight nine ten", { maxWidth: 300, maxLines: 10, maxSize: 60, minSize: 10, lineHeight: 1.2, maxHeight: 150, measure: mono });
    expect(r.height).toBeLessThanOrEqual(150);
  });

  it("truncates with an ellipsis only when even the minimum size cannot fit", () => {
    const title = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const r = fitText(title, { maxWidth: 400, maxLines: 2, maxSize: 40, minSize: 30, lineHeight: 1.1, measure: mono });
    expect(r.fontSize).toBe(30);
    expect(r.lines.length).toBe(2);
    expect(r.truncated).toBe(true);
    expect(r.lines[1]!.endsWith("…")).toBe(true);
    for (const l of r.lines) expect(mono(l, 30)).toBeLessThanOrEqual(400);
  });

  it("breaks a single word that is wider than the box", () => {
    const r = fitText("https://example.com/a/very/long/path/that/never/ends/at/all", { maxWidth: 200, maxLines: 6, maxSize: 30, minSize: 20, lineHeight: 1.1, measure: mono });
    for (const l of r.lines) expect(mono(l, r.fontSize)).toBeLessThanOrEqual(200);
  });

  it("balances lines instead of leaving one orphan word", () => {
    const ws = "aaaa bbbb cccc dddd eeee".split(" ");
    const lines = wrapBalanced(ws, 24 * 0.6 * 20, 20, mono); // greedy would give 4 words + 1
    expect(lines.length).toBe(2);
    const lens = lines.map((l) => l.length);
    expect(Math.abs(lens[0]! - lens[1]!)).toBeLessThanOrEqual(5);
  });
});

describe("real font metrics", () => {
  it("parses Inter and measures text", () => {
    const m = parseFontMetrics(fontData("bold"));
    expect(m.unitsPerEm).toBeGreaterThan(0);
    expect(m.glyph("A".codePointAt(0)!)).toBeGreaterThan(0);
    const w1 = measureText("Hello", "bold", 100);
    const w2 = measureText("Hello", "bold", 200);
    expect(w1).toBeGreaterThan(150);
    expect(w2).toBeCloseTo(w1 * 2, 5);
    expect(measureText("iiii", "regular", 50)).toBeLessThan(measureText("WWWW", "regular", 50));
  });

  it("drops characters the font cannot draw", () => {
    expect(sanitizeForFont("Ship it \u{1F680} now")).toBe("Ship it now");
  });

  it("auto-shrinks long titles in every template and never exceeds the width", () => {
    const long =
      "Why every self-hosted AI agent stack eventually needs a boring, well-tested job queue, structured logs, retries with backoff and an approval gate before anything touches production";
    for (const kind of ["banner", "og", "linkedin", "x", "portrait", "carousel"] as const) {
      const short = titleFitFor(kind, "Local models are good now");
      const r = titleFitFor(kind, long);
      expect(r.fontSize, kind).toBeLessThan(short.fontSize);
      expect(r.lines.length).toBeGreaterThan(0);
      expect(r.lines.length).toBeLessThanOrEqual(6);
    }
    const og = titleFitFor("og", long);
    expect(og.widest).toBeLessThanOrEqual(Math.round(1200 * 0.8));
  });

  it("fits long carousel text in the slide", () => {
    const f = slideFit("A heading that is rather long for a slide and keeps going", "word ".repeat(400));
    expect(f.heading.lines.length).toBeLessThanOrEqual(4);
    expect(f.body.truncated).toBe(true);
    expect(f.body.widest).toBeLessThanOrEqual(1080 - 2 * 88);
  });
});

describe("content helpers", () => {
  it("builds the kicker from the first tag", () => {
    expect(kickerFromTags(["ai-agents", "x"])).toBe("AI AGENTS");
    expect(kickerFromTags([])).toBeUndefined();
  });

  it("reads the domain of the site", () => {
    expect(siteDomain("https://www.example.com/")).toBe("example.com");
  });

  it("strips frontmatter and markdown from the lead", () => {
    const md = "---\ntitle: x\n---\n# Heading\n\nFirst **bold** [link](https://a.b) para.\n\nSecond para.";
    expect(leadParagraphs(md)).toBe("First bold link para.\n\nSecond para.");
  });

  it("makes cover, points and closing slides without repeating writer slides", () => {
    const slides = carouselSlides("My title", [
      { heading: "My title", body: "intro" },
      { heading: "Point one", body: "a" },
      { heading: "Point two", body: "b" },
      { heading: "Read the full article", body: "Link in bio" },
    ]);
    expect(slides.map((s) => s.role)).toEqual(["cover", "point", "point", "closing"]);
    expect(slides[0]!.body).toBe("intro");
    expect(slides[3]!.heading).toBe(CLOSING_LINE);
  });

  it("falls back to article sections for carousel points", () => {
    const slides = carouselSlides("T", undefined, "Intro.\n\n## First idea\n\nBody one.\n\n## Second idea\n\nBody two.");
    expect(slides.map((s) => s.heading)).toEqual(["T", "First idea", "Second idea", CLOSING_LINE]);
  });
});

describe("prompt helpers", () => {
  it("cleans model output and removes em dashes", () => {
    expect(cleanConcept('```\nPrompt: "A lighthouse \u2014 at dusk, over calm water"\n```')).toBe("A lighthouse, at dusk, over calm water");
    expect(cleanConcept("ok")).toBe("");
  });

  it("always forbids text, logos and real faces", () => {
    const never = neverList(["Logos", "brains"]);
    expect(never.filter((n) => n.toLowerCase() === "logos")).toHaveLength(1);
    const p = composeImagePrompt("A lighthouse", "Dark editorial", never, "wide");
    expect(p).toContain("text");
    expect(p).toContain("faces of real people");
    expect(p).toContain("16:9");
    expect(p).not.toContain("\u2014");
  });
});

describe("misc", () => {
  it("reads png size and formats colors", () => {
    expect(pngSize(Buffer.from("not a png"))).toBeNull();
    expect(rgba("#7CF2C2", 0.5)).toBe("rgba(124,242,194,0.5)");
  });
});
