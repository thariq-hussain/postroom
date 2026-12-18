/** Query parameters that only track clicks and never change the page. */
const TRACKING_PARAMS = new Set(["fbclid", "gclid", "dclid", "msclkid", "ref", "ref_src", "ref_url", "mc_cid", "mc_eid", "igshid", "_hsenc", "_hsmi"]);

const REDDIT_HOST = /^(?:old\.|m\.|np\.|new\.)?reddit\.com$/;

/**
 * Canonical form of a URL used as the dedupe key:
 * https, lowercase host without "www.", no default port, no fragment,
 * no utm_* or click-tracking params, remaining params sorted, no trailing slash.
 * Returns the trimmed input unchanged when it is not an http(s) URL.
 */
export function canonicalizeUrl(input: string): string {
  const trimmed = input.trim();
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return trimmed;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return trimmed;

  let host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (REDDIT_HOST.test(host)) host = "reddit.com";
  const port = u.port && u.port !== "80" && u.port !== "443" ? `:${u.port}` : "";

  const params = [...u.searchParams.entries()]
    .filter(([k]) => {
      const key = k.toLowerCase();
      return !key.startsWith("utm_") && !TRACKING_PARAMS.has(key);
    })
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const search = params.length ? `?${new URLSearchParams(params).toString()}` : "";

  let path = u.pathname.replace(/\/{2,}/g, "/");
  while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path === "/") path = "";

  return `https://${host}${port}${path}${search}`;
}

export function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
