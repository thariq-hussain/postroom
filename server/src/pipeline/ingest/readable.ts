import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { httpGet } from "./http.js";
import { plainText, truncate } from "./text.js";
import type { FetchFn } from "./types.js";

export type Readable = { title: string; text: string; excerpt: string; /** og:image, when the page has one. */ image?: string };

/** Main text of an HTML page via Readability on a linkedom DOM. Returns null when nothing useful is found. */
export function extractReadable(html: string, maxText = 1500): Readable | null {
  try {
    const { document } = parseHTML(html);
    const pageTitle = plainText(document.querySelector("title")?.textContent ?? "", 300);
    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "";
    const metaDesc =
      document.querySelector('meta[name="description"]')?.getAttribute("content") ??
      document.querySelector('meta[property="og:description"]')?.getAttribute("content") ??
      "";
    let article: ReturnType<Readability["parse"]> = null;
    try {
      article = new Readability(document as never, { charThreshold: 200 }).parse();
    } catch {
      article = null;
    }
    const title = plainText(article?.title || ogTitle || pageTitle, 300);
    const text = truncate((article?.textContent ?? "").replace(/\s+/g, " ").trim(), maxText);
    const excerpt = plainText(article?.excerpt || metaDesc, 500);
    if (!title && !text && !excerpt) return null;
    const image = document.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "";
    return /^https?:\/\//i.test(image) ? { title, text, excerpt, image } : { title, text, excerpt };
  } catch {
    return null;
  }
}

/** Fetch a page and extract it. Never throws: returns null on any network or parse error. */
export async function fetchReadable(fetchFn: FetchFn, url: string, maxText = 1500): Promise<Readable | null> {
  try {
    const res = await httpGet(fetchFn, url, { Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" });
    const type = res.headers.get("content-type") ?? "";
    if (type && !/html|xml/i.test(type)) return null;
    const html = await res.text();
    return extractReadable(html.slice(0, 2_000_000), maxText);
  } catch {
    return null;
  }
}
