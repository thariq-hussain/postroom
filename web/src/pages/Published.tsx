import { useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
} from "motion/react";
import { BarChart3, ChevronDown, ExternalLink } from "lucide-react";
import { api, mediaUrl } from "../api/client";
import type {
  Analytics,
  Asset,
  PlatformStats,
  PostSummary,
  PubSummary,
  TopPost,
} from "../api/types";
import {
  Empty,
  ErrorBox,
  Loading,
  PageHeader,
  Spinner,
  StatusChip,
  Tabs,
  cx,
} from "../components/ui";
import { BarChart, LineChart } from "../components/Charts";
import { PlatformMark } from "../components/platform";
import { ManageLiveButton } from "../components/LivePostSheet";
import { PerformanceSheet } from "../components/PerformanceSheet";
import { CountUp } from "../components/motion/CountUp";
import {
  CAPS,
  DISPLAY,
  Rise,
  SOFT,
  SPRING,
  SectionHead,
  wdth,
} from "../components/motion/IKit";
import { fmtDate, fmtNum, platformLabel } from "../lib/format";
import { showDryRunTag } from "../lib/publications";
import { comparePeriods, fmtChange, fmtRate } from "../lib/metrics";

export function platformStats(a: Analytics | undefined): PlatformStats[] {
  return a?.byPlatform ?? [];
}

function shortDay(d: string): string {
  const x = new Date(`${d.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(x.getTime())
    ? d
    : x.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** fmtNum for counting numbers: rounds the in-between values CountUp passes. */
const fmtInt = (v: number) => fmtNum(Math.round(v));

const PUB_DOT: Record<string, string> = {
  published: "bg-ok",
  failed: "bg-danger",
  unknown: "bg-warn",
  pending: "bg-accent",
  publishing: "bg-warn",
  deleted: "bg-faint",
};

function pickCover(assets: Asset[] | undefined): Asset | undefined {
  if (!assets?.length) return undefined;
  const order = ["banner", "og", "linkedin", "background_wide", "x"];
  for (const k of order) {
    const hit =
      assets.find((a) => a.kind === k && a.selected) ??
      assets.find((a) => a.kind === k);
    if (hit) return hit;
  }
  return undefined;
}

/** A typographic printing plate for posts without an image: big condensed title over a halftone screen. */
function Plate({ post, big }: { post: PostSummary; big?: boolean }) {
  const v = post.id % 3;
  const field =
    v === 0
      ? "bg-ink text-bg"
      : v === 1
        ? "bg-accent text-accent-ink"
        : "bg-hi text-hi-ink";
  const dots =
    v === 0
      ? "var(--color-accent)"
      : v === 1
        ? "var(--color-accent-deep)"
        : "var(--color-ink)";
  return (
    <div
      className={cx(
        "relative flex h-full w-full flex-col justify-between overflow-hidden p-4 sm:p-5",
        field,
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-45"
        style={{
          backgroundImage: `radial-gradient(${dots} 1.1px, transparent 1.6px)`,
          backgroundSize: "7px 7px",
          maskImage: "linear-gradient(115deg, transparent 30%, black 95%)",
          WebkitMaskImage:
            "linear-gradient(115deg, transparent 30%, black 95%)",
        }}
      />
      <div className="relative flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.18em] opacity-80">
        <span>
          {post.tags?.[0] ?? (post.kind === "article" ? "Article" : "Social")}
        </span>
        <span className="tabular-nums">No. {post.id}</span>
      </div>
      <div
        className={cx(
          "relative line-clamp-4 font-display font-black uppercase leading-[0.88] tracking-[-0.02em]",
          big ? "text-[2.6rem] sm:text-[3.4rem]" : "text-[1.7rem]",
        )}
        style={wdth(64)}
      >
        {post.title || `Post ${post.id}`}
      </div>
    </div>
  );
}

function Cover({
  post,
  asset,
  big,
}: {
  post: PostSummary;
  asset?: Asset;
  big?: boolean;
}) {
  const reduce = useReducedMotion();
  return (
    <div
      className={cx(
        "relative overflow-hidden bg-panel-3",
        big
          ? "aspect-[4/3] md:aspect-auto md:h-full md:min-h-[360px]"
          : "aspect-[16/10]",
      )}
    >
      {asset ? (
        <motion.img
          src={mediaUrl(asset)}
          alt=""
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
          initial={{ opacity: 0, scale: reduce ? 1 : 1.08 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.6, ease: [0.2, 0.7, 0.2, 1] }}
        />
      ) : (
        <motion.div
          className="absolute inset-0 transition-transform duration-500 group-hover:scale-[1.03]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
        >
          <Plate post={post} big={big} />
        </motion.div>
      )}
    </div>
  );
}

function ResultPills({ pubs }: { pubs: PubSummary[] }) {
  const platforms = [...new Map(pubs.map((p) => [p.platform, p])).values()];
  return (
    <div className="flex flex-wrap gap-1.5">
      {platforms.map((p, i) => (
        <motion.span
          key={p.id}
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ ...SPRING, delay: 0.1 + i * 0.04 }}
          title={`${platformLabel(p.platform)}: ${p.status.replace(/_/g, " ")}${showDryRunTag(p) ? " (dry run)" : ""}`}
          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel-2 py-0.5 pl-0.5 pr-2 text-[12px] text-ink-2"
        >
          <PlatformMark platform={p.platform} className="size-5 text-[9.5px]" />
          <span
            className={cx(
              "size-1.5 rounded-full",
              PUB_DOT[p.status] ?? "bg-line-strong",
              showDryRunTag(p) && "ring-2 ring-ok/30",
            )}
            aria-hidden
          />
          {p.metrics?.impressions != null ? (
            <CountUp
              value={p.metrics.impressions}
              format={fmtInt}
              className="tabular-nums"
            />
          ) : (
            <span className="text-muted">
              {p.status === "deleted"
                ? "deleted"
                : showDryRunTag(p)
                  ? "dry"
                  : p.status === "published"
                    ? "live"
                    : p.status}
            </span>
          )}
        </motion.span>
      ))}
    </div>
  );
}

function PubLinks({ pubs }: { pubs: PubSummary[] }) {
  if (pubs.length === 0)
    return (
      <span className="text-[12px] text-muted">No publications recorded.</span>
    );
  return (
    <ul className="divide-y divide-line">
      {pubs.map((p) => (
        <li
          key={p.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
        >
          <PlatformMark platform={p.platform} />
          {p.url && p.status !== "deleted" ? (
            <a
              href={p.url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 text-[13.5px] font-medium text-ink hover:text-accent"
            >
              {platformLabel(p.platform)} <ExternalLink className="size-3" />
            </a>
          ) : (
            <span className="text-[13.5px] text-ink-2">
              {platformLabel(p.platform)}
            </span>
          )}
          {p.status !== "published" && <StatusChip status={p.status} />}
          {showDryRunTag(p) && <StatusChip status="dry_run" />}
          {p.editedAt && p.status === "published" && (
            <StatusChip status="edited" />
          )}
          {p.metrics && p.status !== "deleted" && (
            <span className="ml-auto flex gap-3 text-[12px] text-muted">
              {(
                [
                  ["views", p.metrics.impressions],
                  ["likes", p.metrics.likes],
                  ["comments", p.metrics.comments],
                ] as const
              ).map(([l, v]) => (
                <span key={l}>
                  <CountUp
                    value={v ?? 0}
                    format={fmtInt}
                    className="font-semibold tabular-nums text-ink"
                  />{" "}
                  {l}
                </span>
              ))}
            </span>
          )}
          <ManageLiveButton
            pub={p}
            className={p.metrics && p.status !== "deleted" ? "" : "ml-auto"}
          />
        </li>
      ))}
    </ul>
  );
}

function ArchiveCard({
  post,
  top,
  lead,
  i,
}: {
  post: PostSummary;
  top?: TopPost;
  lead?: boolean;
  i: number;
}) {
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const seen = useInView(ref, { once: true, margin: "200px 0px" });
  const reduce = useReducedMotion();
  const detail = useQuery({
    queryKey: ["post", post.id],
    queryFn: () => api.post(post.id),
    enabled: seen || open,
    staleTime: 5 * 60_000,
  });
  const pubs = post.publications ?? detail.data?.publications;
  const cover = pickCover(detail.data?.assets);

  return (
    <motion.article
      ref={ref}
      layout={!reduce}
      initial={{ opacity: 0, y: reduce ? 0 : 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...SOFT, delay: Math.min(i, 10) * 0.03 }}
      className={cx(
        "group overflow-hidden rounded-[28px] border border-line bg-panel",
        lead &&
          "sm:col-span-2 lg:col-span-3 md:grid md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]",
      )}
    >
      <button
        type="button"
        onClick={() => setStats(true)}
        aria-label={`Views and engagement for ${post.title || `post ${post.id}`}`}
        className="block w-full text-left md:h-full"
      >
        <Cover post={post} asset={cover} big={lead} />
      </button>
      <div className={cx("flex flex-col p-4 sm:p-5", lead && "md:p-7")}>
        <div className="flex items-center gap-2">
          <span className={CAPS}>{fmtDate(post.updatedAt)}</span>
          {post.status !== "published" && <StatusChip status={post.status} />}
          <span aria-hidden className="h-px flex-1 bg-line" />
          {lead && (
            <span className="rounded-full bg-hi px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-hi-ink">
              Latest
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setStats(true)}
          className={cx(
            DISPLAY,
            "mt-2.5 block text-left text-ink hover:text-accent",
            lead
              ? "text-[2rem] sm:text-[2.75rem]"
              : "line-clamp-3 text-[1.5rem]",
          )}
          style={wdth(lead ? 78 : 82)}
        >
          {post.title || `Post #${post.id}`}
        </button>
        {lead && post.seoDescription && (
          <p className="mt-3 line-clamp-3 max-w-prose text-[14.5px] leading-relaxed text-ink-2">
            {post.seoDescription}
          </p>
        )}

        <div className="mt-auto pt-4">
          {top && (
            <div className="mb-3 flex items-baseline gap-2">
              <CountUp
                value={top.impressions ?? 0}
                format={fmtInt}
                className={cx(
                  DISPLAY,
                  "tabular-nums text-ink",
                  lead ? "text-5xl" : "text-3xl",
                )}
              />
              <span className={CAPS}>views</span>
            </div>
          )}
          {pubs ? (
            <ResultPills pubs={pubs} />
          ) : detail.isError ? null : (
            <div className="h-6" />
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => setStats(true)}
              className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent hover:text-ink"
            >
              <BarChart3 className="size-3.5" /> Views and engagement
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-muted hover:text-ink"
            >
              Links
              <motion.span
                animate={{ rotate: open ? 180 : 0 }}
                transition={SPRING}
                className="flex"
              >
                <ChevronDown className="size-3.5" />
              </motion.span>
            </motion.button>
          </div>
        </div>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={SOFT}
              className="overflow-hidden"
            >
              <div className="mt-2 border-t border-line pt-1">
                {pubs ? (
                  <PubLinks pubs={pubs} />
                ) : detail.isError ? (
                  <ErrorBox error={detail.error} />
                ) : (
                  <Spinner />
                )}
                <Link
                  to={`/posts/${post.id}`}
                  className="mt-2 inline-block text-[12.5px] text-muted hover:text-ink"
                >
                  Open in workspace
                </Link>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <PerformanceSheet
        postId={post.id}
        title={post.title || `Post #${post.id}`}
        open={stats}
        onClose={() => setStats(false)}
      />
    </motion.article>
  );
}

function TopList({ top }: { top: TopPost[] }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const opened = top.find((t) => t.postId === openId);
  return (
    <>
      <ol className="divide-y divide-line border-y border-line">
        {top.map((t, i) => (
          <Rise
            key={t.postId}
            as="li"
            i={i}
            className="grid grid-cols-[3.2rem_minmax(0,1fr)_auto] items-center gap-3 py-3 md:grid-cols-[4rem_minmax(0,1fr)_repeat(4,5.5rem)]"
          >
            <span
              className={cx(
                DISPLAY,
                "text-[2.4rem] tabular-nums md:text-5xl",
                i === 0 ? "text-accent" : "text-faint",
              )}
              style={wdth(70)}
            >
              {String(i + 1).padStart(2, "0")}
            </span>
            <button
              type="button"
              onClick={() => setOpenId(t.postId)}
              className="line-clamp-2 text-left text-[15px] font-medium leading-snug text-ink hover:text-accent"
            >
              {t.title}
            </button>
            {(
              [
                ["Views", t.impressions],
                ["Likes", t.likes],
                ["Comments", t.comments],
                ["Clicks", t.clicks],
              ] as const
            ).map(([l, v], j) => (
              <div
                key={l}
                className={cx("text-right", j > 0 && "hidden md:block")}
              >
                <CountUp
                  value={v ?? 0}
                  format={fmtInt}
                  className="text-[17px] font-semibold tabular-nums text-ink"
                />
                <div className="text-[10.5px] uppercase tracking-[0.12em] text-faint">
                  {l}
                </div>
              </div>
            ))}
          </Rise>
        ))}
      </ol>
      {opened && (
        <PerformanceSheet
          postId={opened.postId}
          title={opened.title}
          open
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}

/** Two or three plain lines on what's working, and the next step that follows from it. */
function Working({ stats, top }: { stats: PlatformStats[]; top: TopPost[] }) {
  const total = stats.reduce((a, s) => a + (s.impressions ?? 0), 0);
  if (total === 0) return null;
  const lines: string[] = [];
  const lead = [...stats].sort(
    (a, b) => (b.impressions ?? 0) - (a.impressions ?? 0),
  )[0];
  if (lead && lead.impressions)
    lines.push(
      `${platformLabel(lead.platform)} brings ${Math.round((lead.impressions / total) * 100)}% of your views.`,
    );
  const rated = stats
    .filter((s) => (s.impressions ?? 0) >= 200)
    .map((s) => ({
      s,
      rate:
        ((s.likes ?? 0) + (s.comments ?? 0) + (s.reposts ?? 0)) /
        (s.impressions ?? 1),
    }))
    .sort((a, b) => b.rate - a.rate);
  const best = rated[0];
  if (best && best.s.platform !== lead?.platform)
    lines.push(
      `${platformLabel(best.s.platform)} gets the most reactions for each view, ${fmtRate(best.rate)}.`,
    );
  const first = top[0];
  if (first)
    lines.push(
      `"${first.title}" did best, with ${fmtNum(first.impressions)} views.`,
    );
  return (
    <Rise
      i={1}
      className="rounded-[28px] border border-line bg-panel p-4 sm:p-5"
    >
      <SectionHead>What's working</SectionHead>
      <ul className="mt-2 space-y-1.5 text-[14px] leading-snug text-ink">
        {lines.map((l) => (
          <li key={l} className="flex gap-2">
            <span
              aria-hidden
              className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent"
            />
            {l}
          </li>
        ))}
      </ul>
      {first && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            to={`/?write=${encodeURIComponent(`A follow-up to "${first.title}": `)}`}
            className="inline-flex h-9 items-center rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink transition hover:brightness-110"
          >
            Write a follow-up
          </Link>
          <Link
            to={`/posts/${first.postId}`}
            className="inline-flex h-9 items-center rounded-full border border-line-strong px-4 text-[13px] font-semibold text-ink hover:border-ink"
          >
            Open the top post
          </Link>
        </div>
      )}
    </Rise>
  );
}

export function PublishedPage() {
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const analytics = useQuery({
    queryKey: ["analytics", days],
    queryFn: () => api.analytics(Number(days)),
  });
  // Twice the window, to compare with the period before.
  const before = useQuery({
    queryKey: ["analytics", String(Number(days) * 2)],
    queryFn: () => api.analytics(Number(days) * 2),
  });
  const posts = useQuery({
    queryKey: ["posts", "published"],
    queryFn: async () => {
      const [a, b] = await Promise.all([
        api.posts({ status: "published", limit: 100 }),
        api.posts({ status: "partially_published", limit: 50 }),
      ]);
      const seen = new Set<number>();
      return [...a.items, ...b.items]
        .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
        .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
    },
  });

  const stats = platformStats(analytics.data);
  const series = analytics.data?.series ?? [];
  const topById = new Map(
    (analytics.data?.topPosts ?? []).map((t) => [t.postId, t]),
  );
  const cmp = before.data
    ? comparePeriods(before.data.series, Number(days))
    : null;
  const totals = stats.reduce(
    (acc, s) => ({
      impressions: acc.impressions + (s.impressions ?? 0),
      likes: acc.likes + (s.likes ?? 0),
      comments: acc.comments + (s.comments ?? 0),
      clicks: acc.clicks + (s.clicks ?? 0),
    }),
    { impressions: 0, likes: 0, comments: 0, clicks: 0 },
  );

  return (
    <>
      <PageHeader
        title="Published"
        subtitle="Everything that went out, with links and how it did. Metrics are pulled at +2 hours, +24 hours and +7 days where the platform allows."
        actions={
          <Tabs
            value={days}
            onChange={setDays}
            tabs={[
              { value: "7", label: "7 days" },
              { value: "30", label: "30 days" },
              { value: "90", label: "90 days" },
            ]}
          />
        }
      />
      {analytics.isError && (
        <ErrorBox error={analytics.error} onRetry={() => analytics.refetch()} />
      )}
      {analytics.isPending && <Loading label="Loading analytics" />}
      {analytics.data && (
        <div className="mb-12 space-y-10">
          <Rise className="grid grid-cols-2 gap-y-6 border-y-2 border-ink py-5 md:grid-cols-[1.6fr_1fr_1fr_1fr]">
            {(
              [
                {
                  l: "Views",
                  v: totals.impressions,
                  note: cmp ? fmtChange(cmp.viewsChange) : "",
                },
                {
                  l: "Engaged",
                  v: null,
                  text: fmtRate(cmp?.current.rate) || "0%",
                  note:
                    cmp?.previous.rate != null
                      ? `was ${fmtRate(cmp.previous.rate)}`
                      : "of views",
                },
                {
                  l: "Reactions",
                  v: totals.likes + totals.comments,
                  note: "likes and comments",
                },
                {
                  l: "Link clicks",
                  v: totals.clicks,
                  note:
                    totals.impressions > 0
                      ? `${fmtRate(totals.clicks / totals.impressions)} of views`
                      : "",
                },
              ] as {
                l: string;
                v: number | null;
                text?: string;
                note: string;
              }[]
            ).map(({ l, v, text, note }, i) => (
              <div
                key={l}
                className={cx(
                  "min-w-0 px-1 md:px-5",
                  i > 0 && "md:border-l md:border-line",
                  i === 0 && "col-span-2 md:col-span-1 md:pl-0",
                )}
              >
                <div className={CAPS}>{l}</div>
                {v == null ? (
                  <span
                    className={cx(
                      DISPLAY,
                      "mt-1 block tabular-nums text-ink text-4xl sm:text-5xl",
                    )}
                  >
                    {text}
                  </span>
                ) : (
                  <CountUp
                    value={v}
                    format={fmtInt}
                    className={cx(
                      DISPLAY,
                      "mt-1 block tabular-nums text-ink",
                      i === 0 ? "text-7xl sm:text-8xl" : "text-4xl sm:text-5xl",
                    )}
                  />
                )}
                {note && (
                  <div
                    className={cx(
                      "mt-1 text-[12px] font-semibold",
                      i === 0 && note.startsWith("up")
                        ? "text-ok"
                        : i === 0 && note.startsWith("down")
                          ? "text-danger"
                          : "text-muted",
                    )}
                  >
                    {note}
                    {i === 0 && note !== "" && (
                      <span className="font-normal text-faint">
                        {" "}
                        on the {days} days before
                      </span>
                    )}
                  </div>
                )}
                <span className="sr-only">over the last {days} days</span>
              </div>
            ))}
          </Rise>

          <Working stats={stats} top={analytics.data.topPosts ?? []} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Rise
              i={1}
              className="rounded-[28px] border border-line bg-panel p-4 sm:p-5"
            >
              <SectionHead>Views over time</SectionHead>
              <div className="mt-4">
                {series.length === 0 ? (
                  <Empty title="No metrics yet">
                    Charts fill in once published posts have metrics pulled.
                  </Empty>
                ) : (
                  <LineChart
                    labels={series.map((s) => shortDay(s.date))}
                    series={[
                      {
                        name: "Views",
                        values: series.map((s) => s.impressions ?? 0),
                        color: "var(--color-accent)",
                      },
                    ]}
                    format={fmtNum}
                  />
                )}
              </div>
            </Rise>
            <Rise
              i={2}
              className="rounded-[28px] border border-line bg-panel p-4 sm:p-5"
            >
              <SectionHead>Views by platform</SectionHead>
              <div className="mt-4">
                {stats.length === 0 ? (
                  <Empty title="No platform data">
                    Shows once something is published.
                  </Empty>
                ) : (
                  <BarChart
                    data={stats.map((s) => ({
                      label: platformLabel(s.platform),
                      value: s.impressions ?? 0,
                    }))}
                    format={fmtNum}
                  />
                )}
              </div>
            </Rise>
          </div>

          {(analytics.data.topPosts ?? []).length > 0 && (
            <section>
              <SectionHead
                right={
                  <span className="text-[12px] text-faint">
                    by total views across platforms
                  </span>
                }
              >
                Top posts
              </SectionHead>
              <div className="mt-3">
                <TopList top={analytics.data.topPosts} />
              </div>
            </section>
          )}
        </div>
      )}

      <section>
        <SectionHead
          right={
            posts.data && (
              <span className="text-[12px] tabular-nums text-faint">
                {posts.data.length} posts
              </span>
            )
          }
        >
          The archive
        </SectionHead>
        <div className="mt-4">
          {posts.isPending && <Spinner />}
          {posts.isError && (
            <ErrorBox error={posts.error} onRetry={() => posts.refetch()} />
          )}
          {posts.data && posts.data.length === 0 && (
            <div className="rounded-[28px] border border-dashed border-line-strong">
              <Empty title="Nothing published yet">
                After you approve a post and its time comes, it lands here with
                a link for each platform.
              </Empty>
            </div>
          )}
          {posts.data && posts.data.length > 0 && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {posts.data.map((p, i) => (
                <ArchiveCard
                  key={p.id}
                  post={p}
                  top={topById.get(p.id)}
                  lead={i === 0}
                  i={i}
                />
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
