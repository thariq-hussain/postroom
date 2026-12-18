import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Activity as ActivityIcon, ChevronDown } from "lucide-react";
import { api } from "../api/client";
import type { EventRow } from "../api/types";
import { Button, Empty, ErrorBox, Loading, PageHeader, Spinner, Tabs, cx } from "../components/ui";
import { CountUp } from "../components/motion/CountUp";
import { CAPS, DISPLAY, SOFT, SPRING, wdth } from "../components/motion/IKit";
import { localDayKey, fmtDateTime, fmtDayHeading, fmtRelative, fmtTime, humanize } from "../lib/format";

function entityLink(e: EventRow): string | null {
  if (e.entityId === null) return null;
  if (e.entity === "post") return `/posts/${e.entityId}`;
  if (e.entity === "newsletter") return `/newsletter/${e.entityId}`;
  if (e.entity === "source") return "/sources";
  if (e.entity === "story") return "/inbox";
  if (e.entity === "publication") return "/queue";
  return null;
}

function splitDay(dayKey: string): { big: string; small: string } {
  const h = fmtDayHeading(dayKey);
  const at = h.indexOf(", ") > 0 ? h.indexOf(", ") : h.indexOf(" ");
  return at > 0 ? { big: h.slice(0, at), small: h.slice(at + (h[at] === "," ? 2 : 1)) } : { big: h, small: "" };
}

const LEVEL_BAR: Record<EventRow["level"], string> = { error: "bg-danger", warn: "bg-warn", info: "bg-line-strong" };
const LEVEL_TEXT: Record<EventRow["level"], string> = { error: "text-danger", warn: "text-warn", info: "text-faint" };

function Row({ e, i, first }: { e: EventRow; i: number; first: boolean }) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  const link = entityLink(e);
  const hasData = e.data !== null && e.data !== undefined && !(typeof e.data === "object" && Object.keys(e.data as object).length === 0);
  const [verb, ...rest] = humanize(e.type).split(" ");
  return (
    <motion.li
      layout={!reduce ? "position" : false}
      initial={{ opacity: 0, x: reduce ? 0 : -18 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0 }}
      transition={{ ...SOFT, delay: first ? Math.min(i, 10) * 0.03 : 0 }}
      className="relative isolate grid grid-cols-[4.4rem_4px_minmax(0,1fr)] gap-x-3 py-3 pr-2"
    >
      {!first && (
        <motion.span aria-hidden className="pointer-events-none absolute inset-0 -z-10 rounded-xl bg-hi" initial={{ opacity: 0.55 }} animate={{ opacity: 0 }} transition={{ duration: 1.8, ease: "easeOut" }} />
      )}
      <time dateTime={e.at} title={fmtDateTime(e.at)} className="whitespace-nowrap pt-0.5 text-right font-mono text-[12.5px] tabular-nums text-ink-2">
        {fmtTime(e.at)}
      </time>
      <span aria-hidden className={cx("w-1 rounded-full", LEVEL_BAR[e.level])} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-[15px] leading-snug text-ink">
            <span className="font-semibold">{verb}</span> {rest.join(" ")}
          </span>
          {e.level !== "info" && <span className={cx("text-[10.5px] font-bold uppercase tracking-[0.12em]", LEVEL_TEXT[e.level])}>{e.level === "warn" ? "warning" : "error"}</span>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
          {e.entity &&
            (link ? (
              <Link to={link} className="font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-accent">
                {e.entity} #{e.entityId}
              </Link>
            ) : (
              <span>
                {e.entity}
                {e.entityId !== null ? ` #${e.entityId}` : ""}
              </span>
            ))}
          <span className="rounded-full border border-line px-1.5 text-[11px]">{e.actor}</span>
          <span className="text-faint">{fmtRelative(e.at)}</span>
        </div>
        {hasData && (
          <>
            <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium text-muted hover:text-ink" aria-expanded={open}>
              <motion.span animate={{ rotate: open ? 0 : -90 }} transition={SPRING} className="flex">
                <ChevronDown className="size-3" />
              </motion.span>
              Details
            </button>
            <AnimatePresence initial={false}>
              {open && (
                <motion.pre
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={SOFT}
                  className="mt-1.5 overflow-hidden whitespace-pre-wrap break-words rounded-xl bg-ink p-3 font-mono text-[12px] leading-relaxed text-bg"
                >
                  {JSON.stringify(e.data, null, 2)}
                </motion.pre>
              )}
            </AnimatePresence>
          </>
        )}
      </div>
    </motion.li>
  );
}

export function ActivityPage() {
  const [level, setLevel] = useState<"" | "info" | "warn" | "error">("");
  const [limit, setLimit] = useState(100);
  const reduce = useReducedMotion();
  const q = useQuery({ queryKey: ["activity", level, limit], queryFn: () => api.activity({ level, limit }), placeholderData: keepPreviousData, refetchInterval: 20_000 });
  // The first batch staggers in; later arrivals slide in on their own and flash the highlighter.
  const firstIds = useRef<{ key: string; ids: Set<number> } | null>(null);
  const key = `${level}:${limit}`;
  if (q.data && !q.isPlaceholderData && firstIds.current?.key !== key) firstIds.current = { key, ids: new Set(q.data.items.map((e) => e.id)) };

  const days = useMemo(() => {
    const m = new Map<string, EventRow[]>();
    for (const e of q.data?.items ?? []) {
      const k = localDayKey(e.at);
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.entries()];
  }, [q.data]);
  const counts = useMemo(() => {
    const items = q.data?.items ?? [];
    return { all: items.length, warn: items.filter((e) => e.level === "warn").length, error: items.filter((e) => e.level === "error").length };
  }, [q.data]);

  let idx = 0;
  return (
    <>
      <PageHeader title="Activity" subtitle="Everything Postroom did and every outbound request, newest first. Secrets are always redacted." />
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <Tabs
          className="w-fit"
          value={level}
          onChange={setLevel}
          tabs={[
            { value: "", label: "All" },
            { value: "info", label: "Info" },
            { value: "warn", label: "Warnings" },
            { value: "error", label: "Errors" },
          ]}
        />
        <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.12em] text-muted" aria-live="polite">
          <span className="relative flex size-2.5">
            {!reduce && <motion.span className="absolute inset-0 rounded-full bg-ok" animate={{ scale: [1, 2.4], opacity: [0.7, 0] }} transition={{ duration: 1.6, repeat: Infinity }} />}
            <span className="relative size-2.5 rounded-full bg-ok" />
          </span>
          Live
          {q.isFetching && <Spinner className="size-3.5" />}
        </div>
      </div>

      {q.data && q.data.items.length > 0 && (
        <div className="mb-8 flex flex-wrap items-baseline gap-x-8 gap-y-2 border-b-2 border-ink pb-4">
          <div className="flex items-baseline gap-2">
            <CountUp value={counts.all} className={cx(DISPLAY, "text-6xl text-ink")} />
            <span className={CAPS}>events</span>
          </div>
          <div className="flex items-baseline gap-2">
            <CountUp value={counts.warn} className={cx(DISPLAY, "text-4xl", counts.warn ? "text-warn" : "text-faint")} />
            <span className={CAPS}>warnings</span>
          </div>
          <div className="flex items-baseline gap-2">
            <CountUp value={counts.error} className={cx(DISPLAY, "text-4xl", counts.error ? "text-danger" : "text-faint")} />
            <span className={CAPS}>errors</span>
          </div>
        </div>
      )}

      {q.isPending && <Loading />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      {q.data &&
        (q.data.items.length === 0 ? (
          <div className="rounded-[28px] border border-dashed border-line-strong">
            <Empty icon={<ActivityIcon className="size-5" />} title={level ? `No ${level === "warn" ? "warnings" : level === "error" ? "errors" : "events"}` : "No activity yet"}>
              Fetches, drafts, approvals, publishes and alerts are logged here as they happen.
            </Empty>
          </div>
        ) : (
          <div className="space-y-8">
            {days.map(([day, items]) => (
              <section key={day} aria-label={fmtDayHeading(day)}>
                <div className="sticky top-[calc(3rem+env(safe-area-inset-top))] z-10 -mx-4 flex items-baseline gap-3 bg-bg/92 px-4 py-2 backdrop-blur fold:top-[env(safe-area-inset-top)] fold:-mx-2 fold:px-2">
                  <h2 className={cx(DISPLAY, "text-3xl font-black uppercase text-ink")} style={wdth(70)}>
                    {splitDay(day).big}
                  </h2>
                  <span className={CAPS}>{splitDay(day).small}</span>
                  <span aria-hidden className="h-px flex-1 bg-line-strong" />
                </div>
                <ul className="divide-y divide-line">
                  <AnimatePresence initial={false}>
                    {items.map((e) => (
                      <Row key={e.id} e={e} i={idx++} first={firstIds.current?.ids.has(e.id) ?? true} />
                    ))}
                  </AnimatePresence>
                </ul>
              </section>
            ))}
            {q.data.items.length >= limit && (
              <div className="pt-2 text-center">
                <Button size="sm" variant="subtle" onClick={() => setLimit((l) => l + 100)}>
                  Load more
                </Button>
              </div>
            )}
          </div>
        ))}
    </>
  );
}
