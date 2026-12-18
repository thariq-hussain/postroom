import { useDeferredValue, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { ArrowRight, FileText, Search } from "lucide-react";
import { api } from "../api/client";
import type { PostSummary } from "../api/types";
import {
  Empty,
  ErrorBox,
  Input,
  Loading,
  PageHeader,
  StatusChip,
  cx,
} from "../components/ui";
import { PlatformMark } from "../components/platform";
import { StoppedActions, stopReason } from "../components/StoppedPost";
import { SOFT } from "../components/motion/IKit";
import {
  fmtDateTime,
  fmtNum,
  fmtRelative,
  PLATFORM_LABEL,
} from "../lib/format";
import { fmtRate, nextOut, postTotals } from "../lib/metrics";

/** The filter chips. Each maps to one or more post statuses. */
export const POST_FILTERS = [
  { key: "all", label: "All", statuses: [] as string[] },
  { key: "review", label: "Needs you", statuses: ["in_review"] },
  { key: "working", label: "Being written", statuses: ["drafting", "draft"] },
  { key: "stopped", label: "Stopped", statuses: ["failed"] },
  {
    key: "out",
    label: "Going out",
    statuses: ["approved", "scheduled", "publishing"],
  },
  {
    key: "published",
    label: "Published",
    statuses: ["published", "partially_published"],
  },
  { key: "skipped", label: "Skipped", statuses: ["skipped"] },
] as const;
type FilterKey = (typeof POST_FILTERS)[number]["key"];

function inFilter(p: PostSummary, key: FilterKey): boolean {
  const f = POST_FILTERS.find((x) => x.key === key)!;
  return (
    f.statuses.length === 0 ||
    (f.statuses as readonly string[]).includes(p.status)
  );
}

/** Where a row leads for its status, besides the post itself. */
function nextPlace(p: PostSummary): { to: string; label: string } | null {
  if (["approved", "scheduled", "publishing"].includes(p.status))
    return { to: "/queue", label: "Queue" };
  if (p.status === "published" || p.status === "partially_published")
    return { to: "/published", label: "Results" };
  return null;
}

/** The numbers that matter for a row: results once out, or when it goes out next. */
function RowFacts({ p }: { p: PostSummary }) {
  const t = postTotals(p.publications);
  if (t) {
    return (
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[12.5px] tabular-nums text-muted">
        <span>
          <b className="font-semibold text-ink">{fmtNum(t.views)}</b> views
        </span>
        <span>
          <b className="font-semibold text-ink">{fmtNum(t.engaged)}</b>{" "}
          reactions
        </span>
        {t.rate != null && (
          <span>
            <b className="font-semibold text-ink">{fmtRate(t.rate)}</b> engaged
          </span>
        )}
      </div>
    );
  }
  const next = nextOut(p);
  if (next) {
    return (
      <div className="mt-1.5 text-[12.5px] text-muted">
        Next out{" "}
        <b className="font-semibold tabular-nums text-ink">
          {fmtDateTime(next.runAt)}
        </b>{" "}
        on {PLATFORM_LABEL[next.platform] ?? next.platform}
      </div>
    );
  }
  return null;
}

function Row({ p }: { p: PostSummary }) {
  const place = nextPlace(p);
  return (
    <motion.li layout="position" transition={SOFT} className="py-4">
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <StatusChip status={p.status} />
        <span className="text-[11.5px] tabular-nums text-faint">
          No. {p.id} / {fmtRelative(p.updatedAt)}
        </span>
        {p.platforms.length > 0 && (
          <span className="ml-auto flex gap-1">
            {p.platforms.map((pl) => (
              <PlatformMark key={pl} platform={pl} />
            ))}
          </span>
        )}
      </div>
      <Link to={`/posts/${p.id}`} className="group flex items-start gap-3">
        <span
          className="line-clamp-2 flex-1 font-display text-[21px] font-extrabold leading-[1.02] tracking-[-0.02em] text-ink transition-colors group-hover:text-accent"
          style={{ fontVariationSettings: '"wdth" 80' }}
        >
          {p.title || p.seed || `Post ${p.id}`}
        </span>
        <ArrowRight className="mt-1 size-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-accent" />
      </Link>
      {p.status === "drafting" && p.progress && (
        <div className="mt-1.5 text-[12.5px] text-muted">
          <span className="font-semibold text-accent">
            {p.progress.current ?? "Between steps"}
          </span>
          , step {Math.min(p.progress.done + 1, p.progress.total)} of{" "}
          {p.progress.total}
        </div>
      )}
      {p.status === "failed" && (
        <div className="mt-2 space-y-2">
          <p className="text-[13px] leading-snug text-danger">
            {stopReason(p.error)}
          </p>
          <StoppedActions postId={p.id} error={p.error} />
        </div>
      )}
      <RowFacts p={p} />
      {p.status === "in_review" && (
        <Link
          to={`/posts/${p.id}`}
          className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink transition hover:brightness-110"
        >
          Review and approve <ArrowRight className="size-3.5" />
        </Link>
      )}
      {place && (
        <Link
          to={place.to}
          className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent hover:underline"
        >
          {place.label} <ArrowRight className="size-3" />
        </Link>
      )}
    </motion.li>
  );
}

export default function Posts() {
  const [params, setParams] = useSearchParams();
  const filter = (
    POST_FILTERS.some((f) => f.key === params.get("show"))
      ? params.get("show")
      : "all"
  ) as FilterKey;
  const [text, setText] = useState(params.get("q") ?? "");
  const q = useDeferredValue(text.trim());
  const list = useQuery({
    queryKey: ["posts", "all", q],
    queryFn: () => api.posts({ q: q || undefined, limit: 200 }),
    refetchInterval: (query) =>
      query.state.data?.items.some((p) => p.status === "drafting")
        ? 5000
        : 30_000,
  });
  const items = list.data?.items ?? [];
  const counts = useMemo(
    () =>
      Object.fromEntries(
        POST_FILTERS.map((f) => [
          f.key,
          items.filter((p) => inFilter(p, f.key)).length,
        ]),
      ),
    [items],
  );
  const shown = items.filter((p) => inFilter(p, filter));

  function choose(key: FilterKey) {
    const next = new URLSearchParams(params);
    if (key === "all") next.delete("show");
    else next.set("show", key);
    setParams(next, { replace: true });
  }

  return (
    <div>
      <PageHeader
        kicker="Every post"
        title="Posts"
        subtitle="Everything Postroom has written, newest first. A post that stopped stays here with the reason and Try again."
      />
      <div className="relative mb-4">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-faint" />
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Search titles"
          className="h-12 pl-10 text-[15px]"
          aria-label="Search posts"
        />
      </div>
      <div
        role="tablist"
        aria-label="Show"
        className="-mx-1 mb-2 flex gap-1.5 overflow-x-auto px-1 pb-2 [scrollbar-width:none]"
      >
        {POST_FILTERS.map((f) => {
          const on = filter === f.key;
          const n = counts[f.key] ?? 0;
          if (f.key !== "all" && n === 0 && !on) return null;
          return (
            <button
              key={f.key}
              role="tab"
              type="button"
              aria-selected={on}
              onClick={() => choose(f.key)}
              className={cx(
                "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold transition",
                on
                  ? "border-ink bg-ink text-bg"
                  : "border-line-strong text-ink hover:border-ink",
                f.key === "stopped" && !on && "border-danger/40 text-danger",
              )}
            >
              {f.label}
              <span
                className={cx("tabular-nums", on ? "text-bg/70" : "text-muted")}
              >
                {n}
              </span>
            </button>
          );
        })}
      </div>
      {list.isLoading ? (
        <Loading label="Loading posts" />
      ) : list.error ? (
        <ErrorBox error={list.error} onRetry={() => void list.refetch()} />
      ) : shown.length === 0 ? (
        <Empty
          icon={<FileText className="size-5" />}
          title={q ? "No post matches" : "Nothing here yet"}
        >
          {q
            ? "Try other words, or show all posts."
            : "Pick a story on Today, or write about something of your own."}
        </Empty>
      ) : (
        <ul className="divide-y divide-line border-b border-line">
          {shown.map((p) => (
            <Row key={p.id} p={p} />
          ))}
        </ul>
      )}
    </div>
  );
}
