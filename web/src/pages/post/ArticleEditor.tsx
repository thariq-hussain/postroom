import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Columns2, Eye, PenLine } from "lucide-react";
import { api, mediaUrl } from "../../api/client";
import type { PostDetail } from "../../api/types";
import { cx } from "../../components/ui";
import { useAutosave } from "../../lib/hooks";
import { countChars, slugify } from "../../lib/text-rules";
import { useToast } from "../../components/toast";
import { FieldShell, Kicker, RuleWarnings, SaveIndicator, fieldCls, useRegisterFlush } from "./bits";
import { SiteArticle } from "../../components/SiteArticle";

const VIEWS: ["write" | "split" | "preview", string, ReactNode][] = [
  ["write", "Write", <PenLine key="w" className="size-3.5" />],
  ["split", "Side by side", <Columns2 key="s" className="size-3.5" />],
  ["preview", "Preview", <Eye key="p" className="size-3.5" />],
];

type Draft = { title: string; seoDescription: string; tags: string[]; bodyMd: string };

function fromPost(p: PostDetail): Draft {
  return { title: p.title, seoDescription: p.seoDescription, tags: p.tags, bodyMd: p.bodyMd };
}

function SeoCounter({ text }: { text: string }) {
  const n = countChars(text);
  const tone = n === 0 ? "text-muted" : n < 70 ? "text-warn" : n <= 160 ? "text-accent" : "text-danger";
  const pct = Math.min(1, n / 160);
  return (
    <span className={cx("inline-flex items-center gap-2 font-mono text-[12px] tabular-nums", tone)} title="Search engines show about 120 to 160 characters">
      <span className="relative h-1 w-12 overflow-hidden rounded-full bg-line" aria-hidden>
        <motion.span className="absolute inset-y-0 left-0 rounded-full bg-current" animate={{ width: `${pct * 100}%` }} transition={{ type: "spring", stiffness: 300, damping: 30 }} />
      </span>
      {n} / 160
    </span>
  );
}

export function ArticleEditor({ post, bannedPhrases, onSaved }: { post: PostDetail; bannedPhrases: string[]; onSaved: () => void }) {
  const bannerAsset = post.assets.filter((a) => a.kind === "banner").find((a) => a.selected) ?? post.assets.find((a) => a.kind === "banner");
  const bannerUrl = bannerAsset ? mediaUrl(bannerAsset) : null;
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => fromPost(post));
  const [slug, setSlug] = useState(post.slug);
  const [tagsText, setTagsText] = useState(post.tags.join(", "));
  const [view, setView] = useState<"write" | "preview" | "split">("split");
  const uid = useId();
  const reduce = useReducedMotion();
  const saver = useAutosave<Draft>(async (d) => {
    await api.patchPost(post.id, d);
    onSaved();
  });
  useRegisterFlush(saver.flush);

  // Take in server-side changes (AI edits, finished drafts) when nothing local is pending.
  const lastSeen = useRef(`${post.version}:${post.updatedAt}`);
  useEffect(() => {
    const key = `${post.version}:${post.updatedAt}`;
    if (key === lastSeen.current) return;
    lastSeen.current = key;
    if (!saver.hasPending()) {
      setDraft(fromPost(post));
      setTagsText(post.tags.join(", "));
      setSlug(post.slug);
    }
  }, [post.version, post.updatedAt]);

  function update(patch: Partial<Draft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    saver.change(next);
  }

  async function saveSlug() {
    const s = slugify(slug);
    setSlug(s);
    if (s === post.slug) return;
    try {
      await api.patchPost(post.id, { slug: s });
      toast.success("Slug saved.");
      onSaved();
    } catch (e) {
      toast.error(e);
      setSlug(post.slug);
    }
  }

  const empty = !draft.bodyMd && post.status === "drafting";
  const words = draft.bodyMd.split(/\s+/).filter(Boolean).length;

  return (
    <section aria-label="Article" className="space-y-5">
      <Kicker right={<SaveIndicator state={saver.state} />}>The article</Kicker>
      <div>
        <label htmlFor="title" className="sr-only">
          Title
        </label>
        <div className="group relative">
          <textarea
            id="title"
            rows={2}
            value={draft.title}
            onChange={(e) => update({ title: e.target.value.replace(/\n/g, " ") })}
            placeholder={empty ? "Drafting..." : "Title"}
            className="block w-full resize-none bg-transparent pb-2 [field-sizing:content] font-display text-[30px] font-extrabold leading-[0.98] tracking-[-0.025em] text-ink placeholder:text-faint focus:outline-none sm:text-[38px]"
            style={{ fontVariationSettings: '"wdth" 78' }}
          />
          <span aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-line" />
          <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 origin-left scale-x-0 bg-accent transition-transform duration-500 ease-out group-focus-within:scale-x-100" />
        </div>
        <RuleWarnings text={draft.title} bannedPhrases={bannedPhrases} onFix={(t) => update({ title: t })} />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FieldShell label="Slug" hint="URL part" htmlFor="slug">
          <input id="slug" value={slug} onChange={(e) => setSlug(e.target.value)} onBlur={saveSlug} placeholder="auto-from-title" className={cx(fieldCls, "h-11 py-0 font-mono text-[13px]")} />
        </FieldShell>
        <FieldShell label="Tags" hint="comma separated" htmlFor="tags">
          <input
            id="tags"
            value={tagsText}
            onChange={(e) => {
              setTagsText(e.target.value);
              update({
                tags: e.target.value
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean),
              });
            }}
            placeholder="agents, homelab"
            className={cx(fieldCls, "h-11 py-0")}
          />
        </FieldShell>
      </div>

      <FieldShell label="SEO description" htmlFor="seo" right={<SeoCounter text={draft.seoDescription} />}>
        <textarea id="seo" rows={2} value={draft.seoDescription} onChange={(e) => update({ seoDescription: e.target.value })} placeholder="One or two sentences for search results and link previews." className={cx(fieldCls, "resize-y")} />
        <RuleWarnings text={draft.seoDescription} bannedPhrases={bannedPhrases} onFix={(t) => update({ seoDescription: t })} />
      </FieldShell>

      <div>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
          <div className="leading-none">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">Body</span>
            <div className="mt-1.5 flex items-baseline gap-3 text-muted">
              <span className="font-display text-[28px] font-black tabular-nums leading-none text-ink" style={{ fontVariationSettings: '"wdth" 70' }}>
                {Math.max(1, Math.round(words / 230))}
              </span>
              <span className="text-[12px]">min read, {countChars(draft.bodyMd).toLocaleString()} characters, Markdown</span>
            </div>
          </div>
          <div role="tablist" aria-label="Editor view" className="flex rounded-full border border-line bg-panel-2 p-1">
            {VIEWS.map(([v, l, icon]) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                onClick={() => setView(v)}
                className={cx("relative z-0 flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-semibold transition-colors", view === v ? "text-bg" : "text-muted hover:text-ink")}
              >
                {view === v && <motion.span layoutId={`${uid}-view`} className="absolute inset-0 -z-10 rounded-full bg-ink" transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }} />}
                {icon}
                <span className={v === "split" ? "hidden sm:inline" : ""}>{l}</span>
              </button>
            ))}
          </div>
        </div>
        <div className={cx("grid grid-cols-1 gap-3", view === "split" && "lg:grid-cols-2")}>
          {view !== "preview" && (
            <textarea
              aria-label="Article body (Markdown)"
              value={draft.bodyMd}
              onChange={(e) => update({ bodyMd: e.target.value })}
              className={cx(fieldCls, "min-h-[420px] resize-y font-mono text-[13px] leading-[1.75]", view === "split" && "lg:min-h-[640px]")}
              placeholder={empty ? "The draft appears here when writing finishes." : "Write in Markdown"}
              spellCheck
            />
          )}
          {view !== "write" && (
            <motion.div
              initial={reduce ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className={cx("scrollbar-thin min-h-[200px] overflow-y-auto rounded-2xl border border-line", view === "split" ? "hidden max-h-[640px] lg:block" : "max-h-none")}
            >
              {draft.bodyMd ? (
                <SiteArticle title={draft.title} bodyMd={draft.bodyMd} bannerUrl={bannerUrl} />
              ) : (
                <p className="px-5 py-5 text-sm text-muted">Nothing to preview yet.</p>
              )}
            </motion.div>
          )}
        </div>
        <RuleWarnings text={draft.bodyMd} bannedPhrases={bannedPhrases} onFix={(t) => update({ bodyMd: t })} />
      </div>
    </section>
  );
}
