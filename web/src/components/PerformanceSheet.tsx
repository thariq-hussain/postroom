import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { api } from "../api/client";
import type { ExtraStat, MetricPoint, PlatformPerformance } from "../api/types";
import { fmtDate, fmtNum, fmtRelative, platformLabel } from "../lib/format";
import { fmtRate } from "../lib/metrics";
import { BottomSheet } from "./motion/BottomSheet";
import { PlatformMark } from "./platform";
import { ErrorBox, Spinner, StatusChip, cx } from "./ui";

/** "2 hrs", "1 day", "7 days": how long after going out a capture was taken. */
export function afterLabel(publishedAt: string | null, capturedAt: string): string {
  if (!publishedAt) return fmtDate(capturedAt);
  const h = (new Date(capturedAt).getTime() - new Date(publishedAt).getTime()) / 3_600_000;
  if (!Number.isFinite(h) || h < 0) return fmtDate(capturedAt);
  if (h < 1) return "under 1 hr";
  if (h < 36) return `${Math.round(h)} hr${Math.round(h) === 1 ? "" : "s"}`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"}`;
}

export function fmtExtra(e: ExtraStat): string {
  if (e.format === "seconds") return e.value >= 60 ? `${Math.floor(e.value / 60)}m ${e.value % 60}s` : `${e.value}s`;
  if (e.format === "position") return e.value.toFixed(1);
  return fmtNum(e.value);
}

function rateOf(m: MetricPoint | null): number | null {
  if (!m?.impressions) return null;
  return ((m.likes ?? 0) + (m.comments ?? 0) + (m.reposts ?? 0)) / m.impressions;
}

/** Views at each capture, for the platforms that report views; otherwise reactions. */
function Growth({ p }: { p: PlatformPerformance }) {
  const views = p.history.some((h) => h.impressions != null);
  const pts = p.history.slice(-6);
  if (pts.length < 2) return null;
  const value = (h: MetricPoint) => (views ? (h.impressions ?? 0) : (h.likes ?? 0) + (h.comments ?? 0) + (h.reposts ?? 0));
  return (
    <div className="mt-3">
      <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-faint">How it grew ({views ? "views" : "reactions"})</div>
      <ol className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-ink-2">
        {pts.map((h, i) => (
          <li key={h.capturedAt} className="inline-flex items-center gap-1.5">
            {i > 0 && <span aria-hidden className="text-faint">→</span>}
            <span>
              <span className="font-semibold tabular-nums text-ink">{fmtNum(value(h))}</span>{" "}
              <span className="text-muted">after {afterLabel(p.publishedAt, h.capturedAt)}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function PlatformBlock({ p }: { p: PlatformPerformance }) {
  const m = p.latest;
  const rate = rateOf(m);
  const cells = (
    [
      ["Views", m?.impressions],
      ["Likes", m?.likes],
      ["Comments", m?.comments],
      ["Reposts", m?.reposts],
      ["Link clicks", m?.clicks],
    ] as const
  ).filter(([, v]) => v != null);
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center gap-2">
        <PlatformMark platform={p.platform} />
        <span className="text-[15px] font-semibold text-ink">{platformLabel(p.platform)}</span>
        {p.status !== "published" && <StatusChip status={p.status} />}
        {p.dryRun && <StatusChip status="dry_run" />}
        {rate != null && <span className="text-[12px] text-muted">{fmtRate(rate)} engaged</span>}
        {p.url && (
          <a href={p.url} target="_blank" rel="noreferrer noopener" className="ml-auto inline-flex items-center gap-1 text-[12.5px] font-semibold text-muted hover:text-accent">
            Open post <ExternalLink className="size-3" />
          </a>
        )}
      </div>
      {cells.length > 0 && (
        <dl className="mt-3 grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5">
          {cells.map(([l, v]) => (
            <div key={l}>
              <dt className="text-[10.5px] uppercase tracking-[0.12em] text-faint">{l}</dt>
              <dd className="text-[18px] font-semibold tabular-nums text-ink">{fmtNum(v ?? 0)}</dd>
            </div>
          ))}
        </dl>
      )}
      {p.extras.length > 0 && (
        <dl className="mt-3 flex flex-wrap gap-1.5">
          {p.extras.map((e) => (
            <div key={e.label} className="rounded-full border border-line bg-panel-2 px-2.5 py-0.5 text-[12px]">
              <dt className="inline text-muted">{e.label} </dt>
              <dd className="inline font-semibold tabular-nums text-ink">{fmtExtra(e)}</dd>
            </div>
          ))}
        </dl>
      )}
      <Growth p={p} />
      {p.note && <p className="mt-2 text-[12.5px] text-muted">{p.note}</p>}
    </li>
  );
}

/** How one published post did: totals, then each platform with its numbers, extras and how they grew. */
export function PerformanceSheet({ postId, title, open, onClose }: { postId: number; title: string; open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ["performance", postId], queryFn: () => api.performance(postId), enabled: open, staleTime: 60_000 });
  const d = q.data;
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={<span className="line-clamp-2">{title}</span>}
      footer={
        <Link to={`/posts/${postId}`} className="text-[13px] font-semibold text-muted hover:text-ink">
          Open in workspace
        </Link>
      }
    >
      {q.isPending && <Spinner />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      {d && (
        <div>
          <div className="grid grid-cols-2 gap-3 border-y-2 border-ink py-3 sm:grid-cols-4">
            {(
              [
                ["Views", fmtNum(d.totals.impressions)],
                ["Engaged", fmtRate(d.totals.rate) || "–"],
                ["Reactions", fmtNum(d.totals.engagement)],
                ["Link clicks", fmtNum(d.totals.clicks)],
              ] as const
            ).map(([l, v], i) => (
              <div key={l} className={cx("min-w-0", i > 0 && "sm:border-l sm:border-line sm:pl-3")}>
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-faint">{l}</div>
                <div className="font-display text-[1.9rem] font-black tabular-nums leading-tight text-ink">{v}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-muted">
            {d.lastCapturedAt ? `Numbers last read ${fmtRelative(d.lastCapturedAt)}. Reactions are likes, comments and reposts.` : "No numbers have been read for this post yet."}
          </p>
          {d.platforms.length === 0 ? (
            <p className="mt-4 text-[13.5px] text-ink-2">Nothing from this post is live on a platform.</p>
          ) : (
            <ul className="mt-2 divide-y divide-line">
              {d.platforms.map((p) => (
                <PlatformBlock key={p.publicationId} p={p} />
              ))}
            </ul>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
