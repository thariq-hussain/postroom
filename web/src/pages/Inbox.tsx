import { Marked } from "../components/Marked";
import { useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AnimatePresence, LayoutGroup, animate, motion, useMotionValue, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import { ArrowDownUp, Check, ChevronDown, ExternalLink, Inbox, Search, X } from "lucide-react";
import { api } from "../api/client";
import { STORY_STATUSES, type Story } from "../api/types";
import { Button, Empty, ErrorBox, Input, Loading, PageHeader, Spinner, StatusChip, compressed, condensed, cx, rise, riseAt, stagger } from "../components/ui";
import { CountUp } from "../components/motion/CountUp";
import { useAction, useDebounced } from "../lib/hooks";
import { buzz } from "../lib/haptics";
import { fmtDateTime, fmtRelative } from "../lib/format";

const SWIPE = 96;

/** A row that reveals Pick (swipe right, cobalt) or Skip (swipe left, red). Buttons do the same. */
function SwipeStoryRow({ enabled, onPick, onSkip, children }: { enabled: boolean; onPick: () => void; onSkip: () => void; children: ReactNode }) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const pickOpacity = useTransform(x, [12, SWIPE], [0, 1]);
  const skipOpacity = useTransform(x, [-SWIPE, -12], [1, 0]);
  const pickScale = useTransform(x, [0, SWIPE, SWIPE * 1.6], [0.5, 1, 1.2]);
  const skipScale = useTransform(x, [-SWIPE * 1.6, -SWIPE, 0], [1.2, 1, 0.5]);

  function end(_: unknown, info: PanInfo) {
    const dx = info.offset.x;
    const vx = info.velocity.x;
    if (dx > SWIPE || (vx > 700 && dx > 30)) {
      buzz([8, 40, 14]);
      onPick();
    } else if (dx < -SWIPE || (vx < -700 && dx < -30)) {
      buzz(10);
      onSkip();
    }
    animate(x, 0, { type: "spring", stiffness: 420, damping: 32 });
  }

  if (!enabled || reduce) return <div className="relative bg-bg">{children}</div>;
  return (
    <div className="relative overflow-hidden">
      <motion.div aria-hidden style={{ opacity: pickOpacity }} className="absolute inset-0 flex items-center bg-accent pl-6 text-accent-ink">
        <motion.span style={{ scale: pickScale }} className="flex items-center gap-2 font-display text-[28px] font-black tracking-[0.02em]">
          <Check className="size-6" strokeWidth={3} />
          <span style={condensed}>PICK</span>
        </motion.span>
      </motion.div>
      <motion.div aria-hidden style={{ opacity: skipOpacity }} className="absolute inset-0 flex items-center justify-end bg-danger pr-6 text-accent-ink">
        <motion.span style={{ scale: skipScale }} className="flex items-center gap-2 font-display text-[28px] font-black tracking-[0.02em]">
          <span style={condensed}>SKIP</span>
          <X className="size-6" strokeWidth={3} />
        </motion.span>
      </motion.div>
      <motion.div drag="x" dragDirectionLock dragMomentum={false} dragElastic={0.55} dragConstraints={{ left: 0, right: 0 }} onDragEnd={end} style={{ x }} className="relative touch-pan-y bg-bg">
        {children}
      </motion.div>
    </div>
  );
}

function StoryItems({ id }: { id: number }) {
  const q = useQuery({ queryKey: ["story", id], queryFn: () => api.story(id) });
  if (q.isPending)
    return (
      <div className="py-4 pl-[68px]">
        <Spinner />
      </div>
    );
  if (q.isError)
    return (
      <div className="py-3">
        <ErrorBox error={q.error} />
      </div>
    );
  const s = q.data;
  return (
    <div className="pb-5 pl-0 pr-1 sm:pl-[68px]">
      {s.summary && (
        <p className="mb-4 max-w-2xl text-[14px] leading-relaxed text-ink">
          <Marked text={s.summary} phrases={s.highlights} />
        </p>
      )}
      <div className="mb-2 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
        Sources in this story <span className="h-px flex-1 bg-line" />
      </div>
      {s.items.length === 0 ? (
        <p className="text-[13px] text-muted">No source items saved for this story.</p>
      ) : (
        <motion.ul initial="hidden" animate="show" variants={stagger} className="divide-y divide-line">
          {s.items.map((i) => (
            <motion.li key={i.id} variants={rise} className="py-2">
              <a href={i.url} target="_blank" rel="noreferrer noopener" className="group flex items-start gap-2.5">
                <ExternalLink className="mt-1 size-3.5 shrink-0 text-faint group-hover:text-accent" />
                <span className="min-w-0">
                  <span className="text-[13.5px] font-medium text-ink group-hover:text-accent group-hover:underline">{i.title}</span>
                  <span className="block text-[12px] text-muted">
                    {[
                      i.sourceName,
                      (() => {
                        try {
                          return new URL(i.url).hostname.replace(/^www\./, "");
                        } catch {
                          return null;
                        }
                      })(),
                      i.publishedAt ? fmtDateTime(i.publishedAt) : null,
                      i.sourceScore ? `${i.sourceScore} points` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </a>
            </motion.li>
          ))}
        </motion.ul>
      )}
    </div>
  );
}

function scoreClass(score: number | null, topCutoff: number): string {
  if (score === null) return "text-faint";
  if (score >= topCutoff) return "text-ink";
  if (score >= 70) return "text-accent";
  if (score >= 50) return "text-ink-2";
  return "text-faint";
}

function StoryRow({ story, index, topCutoff }: { story: Story; index: number; topCutoff: number }) {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const pick = useAction(() => api.pickStory(story.id), {
    success: "Picked. Drafting has started.",
    invalidate: [["stories"], ["dashboard"]],
    onSuccess: (r) => nav(`/posts/${r.postId}`),
  });
  const skip = useAction(() => api.skipStory(story.id), { success: "Skipped.", invalidate: [["stories"], ["dashboard"]] });
  const canAct = story.status === "new" || story.status === "shortlisted";
  const busy = pick.isPending || skip.isPending;
  return (
    <motion.li variants={riseAt} custom={index} initial="hidden" animate="show" layout="position" className="border-b border-line">
      <SwipeStoryRow enabled={canAct && !busy} onPick={() => pick.mutate(undefined)} onSkip={() => skip.mutate(undefined)}>
        <div className="flex gap-4 py-4">
          <div className="w-[52px] shrink-0 text-right">
            <div className={cx("font-display text-[44px] font-black leading-[0.8] tracking-[-0.05em]", scoreClass(story.score, topCutoff))} style={compressed}>
              {story.score ?? "--"}
            </div>
            {story.score !== null && story.score >= topCutoff && <div className="mt-1 inline-block bg-hi px-1 text-[9px] font-bold uppercase tracking-[0.12em] text-hi-ink">Top</div>}
          </div>
          <div className="min-w-0 flex-1">
            <button type="button" onClick={() => setOpen((o) => !o)} className="group flex w-full items-start gap-2 text-left" aria-expanded={open}>
              <span
                className="flex-1 font-display text-[21px] font-extrabold leading-[1.02] tracking-[-0.02em] text-ink transition-colors group-hover:text-accent sm:text-[23px]"
                style={condensed}
              >
                {story.title}
              </span>
              <motion.span animate={{ rotate: open ? 180 : 0 }} transition={{ type: "spring", stiffness: 420, damping: 30 }} className="mt-1 shrink-0 text-muted">
                <ChevronDown className="size-4" />
              </motion.span>
            </button>
            {story.scoreReason && <p className="mt-1.5 line-clamp-2 max-w-2xl text-[13.5px] leading-relaxed text-ink-2">{story.scoreReason}</p>}
            <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <StatusChip status={story.status} />
              <span className="text-[12px] text-muted">
                {story.sourceCount} {story.sourceCount === 1 ? "source" : "sources"}
              </span>
              {story.topicTags.map((t) => (
                <span key={t} className="text-[12px] text-faint">
                  #{t.replace(/\s+/g, "")}
                </span>
              ))}
              <span className="text-[12px] text-faint">· {fmtRelative(story.firstSeenAt)}</span>
            </div>
          </div>
          {canAct && (
            <div className="flex shrink-0 flex-col gap-1.5 self-start sm:flex-row">
              <Button size="sm" variant="primary" aria-label={`Pick: ${story.title}`} icon={<Check className="size-3.5" />} loading={pick.isPending} onClick={() => pick.mutate(undefined)}>
                <span className="hidden sm:inline">Pick</span>
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Skip: ${story.title}`} icon={<X className="size-3.5" />} loading={skip.isPending} onClick={() => skip.mutate(undefined)}>
                <span className="hidden sm:inline">Skip</span>
              </Button>
            </div>
          )}
        </div>
      </SwipeStoryRow>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="items"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 300, damping: 32 }}
            className="overflow-hidden"
          >
            <StoryItems id={story.id} />
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}

/** The chip value for the top scoring view (85 and up, the same line as the Top badge). */
const TOP = "top";

function FilterChips({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const reduce = useReducedMotion();
  const opts = [{ v: "", l: "All" }, { v: TOP, l: "Top scoring" }, ...STORY_STATUSES.map((s) => ({ v: s, l: s.charAt(0).toUpperCase() + s.slice(1) }))];
  return (
    <LayoutGroup id="inbox-filter">
      <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5 pb-1">
        {opts.map((o) => {
          const on = value === o.v;
          return (
            <button
              key={o.v || "all"}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(o.v)}
              className={cx("relative h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold transition-colors", on ? "text-bg" : "text-ink-2 hover:text-ink")}
            >
              {on && <motion.span layoutId={reduce ? undefined : "chip"} transition={{ type: "spring", stiffness: 420, damping: 34 }} className="absolute inset-0 rounded-full bg-ink" />}
              {!on && <span aria-hidden className="absolute inset-0 rounded-full border border-line" />}
              <span className="relative">{o.l}</span>
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}

export function InboxPage() {
  // A strong-story notification opens /inbox?view=top.
  const [params] = useSearchParams();
  const [view, setView] = useState(() => (params.get("view") === TOP ? TOP : ""));
  const [sort, setSort] = useState<"score" | "newest">("score");
  const [text, setText] = useState("");
  const [limit, setLimit] = useState(30);
  const q = useDebounced(text, 300);
  const top = view === TOP;
  const status = top ? "" : view;
  const query = useQuery({
    queryKey: ["stories", { status, top, sort, q, limit }],
    queryFn: () => api.stories({ status, q, sort, limit, ...(top ? { top: "1" as const } : {}) }),
    placeholderData: keepPreviousData,
  });
  const topCutoff = query.data?.topCutoff ?? 85;

  return (
    <>
      <PageHeader kicker="The wire" title="Inbox" subtitle="Every story Postroom found, clustered across sources and scored against your topics. Swipe a story right to pick it, left to skip." />
      <div className="mb-4 flex flex-col gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Search titles, summaries and tags" className="h-12 pl-10 text-[15px]" aria-label="Search stories" />
        </div>
        <FilterChips value={view} onChange={setView} />
      </div>
      {query.isPending && <Loading label="Reading the wire" />}
      {query.isError && <ErrorBox error={query.error} onRetry={() => query.refetch()} />}
      {query.data && (
        <section aria-label="Stories">
          <div className="flex items-end justify-between border-b-[3px] border-ink pb-2">
            <div className="flex items-end gap-2">
              <span className="font-display text-[40px] font-black leading-[0.8] tracking-[-0.05em] text-ink" style={compressed}>
                <CountUp value={query.data.total} />
              </span>
              <span className="pb-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                {query.data.total === 1 ? "story" : "stories"}
                {top && ` scored ${topCutoff}+`}
              </span>
            </div>
            <div className="flex items-center gap-2 pb-0.5">
              {query.isFetching && <Spinner className="size-4" />}
              <button
                type="button"
                onClick={() => setSort((v) => (v === "score" ? "newest" : "score"))}
                aria-label={sort === "score" ? "Sorted by highest score. Tap to sort by newest." : "Sorted by newest. Tap to sort by highest score."}
                className="inline-flex h-8 items-center gap-1 rounded-full border border-line px-3 text-[12px] font-semibold text-ink-2 hover:text-ink"
              >
                <ArrowDownUp className="size-3.5" aria-hidden />
                {sort === "score" ? "Highest score" : "Newest"}
              </button>
            </div>
          </div>
          {query.data.items.length === 0 ? (
            <Empty icon={<Inbox className="size-5" />} title={text || view ? "No stories match" : "The inbox is empty"}>
              {top && !text
                ? `Nothing has scored ${topCutoff} or more yet. Your best tenth of stories show up here.`
                : text || view
                ? "Try a different search or status."
                : "Stories appear here after the next ingest run (every 2 hours). Add sources on the Sources screen or tap Fetch news on Today."}
            </Empty>
          ) : (
            <ul key={`${view}|${sort}|${q}`}>
              {query.data.items.map((s, i) => (
                <StoryRow key={s.id} story={s} index={i} topCutoff={topCutoff} />
              ))}
            </ul>
          )}
          {query.data.items.length < query.data.total && (
            <div className="pt-5 text-center">
              <Button variant="secondary" loading={query.isFetching} onClick={() => setLimit((l) => l + 30)}>
                Load more
              </Button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
