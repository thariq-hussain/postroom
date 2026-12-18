import { useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  BarChart3,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Globe,
  Heart,
  Lightbulb,
  Mail,
  MessageCircle,
  Repeat2,
  Send,
  Share,
  Star,
  ThumbsUp,
} from "lucide-react";
import { mediaUrl } from "../../api/client";
import type { Asset, AssetKind, Platform, PostDetail, Variant } from "../../api/types";
import { cx } from "../ui";
import type { CarouselItem } from "./PlatformCarousel";
import { SiteArticle } from "../SiteArticle";

/**
 * Drawn previews of one post on each platform, built from the post's real variant text and images.
 * No brand logos and no remote images: avatars are the connected account's own picture (copied to this
 * server at sign-in) or initials, art comes from the post's own assets.
 */

/** The connected social account a preview is drawn as. */
export type AccountIdentity = { connected: boolean; name: string; handle: string; avatar?: string };
export type SocialPlatform = "x" | "linkedin" | "threads" | "instagram";

export type PreviewIdentity = {
  name: string;
  headline: string;
  handle: string;
  siteUrl: string;
  newsletterName: string;
  newsletterFrom: string;
  /** Picture to show in place of initials (a same-origin media URL). */
  avatar?: string;
  /** Each social account as signed in. Left out while accounts are loading, so no preview says "not connected" by mistake. */
  accounts?: Partial<Record<SocialPlatform, AccountIdentity>>;
};

/** The identity one platform's preview is drawn with: the signed-in account where there is one. */
export function identityFor(who: PreviewIdentity, platform: SocialPlatform): PreviewIdentity {
  const a = who.accounts?.[platform];
  if (!a?.connected) return { ...who, avatar: undefined };
  return { ...who, name: a.name || who.name, handle: a.handle || who.handle, avatar: a.avatar };
}

export type PreviewId = Platform | "newsletter";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "P") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase();
}

function pickAsset(assets: Asset[], ...kinds: AssetKind[]): Asset | undefined {
  for (const k of kinds) {
    const of = assets.filter((a) => a.kind === k);
    const a = of.find((x) => x.selected) ?? of[0];
    if (a) return a;
  }
  return undefined;
}

function host(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/** Colours hashtags, mentions and links the way the apps do. */
function Rich({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/(#[\p{L}\p{N}_]+|@[\w.]+|https?:\/\/\S+|\b[\w-]+\.(?:com|net|org|io|dev|ai)\/\S*)/gu);
  return (
    <span className={cx("whitespace-pre-wrap break-words", className)}>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="font-medium text-accent">
            {p}
          </span>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </span>
  );
}

function Avatar({ name, src, size = "size-10", ring }: { name: string; src?: string; size?: string; ring?: boolean }) {
  const [broken, setBroken] = useState(false);
  const inner = src && !broken ? (
    <img src={src} alt="" aria-hidden className={cx("shrink-0 rounded-full bg-panel-3 object-cover", size)} onError={() => setBroken(true)} />
  ) : (
    <span
      className={cx("flex shrink-0 items-center justify-center rounded-full bg-accent font-display font-extrabold text-accent-ink", size)}
      style={{ fontVariationSettings: '"wdth" 80', fontSize: "0.82em" }}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
  if (!ring) return inner;
  return (
    <span
      className="flex shrink-0 rounded-full p-[2px]"
      style={{ background: "conic-gradient(from 200deg, var(--color-hi), var(--color-accent), var(--color-danger), var(--color-hi))" }}
      aria-hidden
    >
      <span className="flex rounded-full bg-panel p-[2px]">{inner}</span>
    </span>
  );
}

/** Body that clamps to a few lines with an inline "...see more" like the feeds do. */
function Clamp({ text, lines, more = "...see more", className, lead }: { text: string; lines: number; more?: string; className?: string; lead?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  const all = text.split("\n");
  let shown = all.slice(0, lines).join("\n");
  if (shown.length > lines * 70) shown = shown.slice(0, lines * 70).replace(/\s+\S*$/, "");
  const clipped = shown.length < text.length;
  return (
    <motion.div layout={!reduce} className={className}>
      {lead}
      <Rich text={open || !clipped ? text : shown} />
      {clipped && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="ml-1 font-medium text-muted hover:text-ink hover:underline"
          aria-expanded={open}
        >
          {open ? "show less" : more}
        </button>
      )}
    </motion.div>
  );
}

function Img({ a, alt, className, ratio }: { a: Asset | undefined; alt: string; className?: string; ratio?: string }) {
  if (!a) return <div className={cx("bg-panel-3", className)} style={{ aspectRatio: ratio ?? "1.91 / 1" }} aria-hidden />;
  return <img src={mediaUrl(a)} alt={alt} draggable={false} className={cx("block w-full bg-panel-3 object-cover", className)} style={{ aspectRatio: ratio ?? `${a.width} / ${a.height}` }} />;
}

function Count({ icon, n, label }: { icon: ReactNode; n?: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] text-muted" aria-label={label}>
      {icon}
      {n && <span className="tabular-nums">{n}</span>}
    </span>
  );
}

const card = "overflow-hidden rounded-[22px] border border-line bg-panel text-ink shadow-card";

// ---------- LinkedIn ----------

function LinkedInPreview({ v, who, assets }: { v: Variant; who: PreviewIdentity; assets: Asset[] }) {
  const img = pickAsset(assets, "linkedin", "og", "banner");
  return (
    <article className={card} aria-label="LinkedIn post preview">
      <header className="flex items-start gap-2.5 px-4 pt-4">
        <Avatar name={who.name} src={who.avatar} size="size-12" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex items-center gap-1 text-[14px] font-semibold">
            {who.name} <span className="font-normal text-muted">· You</span>
          </div>
          <div className="truncate text-[12px] text-muted">{who.headline}</div>
          <div className="mt-0.5 flex items-center gap-1 text-[12px] text-muted">
            Now · <Globe className="size-3" aria-label="Anyone" />
          </div>
        </div>
        <Ellipsis className="size-5 text-muted" aria-hidden />
      </header>
      <Clamp text={v.body} lines={3} className="px-4 pb-3 pt-2.5 text-[14px] leading-[1.45]" />
      <Img a={img} alt="LinkedIn image" />
      <div className="flex items-center justify-between px-4 pt-2 text-[12px] text-muted">
        <span className="flex items-center gap-1.5">
          <span className="flex -space-x-1">
            <span className="flex size-[18px] items-center justify-center rounded-full bg-accent text-accent-ink ring-2 ring-panel">
              <ThumbsUp className="size-2.5" fill="currentColor" />
            </span>
            <span className="flex size-[18px] items-center justify-center rounded-full bg-danger text-accent-ink ring-2 ring-panel">
              <Heart className="size-2.5" fill="currentColor" />
            </span>
            <span className="flex size-[18px] items-center justify-center rounded-full bg-warn text-accent-ink ring-2 ring-panel">
              <Lightbulb className="size-2.5" fill="currentColor" />
            </span>
          </span>
          <span className="tabular-nums">128</span>
        </span>
        <span className="tabular-nums">{v.extras.firstComment ? "1 comment" : "14 comments"} · 6 reposts</span>
      </div>
      <div className="mx-4 mt-2 grid grid-cols-4 border-t border-line py-1">
        {[
          [<ThumbsUp key="i" className="size-4" />, "Like"],
          [<MessageCircle key="i" className="size-4" />, "Comment"],
          [<Repeat2 key="i" className="size-4" />, "Repost"],
          [<Send key="i" className="size-4" />, "Send"],
        ].map(([icon, l]) => (
          <span key={l as string} className="flex items-center justify-center gap-1.5 py-2 text-[12.5px] font-semibold text-muted">
            {icon}
            <span className="hidden sm:inline">{l}</span>
          </span>
        ))}
      </div>
      {v.extras.firstComment && (
        <div className="flex gap-2 border-t border-line px-4 py-3">
          <Avatar name={who.name} src={who.avatar} size="size-8" />
          <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-panel-2 px-3 py-2 text-[13px]">
            <div className="text-[12.5px] font-semibold">
              {who.name} <span className="ml-1 rounded bg-panel-3 px-1 text-[10.5px] font-medium text-muted">Author</span>
            </div>
            <Rich text={v.extras.firstComment} className="text-ink-2" />
          </div>
        </div>
      )}
    </article>
  );
}

// ---------- X ----------

function XPreview({ v, who, assets }: { v: Variant; who: PreviewIdentity; assets: Asset[] }) {
  const img = pickAsset(assets, "x", "og", "banner");
  const thread = v.extras.thread && v.extras.thread.length > 1 ? v.extras.thread : [v.body];
  const show = thread.slice(0, 3);
  return (
    <article className={cx(card, "px-4 pt-4")} aria-label="X post preview">
      {show.map((t, i) => {
        const last = i === show.length - 1;
        return (
          <div key={i} className="flex gap-3">
            <div className="flex flex-col items-center">
              <Avatar name={who.name} src={who.avatar} />
              {!last && <span className="my-1 w-0.5 flex-1 rounded-full bg-line-strong" aria-hidden />}
            </div>
            <div className={cx("min-w-0 flex-1", last ? "pb-1" : "pb-4")}>
              <div className="flex items-center gap-1 text-[14px] leading-tight">
                <span className="truncate font-bold">{who.name}</span>
                <span className="truncate text-muted">@{who.handle} · now</span>
                <Ellipsis className="ml-auto size-4 shrink-0 text-muted" aria-hidden />
              </div>
              <Rich text={t} className="mt-0.5 block text-[14.5px] leading-[1.4]" />
              {i === 0 && img && (
                <div className="mt-2.5 overflow-hidden rounded-2xl border border-line">
                  <Img a={img} alt="X image" ratio="16 / 9" />
                </div>
              )}
              <div className="mt-2 flex items-center justify-between pr-2">
                <Count icon={<MessageCircle className="size-4" />} n={i === 0 ? "12" : undefined} label="Replies" />
                <Count icon={<Repeat2 className="size-4" />} n={i === 0 ? "31" : undefined} label="Reposts" />
                <Count icon={<Heart className="size-4" />} n={i === 0 ? "204" : undefined} label="Likes" />
                <Count icon={<BarChart3 className="size-4" />} n={i === 0 ? "18K" : undefined} label="Views" />
                <span className="flex gap-3 text-muted">
                  <Bookmark className="size-4" aria-hidden />
                  <Share className="size-4" aria-hidden />
                </span>
              </div>
            </div>
          </div>
        );
      })}
      {thread.length > show.length ? (
        <div className="-mx-4 mt-2 border-t border-line px-4 py-3 text-[13.5px] font-medium text-accent">Show {thread.length - show.length} more in this thread</div>
      ) : (
        <div className="h-3" />
      )}
    </article>
  );
}

// ---------- Threads ----------

function ThreadsPreview({ v, who, assets }: { v: Variant; who: PreviewIdentity; assets: Asset[] }) {
  const img = pickAsset(assets, "portrait");
  return (
    <article className={cx(card, "p-4")} aria-label="Threads post preview">
      <div className="flex gap-3">
        <div className="flex flex-col items-center">
          <Avatar name={who.name} src={who.avatar} size="size-9" />
          <span className="my-1.5 w-0.5 flex-1 rounded-full bg-line" aria-hidden />
          <span className="flex -space-x-1.5" aria-hidden>
            <span className="size-4 rounded-full bg-panel-3 ring-2 ring-panel" />
            <span className="size-4 rounded-full bg-line-strong ring-2 ring-panel" />
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[14px]">
            <span className="font-semibold">{who.handle}</span>
            <span className="text-faint">1m</span>
            <Ellipsis className="ml-auto size-4 text-muted" aria-hidden />
          </div>
          <Clamp text={v.body} lines={6} more="more" className="mt-0.5 text-[14.5px] leading-[1.42]" />
          {img && (
            <div className="mt-2.5 w-[62%] overflow-hidden rounded-xl border border-line">
              <Img a={img} alt="Threads image" ratio="4 / 5" />
            </div>
          )}
          <div className="mt-3 flex items-center gap-5 text-ink-2">
            <Count icon={<Heart className="size-[18px]" />} n="48" label="Likes" />
            <Count icon={<MessageCircle className="size-[18px]" />} n="9" label="Replies" />
            <Count icon={<Repeat2 className="size-[18px]" />} n="4" label="Reposts" />
            <Count icon={<Send className="size-[18px]" />} label="Share" />
          </div>
        </div>
      </div>
    </article>
  );
}

// ---------- Instagram ----------

function InstagramPreview({ v, who, assets }: { v: Variant; who: PreviewIdentity; assets: Asset[] }) {
  const reduce = useReducedMotion();
  const slides = assets.filter((a) => a.kind === "carousel").sort((a, b) => a.position - b.position);
  const media = slides.length > 0 ? slides : [pickAsset(assets, "portrait", "background_tall")].filter((a): a is Asset => Boolean(a));
  const [i, setI] = useState(0);
  const [dir, setDir] = useState(1);
  const cur = media[Math.min(i, media.length - 1)];
  const go = (d: number) => {
    const n = Math.max(0, Math.min(media.length - 1, i + d));
    setDir(d);
    setI(n);
  };
  return (
    <article className={card} aria-label="Instagram post preview">
      <header className="flex items-center gap-2.5 px-3 py-2.5">
        <Avatar name={who.name} src={who.avatar} size="size-8" ring />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="text-[13.5px] font-semibold">{who.handle}</div>
          <div className="text-[11.5px] text-muted">Original</div>
        </div>
        <Ellipsis className="size-5 text-ink" aria-hidden />
      </header>
      <div className="relative overflow-hidden bg-panel-3" style={{ aspectRatio: "4 / 5" }}>
        <AnimatePresence initial={false} custom={dir} mode="popLayout">
          {cur && (
            <motion.img
              key={cur.id}
              src={mediaUrl(cur)}
              alt={`Instagram slide ${i + 1} of ${media.length}`}
              draggable={false}
              custom={dir}
              initial={reduce ? { opacity: 0 } : { x: `${dir * 100}%` }}
              animate={reduce ? { opacity: 1 } : { x: 0 }}
              exit={reduce ? { opacity: 0 } : { x: `${dir * -100}%` }}
              transition={{ type: "spring", stiffness: 320, damping: 34 }}
              className="absolute inset-0 size-full object-cover"
            />
          )}
        </AnimatePresence>
        {media.length > 1 && (
          <>
            <span className="absolute right-3 top-3 rounded-full bg-ink/70 px-2 py-0.5 text-[11.5px] font-semibold tabular-nums text-bg">
              {i + 1}/{media.length}
            </span>
            {i > 0 && (
              <button
                type="button"
                onClick={() => go(-1)}
                aria-label="Previous slide"
                className="absolute left-2 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-panel/90 text-ink shadow-card"
              >
                <ChevronLeft className="size-4" />
              </button>
            )}
            {i < media.length - 1 && (
              <button
                type="button"
                onClick={() => go(1)}
                aria-label="Next slide"
                className="absolute right-2 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-panel/90 text-ink shadow-card"
              >
                <ChevronRight className="size-4" />
              </button>
            )}
          </>
        )}
      </div>
      <div className="flex items-center px-3 pt-2.5 text-ink">
        <div className="flex flex-1 items-center gap-4">
          <Heart className="size-6" aria-hidden />
          <MessageCircle className="size-6" aria-hidden />
          <Send className="size-6" aria-hidden />
        </div>
        {media.length > 1 && (
          <div className="flex flex-1 justify-center gap-1" aria-hidden>
            {media.map((m, j) => (
              <motion.span key={m.id} animate={{ scale: j === i ? 1 : 0.75 }} className={cx("size-1.5 rounded-full", j === i ? "bg-accent" : "bg-line-strong")} />
            ))}
          </div>
        )}
        <div className="flex flex-1 justify-end">
          <Bookmark className="size-6" aria-hidden />
        </div>
      </div>
      <div className="px-3 pb-3.5 pt-2 text-[13.5px] leading-[1.4]">
        <div className="font-semibold tabular-nums">214 likes</div>
        <Clamp text={v.body} lines={2} more="more" className="mt-0.5" lead={<span className="mr-1.5 font-semibold">{who.handle}</span>} />
        <div className="mt-1 text-muted">View all 18 comments</div>
        <div className="mt-1 text-[10.5px] uppercase tracking-wide text-faint">Just now</div>
      </div>
    </article>
  );
}

// ---------- Blog ----------

function BlogPreview({ post, who, assets }: { post: PostDetail; who: PreviewIdentity; assets: Asset[] }) {
  const img = pickAsset(assets, "banner", "og", "background_wide");
  return (
    <article className={cx(card, "overflow-hidden")} aria-label="Blog article preview, drawn like your site">
      <div className="flex items-center gap-2 border-b border-line bg-panel-2 px-3 py-2">
        <span className="flex gap-1" aria-hidden>
          <span className="size-2.5 rounded-full bg-line-strong" />
          <span className="size-2.5 rounded-full bg-line-strong" />
          <span className="size-2.5 rounded-full bg-line-strong" />
        </span>
        <span className="mx-auto max-w-[78%] truncate rounded-full bg-panel px-3 py-0.5 text-center font-mono text-[11px] text-muted">
          {host(who.siteUrl)}/articles/{post.slug}
        </span>
      </div>
      <SiteArticle title={post.title} bodyMd={post.bodyMd} bannerUrl={img ? mediaUrl(img) : null} opening />
    </article>
  );
}

// ---------- Newsletter ----------

function NewsletterPreview({ post, who, assets }: { post: PostDetail; who: PreviewIdentity; assets: Asset[] }) {
  const img = pickAsset(assets, "og", "banner", "linkedin");
  return (
    <article className={card} aria-label="Newsletter email preview">
      <div className="border-b border-line px-4 pb-3 pt-3.5">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
          <Mail className="size-3.5" /> Inbox
          <Star className="ml-auto size-4" aria-hidden />
        </div>
        <h3 className="mt-2 text-[17px] font-semibold leading-snug">
          {who.newsletterName}: {post.title || "This week"}
        </h3>
        <div className="mt-2.5 flex items-center gap-2.5">
          <Avatar name={who.newsletterName} size="size-9" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[13px] font-semibold">
              {who.newsletterName} <span className="font-normal text-muted">&lt;{who.newsletterFrom}&gt;</span>
            </div>
            <div className="text-[12px] text-muted">to me · Fri 9:00</div>
          </div>
        </div>
      </div>
      <div className="bg-panel-2 p-4">
        <div className="rounded-xl bg-panel p-4">
          <div className="flex items-end justify-between border-b-2 border-ink pb-1.5">
            <span className="font-display text-[22px] font-black uppercase leading-none tracking-[-0.02em]" style={{ fontVariationSettings: '"wdth" 70' }}>
              {who.newsletterName}
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">Weekly</span>
          </div>
          <p className="mt-3 text-[13.5px] text-ink-2">Hi,</p>
          <div className="mt-3 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">This week on the blog</div>
          <div className="mt-2 overflow-hidden rounded-lg border border-line">
            <Img a={img} alt="Article preview image" ratio="1.91 / 1" />
            <div className="p-3">
              <div className="text-[14.5px] font-semibold leading-snug">{post.title}</div>
              {post.seoDescription && <p className="mt-1 line-clamp-2 text-[12.5px] text-muted">{post.seoDescription}</p>}
              <span className="mt-2.5 inline-flex rounded-full bg-accent px-3 py-1 text-[12px] font-semibold text-accent-ink">Read the article</span>
            </div>
          </div>
          <p className="mt-3 text-[12px] text-faint">{who.name.split(" ")[0]}</p>
        </div>
        <p className="mt-3 text-center text-[11px] text-faint">Unsubscribe · {host(who.siteUrl)}</p>
      </div>
    </article>
  );
}

const ORDER: PreviewId[] = ["linkedin", "x", "threads", "instagram", "blog", "newsletter"];
const LABEL: Record<PreviewId, string> = { linkedin: "LinkedIn", x: "X", threads: "Threads", instagram: "Instagram", blog: "Blog", newsletter: "Newsletter" };
const GLYPH: Record<PreviewId, string> = { linkedin: "in", x: "X", threads: "@", instagram: "IG", blog: "B", newsletter: "NL" };

/** One carousel item per platform that has a variant, plus the newsletter email. */
export function buildPreviewItems(post: PostDetail, who: PreviewIdentity, opts: { newsletter?: boolean } = {}): (CarouselItem & { id: PreviewId })[] {
  const byPlatform = new Map(post.variants.map((v) => [v.platform, v]));
  const out: (CarouselItem & { id: PreviewId })[] = [];
  for (const id of ORDER) {
    if (id === "newsletter") {
      if (opts.newsletter === false || !byPlatform.has("blog")) continue;
      out.push({ id, label: LABEL[id], glyph: GLYPH[id], content: <NewsletterPreview post={post} who={who} assets={post.assets} /> });
      continue;
    }
    const v = byPlatform.get(id);
    if (!v) continue;
    const social = id === "blog" ? undefined : (id as SocialPlatform);
    const w = social ? identityFor(who, social) : who;
    const notConnected = Boolean(social && who.accounts && !who.accounts[social]?.connected);
    const content =
      id === "linkedin" ? (
        <LinkedInPreview v={v} who={w} assets={post.assets} />
      ) : id === "x" ? (
        <XPreview v={v} who={w} assets={post.assets} />
      ) : id === "threads" ? (
        <ThreadsPreview v={v} who={w} assets={post.assets} />
      ) : id === "instagram" ? (
        <InstagramPreview v={v} who={w} assets={post.assets} />
      ) : (
        <BlogPreview post={post} who={who} assets={post.assets} />
      );
    out.push({ id, label: LABEL[id], glyph: GLYPH[id], content, muted: !v.enabled, note: !v.enabled ? "Off for this post" : notConnected ? "Not connected" : undefined });
  }
  return out;
}
