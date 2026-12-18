/**
 * What Android's share sheet hands over, turned into one link and the owner's own words.
 *
 * Apps put the link in different fields: Chrome sends title + url, Instagram and X send only text with the link
 * in it, some apps send "Headline https://..." as text. Tracking parameters that apps add on share (igsh, si, s, t
 * on X, utm_*) are dropped so the same post shared twice is recognised.
 */

export type ShareKind = "instagram" | "x" | "reddit" | "web";

export type ParsedShare = {
  /** The link that was shared, cleaned, or null when only text came in. */
  url: string | null;
  kind: ShareKind | null;
  /** The owner's own words around the link (or the whole text when there is no link), at most 2,000 characters. */
  note: string;
};

const URL_RE = /https?:\/\/[^\s<>"'`]+/i;

export function cleanSharedUrl(raw: string): string {
  const trimmed = raw.trim().replace(/[)\].,;:!?]+$/, "");
  try {
    const u = new URL(trimmed);
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_.*|igsh|igshid|img_index|fbclid|gclid|si|ref|ref_src|ref_url|share_id|rdt|_branch_match_id|_branch_referrer)$/i.test(k)) u.searchParams.delete(k);
    }
    if (/(^|\.)(x|twitter)\.com$/i.test(u.hostname)) {
      u.searchParams.delete("s");
      u.searchParams.delete("t");
    }
    return u.toString();
  } catch {
    return trimmed;
  }
}

export function shareKind(url: string): ShareKind {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "web";
  }
  if (/(^|\.)instagram\.com$|^instagr\.am$/.test(host)) return "instagram";
  if (/(^|\.)(x|twitter)\.com$|^t\.co$|(^|\.)fxtwitter\.com$|(^|\.)vxtwitter\.com$/.test(host)) return "x";
  if (/(^|\.)reddit\.com$|^redd\.it$/.test(host)) return "reddit";
  return "web";
}

/** The X post id in a status link (x.com/user/status/123, twitter.com/i/web/status/123). */
export function xStatusId(url: string): string | null {
  const m = /\/status(?:es)?\/(\d{5,25})/.exec(url);
  return m ? m[1]! : null;
}

/** The Instagram shortcode in /p/, /reel/, /reels/ or /tv/ links, with or without a username in front. */
export function instagramShortcode(url: string): string | null {
  const m = /instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,40})/i.exec(url) ?? /instagr\.am\/p\/([A-Za-z0-9_-]{5,40})/i.exec(url);
  return m ? m[1]! : null;
}

export function parseShare(input: { title?: string | null; text?: string | null; url?: string | null }): ParsedShare {
  const title = (input.title ?? "").trim();
  const text = (input.text ?? "").trim();
  const urlField = (input.url ?? "").trim();
  const found = (URL_RE.exec(urlField) ?? URL_RE.exec(text) ?? URL_RE.exec(title))?.[0] ?? null;
  const url = found ? cleanSharedUrl(found) : null;
  // The owner's words: the text minus the link, plus a title that adds something (apps often repeat the page title).
  let note = (found ? text.split(found).join(" ") : text).replace(/\s+/g, " ").trim();
  if (title && !note.toLowerCase().includes(title.toLowerCase()) && (!found || !title.includes(found))) note = note ? `${title}. ${note}` : title;
  if (!found && !note && urlField) note = urlField;
  return { url, kind: url ? shareKind(url) : null, note: note.slice(0, 2000) };
}
