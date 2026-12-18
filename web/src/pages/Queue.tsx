import { PausedNote } from "../components/PausedNote";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { ArrowRight, CalendarClock, CalendarX2, CircleCheck, CircleHelp, ExternalLink, RefreshCw, RotateCcw, TriangleExclamationPoint, X } from "lucide-react";
import { api } from "../api/client";
import type { PubSummary } from "../api/types";
import { Button, Callout, Empty, ErrorBox, Input, Loading, PageHeader, StatusChip, Tabs, cx } from "../components/ui";
import { PlatformMark } from "../components/platform";
import { BottomSheet } from "../components/motion/BottomSheet";
import { CountUp } from "../components/motion/CountUp";
import { PullToRefresh } from "../components/motion/PullToRefresh";
import { SwipeRow, type SwipeAction } from "../components/motion/SwipeRow";
import { CAPS, DISPLAY, Hi, Rise, SOFT, wdth } from "../components/motion/IKit";
import { useAction } from "../lib/hooks";
import { useTwoPane } from "../lib/layout";
import { PostPeek } from "../components/PostPeek";
import { PubProgress } from "../components/PubProgress";
import { buzz } from "../lib/haptics";
import { approveAgainHref, needsReapproval, showDryRunTag } from "../lib/publications";
import { localDayKey, fmtDateTime, fmtDayHeading, fmtTime, fromLocalInput, platformLabel, toLocalInput, tzLabel } from "../lib/format";

function when(p: PubSummary): string | null {
  return p.publishedAt ?? p.runAt ?? p.createdAt;
}

/** A failed or unknown row whose platform was sent, or is set to go, on a newer try of the same post. */
function supersededIds(items: PubSummary[]): Set<number> {
  const out = new Set<number>();
  for (const p of items) {
    if (p.status !== "failed" && p.status !== "unknown") continue;
    if (items.some((q) => q.postId === p.postId && q.platform === p.platform && q.id > p.id && ["published", "pending", "publishing"].includes(q.status))) out.add(p.id);
  }
  return out;
}

/** Rows the user can take off the queue: failed (cancelled ones too) and unknown. Nothing on the platform changes. */
function clearable(p: PubSummary): boolean {
  return p.status === "failed" || p.status === "unknown";
}

/** "Tomorrow, Wednesday 16 December" becomes big "Tomorrow" and small "Wednesday 16 December". */
function splitHeading(dayKey: string): { big: string; small: string } {
  const h = fmtDayHeading(dayKey);
  const comma = h.indexOf(", ");
  if (comma > 0) return { big: h.slice(0, comma), small: h.slice(comma + 2) };
  const sp = h.indexOf(" ");
  return sp > 0 ? { big: h.slice(0, sp), small: h.slice(sp + 1) } : { big: h, small: "" };
}

function countdown(iso: string | null | undefined, now: number): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - now;
  if (ms <= 60_000) return "any minute";
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.round(h / 24)} days`;
}

function useNow(ms = 30_000): number {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setN(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return n;
}

const DOT: Record<string, string> = {
  pending: "border-2 border-accent bg-panel",
  publishing: "bg-warn",
  published: "bg-ok",
  failed: "bg-danger",
  unknown: "bg-warn",
};

function StatusDot({ p }: { p: PubSummary }) {
  const reduce = useReducedMotion();
  const pulse = (p.status === "publishing" || p.status === "unknown") && !reduce;
  return (
    <span className="relative flex size-3.5 items-center justify-center" aria-hidden>
      {pulse && (
        <motion.span
          className={cx("absolute inset-0 rounded-full", DOT[p.status])}
          animate={{ scale: [1, 2.2], opacity: [0.6, 0] }}
          transition={{ duration: 1.4, repeat: Infinity, ease: "easeOut" }}
        />
      )}
      <span className={cx("relative size-3 rounded-full", DOT[p.status] ?? "bg-line-strong", showDryRunTag(p) && p.status === "published" && "border-2 border-ok bg-panel")} />
    </span>
  );
}

function RowBody({
  p,
  now,
  superseded,
  onRetry,
  onUnknown,
  onClear,
  retrying,
  clearing,
  onSelect,
  selected,
}: {
  p: PubSummary;
  now: number;
  /** Sent, or set to go, on a newer try: nothing to retry. */
  superseded: boolean;
  onRetry: () => void;
  onUnknown: () => void;
  onClear: () => void;
  retrying: boolean;
  clearing: boolean;
  /** Two-pane mode: show the post beside the list instead of opening it. */
  onSelect?: () => void;
  selected?: boolean;
}) {
  return (
    <div className={cx("relative flex gap-3 py-3.5 pl-3 pr-1 transition-colors sm:pl-5", selected && "bg-hi/25")}>
      <div className="w-[4.9rem] shrink-0 pt-0.5 text-right">
        <RowClock t={fmtTime(when(p))} />
        <div className="mt-1 truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-faint">{platformLabel(p.platform)}</div>
      </div>
      <div className="relative flex w-4 shrink-0 justify-center">
        <span aria-hidden className="absolute -bottom-4 -top-4 w-px bg-line" />
        <span className="relative mt-2">
          <StatusDot p={p} />
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <PlatformMark platform={p.platform} className="mt-0.5" />
          <Link
            to={`/posts/${p.postId}`}
            aria-current={selected ? "true" : undefined}
            onClick={(e) => {
              if (!onSelect) return;
              e.preventDefault();
              onSelect();
            }}
            className="line-clamp-2 min-w-0 text-[15px] font-medium leading-snug text-ink hover:text-accent"
          >
            {p.postTitle || `Post #${p.postId}`}
          </Link>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
          <StatusChip status={p.cancelled ? "cancelled" : p.status} />
          {showDryRunTag(p) && <StatusChip status="dry_run" />}
          {p.attempts > 1 && <span>{p.attempts} attempts</span>}
          {p.url && (
            <a href={p.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 rounded-full px-1.5 text-[12.5px] font-medium text-accent hover:underline">
              <ExternalLink className="size-3.5" /> Open
            </a>
          )}
        </div>
        {p.cancelled ? (
          <p className="mt-1.5 text-[12.5px] leading-snug text-muted">The approval was taken back before this ran, so nothing was sent.</p>
        ) : superseded ? (
          <p className="mt-1.5 text-[12.5px] leading-snug text-muted">This try did not go out, but a newer try of this post did or is scheduled, so nothing is needed here.</p>
        ) : needsReapproval(p) ? (
          <p className="mt-1.5 text-[12.5px] leading-snug text-danger">This post changed after it was approved, so nothing was sent. Approve it again to publish it.</p>
        ) : (
          p.error && <p className={cx("mt-1.5 text-[12.5px] leading-snug", p.status === "unknown" ? "text-warn" : "text-danger")}>{p.error}</p>
        )}
        <PubProgress p={p} now={now} defaultOpen={p.status === "publishing"} />
        {p.error && !p.cancelled && !superseded && /token|expired|session|auth|login|unauthor|permission|reconnect/i.test(p.error) && (
          <Link to="/accounts" className="mt-1 inline-block text-[12.5px] font-semibold text-accent hover:underline">
            Reconnect in Accounts
          </Link>
        )}
        {clearable(p) && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {p.status === "failed" && !p.cancelled && !superseded &&
              (needsReapproval(p) ? (
                <Link
                  to={approveAgainHref(p.postId)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-[12.5px] font-semibold text-bg hover:opacity-90"
                >
                  <RotateCcw className="size-3.5" /> Approve again
                </Link>
              ) : (
                <Button size="sm" variant="secondary" loading={retrying} icon={<RefreshCw className="size-3.5" />} onClick={onRetry}>
                  Retry
                </Button>
              ))}
            {p.status === "unknown" && (
              <Button size="sm" variant="danger" icon={<CircleHelp className="size-3.5" />} onClick={onUnknown}>
                Check first
              </Button>
            )}
            <Button size="sm" variant="ghost" loading={clearing} icon={<X className="size-3.5" />} onClick={onClear}>
              Clear
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** "9:30 AM" set large with a small AM/PM, so the 12-hour time fits the row's time column. */
function RowClock({ t }: { t: string }) {
  const [clock, ap] = t ? t.split(" ") : ["--:--", ""];
  return (
    <div className={cx(DISPLAY, "whitespace-nowrap text-[22px] tabular-nums text-ink")} style={wdth(80)}>
      {clock}
      {ap && <span className="ml-0.5 text-[11px] font-semibold tracking-normal">{ap}</span>}
    </div>
  );
}

function NextUp({ p, count, platforms, days }: { p: PubSummary; count: number; platforms: number; days: number }) {
  const now = useNow();
  return (
    <Rise className="mb-8 grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="relative overflow-hidden rounded-[28px] bg-accent px-5 pb-5 pt-4 text-accent-ink sm:px-7 sm:pb-6 sm:pt-5">
        <div aria-hidden className="pointer-events-none absolute -right-6 -top-10 font-display text-[11rem] font-black leading-none opacity-10" style={wdth(62)}>
          {fmtTime(p.runAt).split(":")[0]}
        </div>
        <div className="text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">Next out</div>
        <div className={cx(DISPLAY, "mt-2 text-5xl uppercase sm:text-6xl")} style={wdth(70)}>
          in {countdown(p.runAt, now)}
        </div>
        <Link to={`/posts/${p.postId}`} className="mt-3 line-clamp-2 block max-w-xl text-[16px] font-medium leading-snug hover:underline">
          {p.postTitle || `Post #${p.postId}`}
        </Link>
        <div className="mt-3 flex items-center gap-2 text-[13px]">
          <span className="rounded-full bg-accent-ink px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.12em] text-accent">{platformLabel(p.platform)}</span>
          <span className="opacity-90">{fmtDateTime(p.runAt)}</span>
        </div>
      </div>
      <div className="flex flex-row items-end justify-between gap-4 rounded-[28px] border border-line bg-panel px-5 py-4 md:flex-col md:items-start md:justify-end">
        <div>
          <div className={cx(DISPLAY, "text-6xl tabular-nums text-ink sm:text-7xl")} style={wdth(75)}>
            <CountUp value={count} />
          </div>
          <div className={cx(CAPS, "mt-1")}>scheduled</div>
        </div>
        <div className="text-right text-[13px] leading-snug text-ink-2 md:text-left">
          across {platforms} {platforms === 1 ? "platform" : "platforms"}
          <br />
          over {days} {days === 1 ? "day" : "days"}
        </div>
      </div>
    </Rise>
  );
}

export function QueuePage() {
  // Every 5 seconds while something is being sent or is about to be, so the steps show as they happen.
  const q = useQuery({
    queryKey: ["queue"],
    queryFn: api.queue,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      const soon = Date.now() + 2 * 60_000;
      return items.some((p) => p.status === "publishing" || (p.status === "pending" && p.runAt && new Date(p.runAt).getTime() <= soon)) ? 5_000 : 30_000;
    },
  });
  const [bulkClear, setBulkClear] = useState(false);
  const [view, setView] = useState<"upcoming" | "recent">("upcoming");
  const [resched, setResched] = useState<PubSummary | null>(null);
  const [newTime, setNewTime] = useState("");
  const [unknown, setUnknown] = useState<PubSummary | null>(null);
  const [checked, setChecked] = useState(false);
  const [liveUrl, setLiveUrl] = useState("");
  const [unschedule, setUnschedule] = useState<PubSummary | null>(null);
  const reduce = useReducedMotion();
  const twoPane = useTwoPane();
  const [picked, setPicked] = useState<number | null>(null);
  const navigate = useNavigate();

  const retry = useAction((a: { id: number; confirm: boolean }) => api.retryPublication(a.id, a.confirm), {
    success: "Queued to try again.",
    invalidate: [["queue"], ["dashboard"]],
    onSuccess: () => {
      setUnknown(null);
      setChecked(false);
    },
  });
  const reschedule = useAction((a: { p: PubSummary; at: string }) => api.reschedulePublication(a.p.id, a.at), {
    success: (_r, a) => `${platformLabel(a.p.platform)} moved to ${fmtDateTime(a.at)}.`,
    invalidate: [["queue"], ["dashboard"], ["post", resched?.postId]],
    onSuccess: () => setResched(null),
  });
  const markLive = useAction((a: { id: number; url?: string }) => api.markPublished(a.id, a.url), {
    success: "Marked as published. It will not be posted again.",
    invalidate: [["queue"], ["dashboard"], ["posts"]],
    onSuccess: () => {
      buzz(10);
      setUnknown(null);
      setChecked(false);
      setLiveUrl("");
    },
  });
  const clear = useAction((a: { id: number; confirm: boolean }) => api.clearPublication(a.id, a.confirm), {
    success: (r) => r.message,
    invalidate: [["queue"], ["dashboard"], ["post"], ["posts"]],
    onSuccess: () => {
      buzz(8);
      setUnknown(null);
      setChecked(false);
    },
  });
  const clearMany = useAction((ids: number[]) => api.clearFailed(ids), {
    success: (r) => (r.cleared === 1 ? "Cleared 1 from the queue." : `Cleared ${r.cleared} from the queue.`),
    invalidate: [["queue"], ["dashboard"], ["post"], ["posts"]],
    onSuccess: () => {
      buzz(10);
      setBulkClear(false);
    },
  });
  const revoke = useAction((p: PubSummary) => api.revoke(p.postId), {
    success: "Approval revoked. Nothing scheduled for that post will go out.",
    invalidate: [["queue"], ["dashboard"], ["post"]],
    onSuccess: () => setUnschedule(null),
  });

  const { upcoming, recent, attention, superseded, failedToClear } = useMemo(() => {
    const items = q.data?.items ?? [];
    const sup = supersededIds(items);
    const up = items.filter((p) => p.status === "pending" || p.status === "publishing").sort((a, b) => (a.runAt ?? "").localeCompare(b.runAt ?? ""));
    const rec = items.filter((p) => p.status !== "pending" && p.status !== "publishing").sort((a, b) => (when(b) ?? "").localeCompare(when(a) ?? ""));
    return {
      upcoming: up,
      recent: rec,
      superseded: sup,
      attention: items.filter((p) => ((p.status === "failed" && !p.cancelled) || p.status === "unknown") && !sup.has(p.id)),
      // The bulk clear takes failed rows only: an unknown one may be live, so it is checked one at a time.
      failedToClear: items.filter((p) => p.status === "failed"),
    };
  }, [q.data]);
  const anyLive = upcoming.some((p) => p.status === "publishing" || (p.runAt && new Date(p.runAt).getTime() <= Date.now() + 60_000));
  const now = useNow(anyLive ? 1_000 : 30_000);
  const bulkCounts = {
    failed: failedToClear.filter((p) => !p.cancelled && !superseded.has(p.id)).length,
    cancelled: failedToClear.filter((p) => p.cancelled).length,
    older: failedToClear.filter((p) => !p.cancelled && superseded.has(p.id)).length,
  };

  const list = view === "upcoming" ? upcoming : recent;
  const groups = useMemo(() => {
    const m = new Map<string, PubSummary[]>();
    for (const p of list) {
      const k = localDayKey(when(p));
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    return [...m.entries()];
  }, [list]);

  const nextUp = upcoming.find((p) => p.status === "pending" && p.runAt);
  // The pane shows the post you tapped, or the next one going out, or the first in the list.
  const paneId = picked !== null && list.some((p) => p.postId === picked) ? picked : ((view === "upcoming" ? nextUp?.postId : undefined) ?? list[0]?.postId ?? null);
  const upPlatforms = new Set(upcoming.map((p) => p.platform)).size;
  const upDays = new Set(upcoming.map((p) => localDayKey(p.runAt))).size;

  const newIso = fromLocalInput(newTime);
  const newInPast = newIso !== null && new Date(newIso).getTime() < Date.now();
  const unscheduleCount = unschedule ? upcoming.filter((p) => p.postId === unschedule.postId && p.status === "pending").length : 0;

  function openResched(p: PubSummary) {
    setResched(p);
    setNewTime(toLocalInput(p.runAt ?? new Date()));
  }
  function openUnknown(p: PubSummary) {
    setUnknown(p);
    setChecked(false);
    setLiveUrl("");
  }

  function actionsFor(p: PubSummary): { right?: SwipeAction; left?: SwipeAction } {
    if (p.status === "pending")
      return {
        right: { label: "Reschedule", tone: "accent", icon: <CalendarClock className="size-5" />, keep: true, onCommit: () => openResched(p) },
        left: { label: "Unschedule", tone: "danger", icon: <CalendarX2 className="size-5" />, keep: true, onCommit: () => setUnschedule(p) },
      };
    const clearAct: SwipeAction = { label: "Clear", tone: "danger", icon: <X className="size-5" />, onCommit: () => clear.mutate({ id: p.id, confirm: false }) };
    if (p.status === "failed" && (p.cancelled || superseded.has(p.id))) return { left: clearAct };
    if (p.status === "failed" && needsReapproval(p))
      return { right: { label: "Approve again", tone: "accent", icon: <RotateCcw className="size-5" />, keep: true, onCommit: () => navigate(approveAgainHref(p.postId)) }, left: clearAct };
    if (p.status === "failed") return { right: { label: "Retry", tone: "accent", icon: <RefreshCw className="size-5" />, keep: true, onCommit: () => retry.mutate({ id: p.id, confirm: false }) }, left: clearAct };
    if (p.status === "unknown")
      return {
        right: { label: "Check first", tone: "hi", icon: <CircleHelp className="size-5" />, keep: true, onCommit: () => openUnknown(p) },
        left: { label: "Clear", tone: "danger", icon: <X className="size-5" />, keep: true, onCommit: () => openUnknown(p) },
      };
    return {};
  }

  return (
    <>
      <PageHeader title="Queue" subtitle={`What goes out when, per platform, and what happened to recent posts. Times are ${tzLabel()} time. Swipe a row, or use its menu.`} />
      <PullToRefresh onRefresh={() => q.refetch()}>
        {q.isPending && <Loading />}
        {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}

        {q.data && <PausedNote className="mb-4" />}
        {q.data && nextUp && view === "upcoming" && <NextUp p={nextUp} count={upcoming.length} platforms={upPlatforms} days={upDays} />}

        <AnimatePresence initial={false}>
          {attention.length > 0 && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={SOFT}
              className="overflow-hidden"
            >
              <div className="mb-5 flex items-start gap-3 rounded-[20px] border-2 border-ink px-4 py-3">
                <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0 text-warn" />
                <div className="text-[13.5px] leading-relaxed text-ink-2">
                  <span className="font-semibold text-ink">
                    <Hi>
                      {attention.length} {attention.length === 1 ? "publication needs" : "publications need"} you
                    </Hi>
                  </span>{" "}
                  {attention.some(needsReapproval)
                    ? "A post that changed after you approved it needs approving again; other failed posts can be retried. "
                    : "Failed posts can be retried. "}
                  An "unknown" post may already be live, so check the platform before retrying. Clear takes a post off the queue without changing anything on the platform.
                  {bulkCounts.failed + bulkCounts.cancelled + bulkCounts.older > 0 && (
                    <button type="button" onClick={() => setBulkClear(true)} className="ml-1 inline-flex items-center gap-1 font-semibold text-danger hover:underline">
                      Clear failed <X className="size-3" />
                    </button>
                  )}
                  {view !== "recent" && (
                    <button
                      type="button"
                      onClick={() => setView("recent")}
                      className="ml-1 inline-flex items-center gap-1 font-semibold text-accent hover:underline"
                    >
                      Show {attention.length === 1 ? "it" : "them"} <ArrowRight className="size-3" />
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className={twoPane ? "panes" : undefined}>
        <div className={twoPane ? "pane-main min-w-0" : undefined}>
        <Tabs
          className="mb-6 w-fit"
          value={view}
          onChange={setView}
          tabs={[
            { value: "upcoming", label: "Upcoming", badge: <span className="text-[11px] tabular-nums text-muted">{upcoming.length}</span> },
            { value: "recent", label: "Recent", badge: <span className="text-[11px] tabular-nums text-muted">{recent.length}</span> },
          ]}
        />

        {view === "recent" && attention.length === 0 && bulkCounts.cancelled + bulkCounts.older > 0 && (
          <button type="button" onClick={() => setBulkClear(true)} className="-mt-3 mb-5 inline-flex items-center gap-1 px-1 text-[12.5px] font-semibold text-muted hover:text-ink">
            <X className="size-3.5" /> Clear {bulkCounts.cancelled + bulkCounts.older} cancelled or older {bulkCounts.cancelled + bulkCounts.older === 1 ? "try" : "tries"}
          </button>
        )}

        {q.data && list.length === 0 && (
          <Rise className="rounded-[28px] border border-dashed border-line-strong">
            <Empty icon={<CalendarClock className="size-5" />} title={view === "upcoming" ? "Nothing scheduled" : "Nothing published recently"}>
              {view === "upcoming"
                ? "When you approve a post, each platform is scheduled at its next posting slot and shows up here."
                : "Published, failed and dry run posts from the last two weeks show up here."}
            </Empty>
          </Rise>
        )}

        <LayoutGroup id={`queue-${view}`}>
          <div className="space-y-9">
            <AnimatePresence initial={false} mode="popLayout">
              {groups.map(([day, items], gi) => {
                const h = splitHeading(day);
                return (
                  <motion.section
                    key={`${view}-${day}`}
                    layout={!reduce}
                    initial={{ opacity: 0, y: reduce ? 0 : 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: reduce ? 1 : 0.98 }}
                    transition={{ ...SOFT, delay: Math.min(gi, 10) * 0.04 }}
                    aria-label={fmtDayHeading(day)}
                  >
                    <div className="mb-3 flex items-end gap-3 px-1">
                      <h2 className={cx(DISPLAY, "font-black uppercase text-ink", h.big.length > 9 ? "text-4xl sm:text-5xl" : "text-5xl sm:text-6xl")} style={wdth(68)}>
                        {h.big}
                      </h2>
                      <div className="min-w-0 pb-1">
                        <div className={CAPS}>{h.small}</div>
                        <div className="text-[12px] tabular-nums text-faint">
                          {items.length} {items.length === 1 ? "post" : "posts"}
                        </div>
                      </div>
                      <span aria-hidden className="mb-2 h-px flex-1 bg-line-strong" />
                    </div>
                    <ul className="overflow-hidden rounded-[28px] border border-line bg-panel shadow-card">
                      <AnimatePresence initial={false}>
                        {items.map((p, i) => {
                          const acts = actionsFor(p);
                          return (
                            <SwipeRow key={p.id} as="li" {...acts} menuLabel={`Actions for ${platformLabel(p.platform)}`} className={cx(i > 0 && "border-t border-line")}>
                              <RowBody
                                p={p}
                                now={now}
                                superseded={superseded.has(p.id)}
                                retrying={retry.isPending && retry.variables?.id === p.id}
                                clearing={clear.isPending && clear.variables?.id === p.id}
                                onRetry={() => retry.mutate({ id: p.id, confirm: false })}
                                onUnknown={() => openUnknown(p)}
                                onClear={() => (p.status === "unknown" ? openUnknown(p) : clear.mutate({ id: p.id, confirm: false }))}
                                onSelect={twoPane ? () => (setPicked(p.postId), buzz(6)) : undefined}
                                selected={twoPane && paneId === p.postId}
                              />
                            </SwipeRow>
                          );
                        })}
                      </AnimatePresence>
                    </ul>
                  </motion.section>
                );
              })}
            </AnimatePresence>
          </div>
        </LayoutGroup>
        </div>
        {twoPane && (
          <aside aria-label="Post" className="pane-side min-w-0">
            <AnimatePresence mode="wait" initial={false}>
              {paneId !== null ? (
                <PostPeek key={paneId} postId={paneId} />
              ) : (
                <p key="none" className="rounded-[28px] border border-dashed border-line-strong px-5 py-10 text-[13.5px] text-muted">
                  Tap a post in the list to see it here.
                </p>
              )}
            </AnimatePresence>
          </aside>
        )}
        </div>
      </PullToRefresh>

      <BottomSheet
        open={resched !== null}
        onClose={() => setResched(null)}
        title={`Reschedule ${resched ? platformLabel(resched.platform) : ""}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setResched(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!newIso || newInPast} loading={reschedule.isPending} onClick={() => resched && newIso && reschedule.mutate({ p: resched, at: newIso })}>
              Move it
            </Button>
          </>
        }
      >
        <p className="mb-3">
          <span className="text-ink">{resched?.postTitle}</span> is set for {fmtDateTime(resched?.runAt)}. Pick a new time ({tzLabel()} time).
        </p>
        <Input type="datetime-local" value={newTime} onChange={(e) => setNewTime(e.target.value)} aria-label={`New time, ${tzLabel()} time`} />
        {newInPast && <p className="mt-1.5 text-[12px] text-danger">That time has passed.</p>}
        <p className="mt-3 text-[12.5px] text-muted">Only the time changes. The approved content stays the same, so your approval still counts.</p>
      </BottomSheet>

      <BottomSheet
        open={unschedule !== null}
        onClose={() => setUnschedule(null)}
        title="Unschedule this post?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setUnschedule(null)}>
              Keep it
            </Button>
            <Button variant="danger" icon={<CalendarX2 className="size-4" />} loading={revoke.isPending} onClick={() => unschedule && revoke.mutate(unschedule)}>
              Revoke approval
            </Button>
          </>
        }
      >
        <p>
          <span className="text-ink">{unschedule?.postTitle}</span> has {unscheduleCount} {unscheduleCount === 1 ? "platform" : "platforms"} scheduled.
        </p>
        <p className="mt-2">
          Revoking your approval stops every scheduled platform for this post, not only {unschedule ? platformLabel(unschedule.platform) : "this one"}. Nothing already published changes. You can approve it again from the post.
        </p>
      </BottomSheet>

      <BottomSheet
        open={unknown !== null}
        onClose={() => setUnknown(null)}
        title="This post may already be live"
        footer={
          <>
            <Button variant="ghost" onClick={() => setUnknown(null)}>
              Not now
            </Button>
            <Button
              variant="secondary"
              icon={<CircleCheck className="size-4" />}
              loading={markLive.isPending}
              disabled={liveUrl.trim() !== "" && !/^https?:\/\/\S+$/.test(liveUrl.trim())}
              onClick={() => unknown && markLive.mutate({ id: unknown.id, url: liveUrl.trim() || undefined })}
            >
              It is live
            </Button>
            <Button variant="danger" icon={<RotateCcw className="size-4" />} disabled={!checked} loading={retry.isPending} onClick={() => unknown && retry.mutate({ id: unknown.id, confirm: true })}>
              Post again
            </Button>
          </>
        }
      >
        <Callout tone="warn" icon={<TriangleExclamationPoint className="size-4" />}>
          The call to {unknown ? platformLabel(unknown.platform) : "the platform"} did not finish cleanly, so Postroom cannot tell whether it posted. Retrying blindly could post it twice.
        </Callout>
        {unknown?.error && <p className="mt-3 text-[12.5px] text-muted">Last error: {unknown.error}</p>}
        <p className="mt-3">Open your {unknown ? platformLabel(unknown.platform) : ""} profile and look for this post first.</p>
        <p className="mt-3 text-[13px] text-ink-2">Found it? Paste its link (optional) and press It is live, so Postroom records it and never posts it again.</p>
        <Input
          className="mt-2"
          type="url"
          inputMode="url"
          value={liveUrl}
          onChange={(e) => setLiveUrl(e.target.value)}
          placeholder="https://... (optional)"
          aria-label="Link to the live post"
        />
        <label className="mt-4 flex items-start gap-2.5 rounded-xl border border-line bg-panel-2 p-3 text-[13.5px] text-ink">
          <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          I checked {unknown ? platformLabel(unknown.platform) : "the platform"} and this post is not there. Post it again.
        </label>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <p className="min-w-0 flex-1 text-[12.5px] text-muted">Don't want it at all? Clear takes it off the queue. It does not delete anything on {unknown ? platformLabel(unknown.platform) : "the platform"}.</p>
          <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} loading={clear.isPending} onClick={() => unknown && clear.mutate({ id: unknown.id, confirm: true })}>
            Clear from queue
          </Button>
        </div>
      </BottomSheet>

      <BottomSheet
        open={bulkClear}
        onClose={() => setBulkClear(false)}
        title="Clear failed posts from the queue?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setBulkClear(false)}>
              Keep them
            </Button>
            <Button variant="danger" icon={<X className="size-4" />} loading={clearMany.isPending} onClick={() => clearMany.mutate(failedToClear.map((p) => p.id))}>
              Clear {failedToClear.length}
            </Button>
          </>
        }
      >
        <ul className="space-y-1 text-[13.5px] text-ink-2">
          {bulkCounts.failed > 0 && <li>{bulkCounts.failed} failed and not sent</li>}
          {bulkCounts.cancelled > 0 && <li>{bulkCounts.cancelled} cancelled before they ran</li>}
          {bulkCounts.older > 0 && <li>{bulkCounts.older} older {bulkCounts.older === 1 ? "try" : "tries"} of posts that went out later</li>}
        </ul>
        <p className="mt-3">Nothing was sent for any of these, and nothing on the platforms changes. They stay on each post's page as a record, and you can still approve those posts again.</p>
        {attention.some((p) => p.status === "unknown") && <p className="mt-2 text-[12.5px] text-warn">Posts marked unknown stay, because they may be live. Check each one first.</p>}
      </BottomSheet>
    </>
  );
}
