import { useMemo } from "react";
import { Marked } from "marked";
import { cx } from "./ui";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Marked instance that never passes raw HTML through and drops unsafe link schemes. */
const md = new Marked({ gfm: true, breaks: false, async: false });
md.use({
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
  },
  walkTokens(token) {
    if ((token.type === "link" || token.type === "image") && "href" in token) {
      const href = String(token.href ?? "").trim();
      if (!/^(https?:|mailto:|\/|#)/i.test(href)) token.href = "#";
    }
  },
});

export function renderMarkdown(src: string): string {
  return md.parse(src ?? "", { async: false });
}

/** Strip a leading YAML frontmatter block so previews show the article itself. */
export function stripFrontmatter(src: string): string {
  return src.replace(/^---\n[\s\S]*?\n---\n?/, "");
}

export function Markdown({ source, className }: { source: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(stripFrontmatter(source)), [source]);
  return <div className={cx("prose-pr", className)} dangerouslySetInnerHTML={{ __html: html }} />;
}
