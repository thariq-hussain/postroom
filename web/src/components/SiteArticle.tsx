import { useMemo } from "react";
import { renderMarkdown, stripFrontmatter } from "./Markdown";
import { cx } from "./ui";
import { appTz } from "../lib/format";

/** The site shows dates like "December 15, 2026". */
export function siteDate(d: Date = new Date()): string {
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: appTz() });
}

/** The site's reading time: words at about 230 a minute, at least one minute. */
export function readingTime(md: string): string {
  const words = stripFrontmatter(md).split(/\s+/).filter(Boolean).length;
  const min = Math.max(1, Math.round(words / 230));
  return `${min} minute read`;
}

/**
 * Keep only the start of an article for a card: everything before the `sections`-th `##` heading after the
 * first one, so the preview shows the opening and a section or two without a scroll inside the card.
 */
export function articleOpening(md: string, sections = 1): string {
  const body = stripFrontmatter(md);
  const lines = body.split("\n");
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s/.test(lines[i]!)) {
      seen++;
      if (seen > sections) return lines.slice(0, i).join("\n").trim();
    }
  }
  return body.trim();
}

/**
 * An article drawn the way it will look on the blog (see `.site-look` in index.css): banner fading into the
 * page, the date in the accent, the title, the reading time, then the body in the site's 740px column.
 */
export function SiteArticle({
  title,
  bodyMd,
  bannerUrl,
  date,
  opening,
  className,
}: {
  title: string;
  bodyMd: string;
  bannerUrl?: string | null;
  date?: Date;
  /** Show only the opening, faded out at the end, for cards. */
  opening?: boolean;
  className?: string;
}) {
  const html = useMemo(() => renderMarkdown(opening ? articleOpening(bodyMd) : stripFrontmatter(bodyMd)), [bodyMd, opening]);
  return (
    <div className={cx("site-look", className)}>
      {bannerUrl ? (
        <div className="s-banner">
          <img src={bannerUrl} alt="" loading="lazy" />
        </div>
      ) : (
        <div className="s-banner" aria-hidden />
      )}
      <header className="s-head">
        <div className="s-date">{siteDate(date)}</div>
        <h1 className="s-title">{title || "Untitled"}</h1>
        <div className="s-time">{readingTime(bodyMd)}</div>
      </header>
      <div className={cx(opening && "relative max-h-[420px] overflow-hidden")}>
        <div className="s-body" dangerouslySetInnerHTML={{ __html: html }} />
        {opening && <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-28" style={{ background: "linear-gradient(to bottom, transparent, var(--s-bg))" }} />}
      </div>
    </div>
  );
}
