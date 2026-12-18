import { Marked } from "../components/Marked";
import { NotifyNudge } from "../components/NotifyNudge";
import { StoppedActions, stopReason } from "../components/StoppedPost";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowRight,
  Maximize2,
  Check,
  CornerUpLeft,
  ExternalLink,
  PenLine,
  Pencil,
  Play,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type { Dashboard, Story } from "../api/types";
import {
  Button,
  Empty,
  ErrorBox,
  HiTag,
  Loading,
  Meter,
  SectionHead,
  Spinner,
  StatusChip,
  Textarea,
  compressed,
  condensed,
  cx,
  rise,
  stagger,
} from "../components/ui";
import { PlatformMark } from "../components/platform";
import { BottomSheet } from "../components/motion/BottomSheet";
import { CountUp } from "../components/motion/CountUp";
import { PullToRefresh } from "../components/motion/PullToRefresh";
import {
  SwipeDeck,
  type SwipeDeckHandle,
} from "../components/motion/SwipeDeck";
import { useAction } from "../lib/hooks";
import { SetupGuide, useSetupGuide } from "../components/SetupGuide";
import { buzz } from "../lib/haptics";
import {
  appTz,
  localDayKey,
  fmtClock,
  fmtNum,
  fmtRelative,
  fmtTime,
  fmtUsd,
  platformLabel,
  tzLabel,
} from "../lib/format";
import { useTwoPane } from "../lib/layout";
import { comparePeriods, fmtChange, fmtRate } from "../lib/metrics";
import { PostPeek } from "../components/PostPeek";

/** How long a swipe waits before it is sent, so Undo can take it back. */
const COMMIT_MS = 4000;

type Decision = {
  story: Story;
  dir: "left" | "right";
  state: "pending" | "sending" | "done";
  postId?: number;
};

/** The server reports the bot as a state string and the queue as an object with a state. */
function healthOk(
  v: Dashboard["health"]["bot"] | Dashboard["health"]["queue"],
): boolean {
  const state = typeof v === "string" ? v : v.state;
  return state === "running";
}

function healthDetail(
  v: Dashboard["health"]["bot"] | Dashboard["health"]["queue"],
  ok: string,
  off: string,
  starting: string,
): string {
  const state = typeof v === "string" ? v : v.state;
  if (state === "running") return ok;
  if (state === "starting") return starting;
  if (typeof v === "object" && v.state === "error") return v.detail;
  return off;
}

function cronTime(expr: string | undefined): string | null {
  const p = expr?.trim().split(/\s+/);
  if (!p || p.length !== 5) return null;
  const [m, h] = p as [string, string];
  if (/^\d+$/.test(m) && /^\d+$/.test(h)) return fmtClock(`${h}:${m}`);
  return null;
}

/** Halftone dots in the current text colour. */
const dots = (size = 9, r = 1.15): CSSProperties => ({
  backgroundImage: `radial-gradient(currentColor ${r}px, transparent ${r + 0.3}px)`,
  backgroundSize: `${size}px ${size}px`,
});

// ---------------------------------------------------------------- hero

/** 948, 12.4k, 1.2M. */
export function fmtCount(n: number): string {
  if (n < 10_000) return n.toLocaleString("en-US");
  if (n < 1_000_000)
    return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export type HeroKey = "toApprove" | "stopped" | "views30d" | "outThisWeek";

/**
 * The number in the big slot. Drafts to approve while there are any; otherwise the next thing worth
 * seeing: stopped posts, then views on the last 30 days of posts, then posts out this week.
 */
export function heroMetric(n: {
  toApprove: number;
  stopped: number;
  views30d: number;
  outThisWeek: number;
}): {
  key: HeroKey;
  value: number;
  label: [string, string];
} {
  if (n.toApprove > 0)
    return {
      key: "toApprove",
      value: n.toApprove,
      label: [n.toApprove === 1 ? "Draft" : "Drafts", "to approve"],
    };
  if (n.stopped > 0)
    return {
      key: "stopped",
      value: n.stopped,
      label: [n.stopped === 1 ? "Post" : "Posts", "stopped"],
    };
  if (n.views30d > 0)
    return { key: "views30d", value: n.views30d, label: ["Views", "30 days"] };
  if (n.outThisWeek > 0)
    return {
      key: "outThisWeek",
      value: n.outThisWeek,
      label: [n.outThisWeek === 1 ? "Post" : "Posts", "out this week"],
    };
  return { key: "toApprove", value: 0, label: ["Drafts", "to approve"] };
}

function IssueHero({
  toApprove,
  stopped,
  outThisWeek,
  views30d,
  nextOut,
  actions,
}: {
  /** Drafts in review, waiting on the user's approval. */
  toApprove: number;
  /** Posts that stopped and need the user. */
  stopped: number;
  outThisWeek: number;
  views30d: number;
  nextOut: string | null;
  actions: ReactNode;
}) {
  const reduce = useReducedMotion();
  const hero = heroMetric({ toApprove, stopped, views30d, outThisWeek });
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: appTz(),
      hour: "2-digit",
      hour12: false,
    }).format(new Date()),
  );
  const greeting =
    hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return (
    <section
      aria-label="Today's issue"
      className="relative -mx-4 overflow-hidden bg-accent text-accent-ink sm:mx-0 sm:rounded-[28px]"
    >
      {/* halftone field drifting slowly */}
      <motion.div
        aria-hidden
        className="pointer-events-none absolute -right-10 -top-10 h-[130%] w-[70%] text-accent-ink/25"
        style={{
          ...dots(11, 1.6),
          maskImage: "radial-gradient(closest-side, black, transparent)",
          WebkitMaskImage: "radial-gradient(closest-side, black, transparent)",
        }}
        animate={
          reduce ? undefined : { backgroundPosition: ["0px 0px", "44px 22px"] }
        }
        transition={{ duration: 9, repeat: Infinity, ease: "linear" }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-accent-deep/40 [mask-image:linear-gradient(to_top,black,transparent)]"
      />

      <div className="relative grid grid-cols-1 gap-6 px-5 pb-5 pt-5 sm:px-8 sm:pt-7 lg:grid-cols-[minmax(0,1fr)_260px] lg:gap-10">
        <div className="min-w-0">
          <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-ink/80">
            <span>Today's issue</span>
            <span aria-hidden className="h-px flex-1 bg-accent-ink/30" />
            <span>{greeting}</span>
          </div>
          <div className="mt-2 flex items-end gap-3 sm:gap-5">
            <span
              className="font-display text-[148px] font-black leading-[0.76] tracking-[-0.06em] sm:text-[208px]"
              style={compressed}
            >
              <CountUp
                value={hero.value}
                format={(v) => fmtCount(Math.round(v))}
              />
            </span>
            <div className="pb-3 sm:pb-5">
              <div
                className="font-display text-[30px] font-black uppercase leading-[0.86] tracking-[-0.03em] sm:text-[44px]"
                style={condensed}
              >
                {hero.label[0]}
                <br />
                {hero.label[1]}
              </div>
              <HiTag className="mt-2">
                {hero.key === "stopped"
                  ? "needs you"
                  : stopped
                    ? `${stopped} stopped`
                    : toApprove
                      ? "waiting on you"
                      : "all clear"}
              </HiTag>
            </div>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-x-6 self-end border-t border-accent-ink/30 text-[13px] sm:grid-cols-2 lg:grid-cols-1">
          {[
            {
              key: "outThisWeek",
              k: "Out this week",
              v: `${outThisWeek} ${outThisWeek === 1 ? "post" : "posts"}`,
            },
            { key: "views30d", k: "Views, 30 days", v: fmtCount(views30d) },
            {
              key: "nextOut",
              k: "Next out",
              v: nextOut ?? "Nothing scheduled",
            },
          ]
            .filter((r) => r.key !== hero.key)
            .map((r) => (
              <div
                key={r.k}
                className="flex items-baseline justify-between gap-3 border-b border-accent-ink/20 py-2"
              >
                <dt className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-accent-ink/70">
                  {r.k}
                </dt>
                <dd className="font-semibold tabular-nums">{r.v}</dd>
              </div>
            ))}
        </dl>
      </div>
      <div className="relative flex flex-wrap items-center gap-2 border-t border-accent-ink/20 px-5 py-3 sm:px-8">
        {actions}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- story card

const PLATES = [
  { plate: "bg-ink text-bg", dots: "text-bg/20", sub: "text-bg/60" },
  {
    plate: "bg-accent text-accent-ink",
    dots: "text-accent-ink/25",
    sub: "text-accent-ink/70",
  },
  { plate: "bg-hi text-hi-ink", dots: "text-hi-ink/15", sub: "text-hi-ink/60" },
] as const;

/** Light text over a darkened photo. */
const PHOTO_PLATE = {
  plate: "bg-black text-white",
  dots: "",
  sub: "text-white/80",
} as const;

function StoryCard({
  story,
  position,
  total,
}: {
  story: Story;
  position: number;
  total: number;
}) {
  const base = PLATES[story.id % PLATES.length]!;
  // The source's own picture, when it has one that loads; the coloured plate otherwise.
  const [imageFailed, setImageFailed] = useState(false);
  const image = story.imageUrl && !imageFailed ? story.imageUrl : null;
  const p = image ? PHOTO_PLATE : base;
  return (
    <article className="flex h-full flex-col overflow-hidden rounded-[28px] border border-line bg-panel shadow-card">
      <div
        className={cx(
          "relative h-[40%] min-h-40 shrink-0 overflow-hidden",
          p.plate,
        )}
      >
        {image ? (
          <>
            <img
              src={image}
              alt=""
              aria-hidden
              referrerPolicy="no-referrer"
              decoding="async"
              draggable={false}
              onError={() => setImageFailed(true)}
              className="absolute inset-0 h-full w-full select-none object-cover"
            />
            <div
              aria-hidden
              className="absolute inset-0 bg-[linear-gradient(to_top,rgb(0_0_0/0.82),rgb(0_0_0/0.35)_55%,rgb(0_0_0/0.45))]"
            />
          </>
        ) : (
          <div
            aria-hidden
            className={cx("absolute inset-0", p.dots)}
            style={{
              ...dots(9, 1.2),
              maskImage: "linear-gradient(115deg, transparent 25%, black 80%)",
              WebkitMaskImage:
                "linear-gradient(115deg, transparent 25%, black 80%)",
            }}
          />
        )}
        <div className="relative flex h-full flex-col justify-between p-5">
          <div
            className={cx(
              "flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-[0.16em]",
              p.sub,
            )}
          >
            <span>
              No. {position} of {total}
            </span>
            <span>
              {story.sourceCount}{" "}
              {story.sourceCount === 1 ? "source" : "sources"} ·{" "}
              {fmtRelative(story.firstSeenAt)}
            </span>
          </div>
          <div className="flex items-end justify-between gap-3">
            <div
              className={cx(
                "max-w-[60%] text-[11px] font-semibold uppercase leading-snug tracking-[0.12em]",
                p.sub,
              )}
            >
              {story.topicTags.slice(0, 3).join(" / ")}
            </div>
            <div className="flex items-start">
              <span
                className="font-display text-[104px] font-black leading-[0.74] tracking-[-0.06em]"
                style={compressed}
              >
                {story.score ?? "?"}
              </span>
              <span
                className={cx(
                  "ml-1 mt-1 text-[11px] font-bold uppercase tracking-[0.1em]",
                  p.sub,
                )}
              >
                score
              </span>
            </div>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-5">
        <h3
          className="line-clamp-4 font-display text-[27px] font-extrabold leading-[0.98] tracking-[-0.025em] text-ink"
          style={condensed}
        >
          {story.title}
        </h3>
        {story.scoreReason && (
          <p className="mt-2.5 line-clamp-3 text-[13.5px] leading-relaxed text-ink-2">
            {story.scoreReason}
          </p>
        )}
        {story.angle && (
          <div className="mt-auto border-t border-line pt-3">
            <p className="line-clamp-2 text-[13px] leading-snug text-ink">
              <HiTag className="mr-1.5 align-[1px]">Angle</HiTag>
              {story.angle}
            </p>
          </div>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- details sheet

/** "Your angle" on a story, with an Edit button. Saving also updates a draft that's still being written from it. */
export function AngleEditor({
  storyId,
  angle,
}: {
  storyId: number;
  angle: string | null | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(angle ?? "");
  useEffect(() => {
    if (!editing) setText(angle ?? "");
  }, [angle, editing]);
  const save = useAction((v: string) => api.editStoryAngle(storyId, v), {
    success: (r) =>
      r.draftIds.length
        ? "Angle saved. The draft being written from this story uses it too."
        : "Angle saved. It's used when this story is written up.",
    invalidate: [["story", storyId], ["dashboard"], ["stories"], ["posts"]],
    onSuccess: () => setEditing(false),
  });
  const changed = text.trim() !== (angle ?? "").trim();
  return (
    <div>
      <div className="mb-1 flex items-center gap-2">
        <HiTag>Your angle</HiTag>
        {!editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="ml-auto inline-flex items-center gap-1 text-[12.5px] font-semibold text-muted hover:text-ink"
          >
            <Pencil className="size-3.5" /> {angle ? "Edit" : "Add your angle"}
          </button>
        )}
      </div>
      {editing ? (
        <div className="space-y-2">
          <Textarea
            aria-label="Your angle"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            maxLength={1000}
            autoFocus
            placeholder="What you'd add from your own builds or experience"
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setText(angle ?? "");
                setEditing(false);
              }}
              disabled={save.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={save.isPending}
              disabled={!changed}
              onClick={() => save.mutate(text)}
            >
              Save angle
            </Button>
          </div>
        </div>
      ) : angle ? (
        <p className="leading-relaxed text-ink">{angle}</p>
      ) : (
        <p className="text-[13.5px] text-muted">No angle yet.</p>
      )}
    </div>
  );
}

function StoryDetails({ story }: { story: Story }) {
  const q = useQuery({
    queryKey: ["story", story.id],
    queryFn: () => api.story(story.id),
  });
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="font-display text-[44px] font-black leading-none tracking-[-0.05em] text-ink"
          style={compressed}
        >
          {story.score ?? "?"}
        </span>
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
          relevance
        </span>
        <span className="flex-1" />
        {story.topicTags.map((t) => (
          <span
            key={t}
            className="rounded-[8px] border border-line px-2 py-0.5 text-[12px] text-ink-2"
          >
            {t}
          </span>
        ))}
      </div>
      {story.summary && (
        <p className="text-[15px] leading-relaxed text-ink">
          <Marked text={story.summary} phrases={story.highlights} />
        </p>
      )}
      {story.scoreReason && (
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
            Why it made the list
          </div>
          <p className="leading-relaxed">{story.scoreReason}</p>
        </div>
      )}
      <AngleEditor storyId={story.id} angle={q.data?.angle ?? story.angle} />
      <div>
        <div className="mb-2 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
          Sources <span className="h-px flex-1 bg-line" />
        </div>
        {q.isPending && <Spinner />}
        {q.isError && <ErrorBox error={q.error} />}
        {q.data && (
          <ul className="divide-y divide-line">
            {q.data.items.map((i) => (
              <li key={i.id} className="py-2.5">
                <a
                  href={i.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="group flex items-start gap-2 text-ink"
                >
                  <ExternalLink className="mt-1 size-3.5 shrink-0 text-faint group-hover:text-accent" />
                  <span className="min-w-0">
                    <span className="text-[14px] font-medium group-hover:text-accent group-hover:underline">
                      {i.title}
                    </span>
                    <span className="block text-[12px] text-muted">
                      {[
                        i.sourceName,
                        (() => {
                          try {
                            return new URL(i.url).hostname.replace(
                              /^www\./,
                              "",
                            );
                          } catch {
                            return null;
                          }
                        })(),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </a>
              </li>
            ))}
            {q.data.items.length === 0 && (
              <li className="py-2 text-[13px] text-muted">
                No source items saved for this story.
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- deck controls

function RoundButton({
  label,
  onClick,
  disabled,
  className,
  children,
  size = "md",
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
  size?: "sm" | "md" | "lg";
}) {
  const reduce = useReducedMotion();
  return (
    <motion.button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      whileTap={reduce || disabled ? undefined : { scale: 0.88 }}
      whileHover={reduce || disabled ? undefined : { y: -2 }}
      transition={{ type: "spring", stiffness: 500, damping: 26 }}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-35",
        size === "lg" && "size-[68px]",
        size === "md" && "size-12",
        size === "sm" && "size-10",
        className,
      )}
    >
      {children}
    </motion.button>
  );
}

/** The last swipe, waiting to be sent, with a shrinking fuse. */
function PendingStrip({ d, onUndo }: { d: Decision; onUndo: () => void }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      className="relative mx-auto mt-4 flex max-w-sm items-center gap-3 overflow-hidden rounded-full border border-line bg-panel py-1.5 pl-4 pr-1.5 text-[13px]"
    >
      <span
        className={cx(
          "text-[10.5px] font-bold uppercase tracking-[0.14em]",
          d.dir === "right" ? "text-accent" : "text-danger",
        )}
      >
        {d.dir === "right" ? "Picked" : "Skipped"}
      </span>
      <span className="min-w-0 flex-1 truncate text-ink-2">
        {d.story.title}
      </span>
      <Button
        size="sm"
        variant="ink"
        onClick={onUndo}
        icon={<CornerUpLeft className="size-3.5" />}
      >
        Undo
      </Button>
      {!reduce && d.state === "pending" && (
        <motion.span
          key={d.story.id}
          aria-hidden
          className={cx(
            "absolute bottom-0 left-0 h-[2px] origin-left",
            d.dir === "right" ? "bg-accent" : "bg-danger",
          )}
          initial={{ width: "100%" }}
          animate={{ width: "0%" }}
          transition={{ duration: COMMIT_MS / 1000, ease: "linear" }}
        />
      )}
    </motion.div>
  );
}

// ---------------------------------------------------------------- end state

function EndState({
  decisions,
  onUndo,
  canUndo,
}: {
  decisions: Decision[];
  onUndo: () => void;
  canUndo: boolean;
}) {
  const reduce = useReducedMotion();
  const picks = decisions.filter((d) => d.dir === "right");
  const skipped = decisions.length - picks.length;
  useEffect(() => buzz([10, 60, 20]), []);
  const steps = [
    {
      t: "Research and first draft",
      d: "Postroom reads every source and writes the article and each platform post in your voice. A few minutes.",
    },
    {
      t: "You review",
      d: "The draft lands on Telegram and under On your desk. Edit anything, or ask for a rewrite.",
    },
    {
      t: "Slide to approve",
      d: "Each platform goes out at its next slot. Nothing posts without your approval.",
    },
  ];
  return (
    <motion.section
      aria-live="polite"
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 20, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 260, damping: 26 }}
      className="relative overflow-hidden rounded-[28px] border border-line bg-panel"
    >
      <div className="relative border-b border-line px-5 pb-6 pt-6 sm:px-7">
        {picks.length > 0 && (
          <motion.div
            aria-hidden
            initial={
              reduce ? { opacity: 0 } : { opacity: 0, scale: 2.6, rotate: -30 }
            }
            animate={{ opacity: 1, scale: 1, rotate: -12 }}
            transition={{
              type: "spring",
              stiffness: 520,
              damping: 22,
              delay: 0.25,
            }}
            className="absolute right-4 top-5 rounded-[10px] border-[4px] border-accent px-2.5 pb-0.5 pt-1 font-display text-[34px] font-black leading-none text-accent sm:right-7"
            style={condensed}
          >
            PICKED
          </motion.div>
        )}
        <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
          Shortlist done
        </div>
        <h2
          className="mt-2 max-w-[80%] font-display text-[46px] font-black leading-[0.86] tracking-[-0.04em] text-ink sm:text-[60px]"
          style={condensed}
        >
          {picks.length === 0
            ? "Nothing picked today."
            : picks.length === 1
              ? "That's today's pick."
              : "That's today's picks."}
        </h2>
        <p className="mt-3 text-[13.5px] text-muted">
          {picks.length} picked, {skipped} skipped.
          {canUndo && (
            <button
              type="button"
              onClick={onUndo}
              className="ml-2 font-semibold text-ink underline decoration-hi decoration-[3px] underline-offset-4"
            >
              Undo the last one
            </button>
          )}
        </p>
      </div>

      {picks.length > 0 ? (
        <>
          <ul className="divide-y divide-line">
            {picks.map((d) => (
              <li
                key={d.story.id}
                className="flex items-center gap-4 px-5 py-4 sm:px-7"
              >
                <span
                  className="font-display text-[34px] font-black leading-none tracking-[-0.05em] text-accent"
                  style={compressed}
                >
                  {d.story.score ?? "?"}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-2 text-[15px] font-semibold leading-snug text-ink">
                    {d.story.title}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[12.5px] text-muted">
                    {d.state === "done" ? (
                      <StatusChip status="drafting" />
                    ) : (
                      <>
                        <Spinner className="size-3.5" />{" "}
                        {d.state === "pending"
                          ? "Going to the press in a moment"
                          : "Sending"}
                      </>
                    )}
                  </div>
                </div>
                {d.postId && (
                  <Link
                    to={`/posts/${d.postId}`}
                    className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink transition hover:bg-accent-deep"
                  >
                    Open the draft <ArrowRight className="size-4" />
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <motion.ol
            initial="hidden"
            animate="show"
            variants={stagger}
            className="grid grid-cols-1 border-t border-line sm:grid-cols-3 sm:divide-x sm:divide-line"
          >
            {steps.map((s, i) => (
              <motion.li
                key={s.t}
                variants={rise}
                className="border-b border-line px-5 py-5 last:border-b-0 sm:border-b-0 sm:px-6"
              >
                <div
                  className="font-display text-[54px] font-black leading-[0.8] tracking-[-0.05em] text-ink/15"
                  style={compressed}
                >
                  0{i + 1}
                </div>
                <div className="mt-2 text-[14.5px] font-semibold text-ink">
                  {s.t}
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-muted">
                  {s.d}
                </p>
              </motion.li>
            ))}
          </motion.ol>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3 px-5 py-5 sm:px-7">
          <p className="flex-1 text-[14px] text-ink-2">
            Every story was skipped. Look through the Inbox, or write about
            something of your own below.
          </p>
          <Link
            to="/inbox"
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[13px] font-semibold text-ink transition hover:border-ink"
          >
            Open the Inbox <ArrowRight className="size-4" />
          </Link>
        </div>
      )}
    </motion.section>
  );
}

// ---------------------------------------------------------------- side columns

function DeskList({
  posts,
  onSelect,
  selectedId,
}: {
  posts: Dashboard["today"]["inReview"];
  onSelect?: (id: number) => void;
  selectedId?: number | null;
}) {
  return (
    <section>
      <SectionHead
        right={
          <Link
            to="/posts"
            className="font-semibold text-ink hover:text-accent"
          >
            {posts.length > 0
              ? `${posts.length} here · All posts`
              : "All posts"}
          </Link>
        }
      >
        On your desk
      </SectionHead>
      {posts.length === 0 ? (
        <p className="py-4 text-[13.5px] text-muted">
          Nothing to review. When a draft is ready it shows up here and on
          Telegram.
        </p>
      ) : (
        <motion.ul
          initial="hidden"
          animate="show"
          variants={stagger}
          className="divide-y divide-line border-b border-line"
        >
          {posts.slice(0, 10).map((p) =>
            p.status === "failed" ? (
              <motion.li key={p.id} variants={rise} className="py-3.5">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <StatusChip status={p.status} />
                  <span className="text-[11.5px] text-faint">
                    {fmtRelative(p.updatedAt)}
                  </span>
                </div>
                <Link
                  to={`/posts/${p.id}`}
                  className="line-clamp-2 font-display text-[20px] font-extrabold leading-[1.02] tracking-[-0.02em] text-ink transition-colors hover:text-accent"
                  style={condensed}
                >
                  {p.title || p.seed || `Post #${p.id}`}
                </Link>
                <p className="mt-1.5 text-[13px] leading-snug text-danger">
                  {stopReason(p.error)}
                </p>
                <div className="mt-2.5">
                  <StoppedActions postId={p.id} error={p.error} />
                </div>
              </motion.li>
            ) : (
              <motion.li key={p.id} variants={rise}>
                <Link
                  to={`/posts/${p.id}`}
                  aria-current={selectedId === p.id ? "true" : undefined}
                  onClick={(e) => {
                    if (!onSelect) return;
                    e.preventDefault();
                    onSelect(p.id);
                  }}
                  className={cx(
                    "group flex items-start gap-3 py-3.5 transition-colors",
                    selectedId === p.id && "-mx-2 rounded-[14px] bg-hi/25 px-2",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex flex-wrap items-center gap-2">
                      <StatusChip status={p.status} />
                      {p.quality && (
                        <span className="text-[11.5px] font-semibold tabular-nums text-muted">
                          Q {p.quality.overall}
                        </span>
                      )}
                      <span className="text-[11.5px] text-faint">
                        {fmtRelative(p.updatedAt)}
                      </span>
                    </div>
                    <div
                      className="line-clamp-2 font-display text-[20px] font-extrabold leading-[1.02] tracking-[-0.02em] text-ink transition-colors group-hover:text-accent"
                      style={condensed}
                    >
                      {p.title || p.seed || `Post #${p.id}`}
                    </div>
                    {p.status === "drafting" && p.progress && (
                      <div className="mt-2 max-w-sm">
                        <div className="text-[12px] text-muted">
                          <span className="font-semibold text-accent">
                            {p.progress.current ?? "Between steps"}
                          </span>
                          , step{" "}
                          {Math.min(p.progress.done + 1, p.progress.total)} of{" "}
                          {p.progress.total}
                        </div>
                        <div className="mt-1 h-1 overflow-hidden rounded-full bg-bg-2">
                          <div
                            className="h-full rounded-full bg-accent transition-[width] duration-700"
                            style={{
                              width: `${Math.round((p.progress.done / p.progress.total) * 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}
                    {p.platforms && p.platforms.length > 0 && (
                      <div className="mt-2 flex gap-1">
                        {p.platforms.map((pl) => (
                          <PlatformMark key={pl} platform={pl} />
                        ))}
                      </div>
                    )}
                  </div>
                  <ArrowRight className="mt-6 size-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-accent" />
                </Link>
              </motion.li>
            ),
          )}
        </motion.ul>
      )}
    </section>
  );
}

function weekday(d: string | null): string {
  if (!d) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: appTz(),
    weekday: "short",
  }).format(new Date(d));
}

/** One row per post: its publications in time order. */
function groupByPost(items: Dashboard["today"]["scheduled"]) {
  const by = new Map<number, Dashboard["today"]["scheduled"]>();
  for (const p of items) by.set(p.postId, [...(by.get(p.postId) ?? []), p]);
  return [...by.values()]
    .map((pubs) => {
      const sorted = [...pubs].sort((a, b) =>
        (a.runAt ?? "").localeCompare(b.runAt ?? ""),
      );
      return { first: sorted[0]!, pubs: sorted };
    })
    .sort((a, b) => (a.first.runAt ?? "").localeCompare(b.first.runAt ?? ""));
}

function GoingOut({ items }: { items: Dashboard["today"]["scheduled"] }) {
  const today = localDayKey(new Date());
  return (
    <section>
      <SectionHead
        right={
          <Link
            to="/queue"
            className="font-semibold text-ink hover:text-accent"
          >
            Queue
          </Link>
        }
      >
        Going out
      </SectionHead>
      {items.length === 0 ? (
        <p className="py-4 text-[13.5px] text-muted">
          Nothing scheduled. Approved posts appear here with the time each
          platform goes out ({tzLabel()} time).
        </p>
      ) : (
        <motion.ol
          initial="hidden"
          animate="show"
          variants={stagger}
          className="relative"
        >
          <span
            aria-hidden
            className="absolute bottom-3 left-[52px] top-3 w-px bg-line-strong"
          />
          {groupByPost(items)
            .slice(0, 5)
            .map((g) => {
              const p = g.first;
              const sameDay = localDayKey(p.runAt) === today;
              const last = g.pubs[g.pubs.length - 1]!;
              return (
                <motion.li
                  key={p.postId}
                  variants={rise}
                  className="relative flex items-start gap-4 py-2.5"
                >
                  <div className="w-[62px] shrink-0 text-right">
                    <div
                      className="whitespace-nowrap font-display text-[19px] font-black leading-none tabular-nums tracking-[-0.03em] text-ink"
                      style={condensed}
                    >
                      {fmtTime(p.runAt).split(" ")[0]}
                      <span className="ml-0.5 text-[10px] tracking-normal">
                        {fmtTime(p.runAt).split(" ")[1]}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-faint">
                      {sameDay ? "today" : weekday(p.runAt)}
                    </div>
                  </div>
                  <span
                    aria-hidden
                    className={cx(
                      "relative z-10 mt-1.5 size-2.5 shrink-0 rounded-full ring-4 ring-bg",
                      g.pubs.some((x) => x.status === "publishing")
                        ? "bg-warn"
                        : "bg-accent",
                    )}
                  />
                  <Link
                    to={`/posts/${p.postId}`}
                    className="group min-w-0 flex-1"
                  >
                    <div className="truncate text-[13.5px] font-medium text-ink group-hover:text-accent">
                      {p.postTitle || `Post #${p.postId}`}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                      {g.pubs.map((x) => (
                        <PlatformMark
                          key={x.id}
                          platform={x.platform}
                          className="size-5 text-[9px]"
                        />
                      ))}
                      <span className="tabular-nums">
                        {g.pubs.length === 1
                          ? platformLabel(p.platform)
                          : `last at ${fmtTime(last.runAt)}`}
                      </span>
                      {p.dryRun && (
                        <span className="text-faint">· dry run</span>
                      )}
                    </div>
                  </Link>
                </motion.li>
              );
            })}
        </motion.ol>
      )}
    </section>
  );
}

/** How the last 7 days went against the 7 before, and the next step that follows. */
function LastWeek() {
  const a = useQuery({
    queryKey: ["analytics", "14"],
    queryFn: () => api.analytics(14),
    staleTime: 5 * 60_000,
  });
  const top = useQuery({
    queryKey: ["analytics", "7"],
    queryFn: () => api.analytics(7),
    staleTime: 5 * 60_000,
  });
  if (!a.data) return null;
  const { current, viewsChange } = comparePeriods(a.data.series, 7);
  const best = top.data?.topPosts?.[0];
  const change = fmtChange(viewsChange);
  return (
    <section>
      <SectionHead
        right={
          <Link
            to="/published"
            className="font-semibold text-ink hover:text-accent"
          >
            Results
          </Link>
        }
      >
        Last 7 days
      </SectionHead>
      {current.views === 0 ? (
        <p className="py-4 text-[13.5px] text-muted">
          No views counted yet. Numbers come in 2 hours, a day and a week after
          each post goes out.
        </p>
      ) : (
        <>
          <div className="flex items-end gap-3">
            <span
              className="font-display text-[56px] font-black leading-[0.8] tracking-[-0.05em] text-ink tabular-nums"
              style={compressed}
            >
              {fmtNum(current.views)}
            </span>
            <div className="pb-1 text-[12.5px] leading-tight">
              <div className="font-semibold uppercase tracking-[0.12em] text-[10.5px] text-muted">
                views
              </div>
              {change && (
                <div
                  className={cx(
                    "font-semibold",
                    change.startsWith("up")
                      ? "text-ok"
                      : change.startsWith("down")
                        ? "text-danger"
                        : "text-muted",
                  )}
                >
                  {change} on the week before
                </div>
              )}
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 border-t border-line text-[13px]">
            <div className="flex items-baseline justify-between gap-3 border-b border-line py-2">
              <dt className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">
                Engaged
              </dt>
              <dd className="font-semibold tabular-nums">
                {fmtRate(current.rate) || "0%"}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 border-b border-line py-2">
              <dt className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">
                Went out
              </dt>
              <dd className="font-semibold tabular-nums">{current.posts}</dd>
            </div>
          </dl>
          {best && (
            <Link
              to={`/posts/${best.postId}`}
              className="group mt-3 block text-[13px] leading-snug text-muted"
            >
              Best:{" "}
              <span className="font-semibold text-ink group-hover:text-accent">
                {best.title}
              </span>{" "}
              <span className="tabular-nums">
                ({fmtNum(best.impressions)} views)
              </span>
            </Link>
          )}
        </>
      )}
    </section>
  );
}

function PressCheck({ health }: { health: Dashboard["health"] }) {
  const items = [
    {
      k: "Posting",
      v: health.dryRun ? "Test mode" : "Live",
      d: health.dryRun
        ? "Nothing is really posted"
        : "Approved posts go out for real",
      tone: health.dryRun ? "warn" : "ok",
    },
    {
      k: "Kill switch",
      v: health.killSwitch ? "On" : "Off",
      d: health.killSwitch ? "All publishing is stopped" : "Publishing allowed",
      tone: health.killSwitch ? "danger" : "ok",
    },
    {
      k: "Telegram",
      v: healthOk(health.bot)
        ? "Connected"
        : health.bot === "starting"
          ? "Starting"
          : health.bot === "error"
            ? "Problem"
            : "Off",
      d: healthDetail(
        health.bot,
        "Cards and alerts arrive",
        "No bot token set, so no cards arrive",
        "Connecting to Telegram",
      ),
      tone: healthOk(health.bot)
        ? "ok"
        : health.bot === "starting" || health.bot === "off"
          ? "warn"
          : "danger",
    },
    {
      k: "Job queue",
      v: health.paused
        ? "Paused"
        : healthOk(health.queue)
          ? "Running"
          : health.queue.state === "off"
            ? "Off"
            : "Problem",
      d: health.paused
        ? "Picks and publishing wait until you resume"
        : healthDetail(
            health.queue,
            health.queue.state === "running" && health.queue.failed > 0
              ? `${health.queue.failed} failed jobs to look at`
              : "Schedules are running",
            "Jobs are switched off on this server",
            "Starting",
          ),
      tone: health.paused ? "warn" : healthOk(health.queue) ? "ok" : "danger",
    },
  ] as const;
  return (
    <section>
      <SectionHead>Press check</SectionHead>
      <motion.dl
        initial="hidden"
        animate="show"
        variants={stagger}
        className="grid grid-cols-2 border-y border-line"
      >
        {items.map((i, n) => (
          <motion.div
            key={i.k}
            variants={rise}
            className={cx(
              "py-3",
              n % 2 === 0 ? "border-r border-line pr-3" : "pl-4",
              n < 2 && "border-b border-line",
            )}
          >
            <dt className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">
              <span
                className={cx(
                  "size-1.5 rounded-full",
                  i.tone === "ok" && "bg-ok",
                  i.tone === "warn" && "bg-warn",
                  i.tone === "danger" && "bg-danger",
                )}
              />
              {i.k}
            </dt>
            <dd>
              <div
                className={cx(
                  "mt-1 font-display text-[22px] font-black uppercase leading-none tracking-[-0.02em]",
                  i.tone === "danger" ? "text-danger" : "text-ink",
                )}
                style={condensed}
              >
                {i.tone === "warn" ? (
                  <span className="bg-hi px-1 text-hi-ink">{i.v}</span>
                ) : (
                  i.v
                )}
              </div>
              <div className="mt-1 text-[12px] leading-snug text-muted">
                {i.d}
              </div>
            </dd>
          </motion.div>
        ))}
      </motion.dl>
    </section>
  );
}

function Spend({ spend }: { spend: Dashboard["spend"] }) {
  return (
    <section>
      <SectionHead
        right={
          <Link
            to="/usage"
            className="font-semibold text-ink hover:text-accent"
          >
            Usage
          </Link>
        }
      >
        AI spend
      </SectionHead>
      <div className="flex items-end gap-3">
        <span
          className="font-display text-[64px] font-black leading-[0.8] tracking-[-0.05em] text-ink"
          style={compressed}
        >
          <CountUp value={spend.day} format={(n) => fmtUsd(n)} />
        </span>
        <span className="pb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
          today
        </span>
      </div>
      <div className="mt-4 space-y-3.5">
        {[
          { label: "Today", value: spend.day, max: spend.dailyBudget },
          { label: "This month", value: spend.month, max: spend.monthlyBudget },
        ].map((r) => (
          <div key={r.label}>
            <div className="mb-1.5 flex items-baseline justify-between text-[12.5px]">
              <span className="font-medium text-ink-2">{r.label}</span>
              <span className="tabular-nums">
                <span className="font-semibold text-ink">
                  {fmtUsd(r.value)}
                </span>
                <span className="text-muted"> of {fmtUsd(r.max, 0)}</span>
              </span>
            </div>
            <Meter value={r.value} max={r.max} />
          </div>
        ))}
      </div>
    </section>
  );
}

function WriteAbout() {
  // Other pages can hand over a starting idea, like "Write a follow-up" on Published.
  const [params, setParams] = useSearchParams();
  const handed = params.get("write");
  const [seed, setSeed] = useState(handed ?? "");
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!handed) return;
    setSeed(handed);
    box.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    const next = new URLSearchParams(params);
    next.delete("write");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handed]);
  const nav = useNavigate();
  const create = useAction((s: string) => api.createPost(s), {
    success: "Started. Research and the first draft take a few minutes.",
    invalidate: [["dashboard"], ["posts"]],
    onSuccess: (r) => {
      setSeed("");
      nav(`/posts/${r.postId}`);
    },
  });
  return (
    <section id="write-about" ref={box}>
      <SectionHead>Write about</SectionHead>
      <h3
        className="font-display text-[30px] font-black uppercase leading-[0.9] tracking-[-0.03em] text-ink"
        style={condensed}
      >
        Got your <span className="bg-hi px-1 text-hi-ink">own</span> story?
      </h3>
      <p className="mb-3 mt-2 text-[13px] leading-relaxed text-muted">
        Paste a link or describe an idea, like something you built this week.
        Postroom researches it and drafts everything.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (seed.trim()) create.mutate(seed.trim());
        }}
      >
        <Textarea
          rows={3}
          aria-label="Idea or link"
          value={seed}
          onChange={(e) => setSeed(e.target.value)}
          placeholder="https://... or: How I back up my homelab Postgres every night"
        />
        <div className="mt-3 flex justify-end">
          <Button
            type="submit"
            variant="primary"
            disabled={!seed.trim()}
            loading={create.isPending}
            icon={<PenLine className="size-4" />}
          >
            Start a post
          </Button>
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------- shortlist (deck + decisions)

function Shortlist({
  shortlist,
  runAt,
  onBuild,
  building,
  onRemaining,
  deckRef,
  onCurrent,
  onOpen,
}: {
  shortlist: Story[];
  /** When the morning shortlist runs, in the app's time zone. */
  runAt?: string | null;
  onBuild: () => void;
  building: boolean;
  onRemaining: (n: number) => void;
  /** The deck's controls, for the detail pane's Pick and Skip buttons. */
  deckRef?: RefObject<SwipeDeckHandle | null>;
  /** The card on top of the deck (null when the deck is done). */
  onCurrent?: (s: Story | null) => void;
  /** Two-pane mode: details open in the pane instead of a sheet. */
  onOpen?: (s: Story) => void;
}) {
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [returning, setReturning] = useState<{
    key: string;
    dir: "left" | "right";
  } | null>(null);
  const [detail, setDetail] = useState<Story | null>(null);
  const ownDeck = useRef<SwipeDeckHandle>(null);
  const deck = deckRef ?? ownDeck;
  const timers = useRef(new Map<number, number>());
  const decisionsRef = useRef(decisions);
  decisionsRef.current = decisions;

  const patch = (id: number, p: Partial<Decision>) =>
    setDecisions((ds) =>
      ds.map((d) => (d.story.id === id ? { ...d, ...p } : d)),
    );
  const drop = (id: number) =>
    setDecisions((ds) => ds.filter((d) => d.story.id !== id));

  const pick = useAction((id: number) => api.pickStory(id), {
    success: "Picked. Drafting has started.",
    invalidate: [["dashboard"], ["stories"]],
    onSuccess: (r, id) => patch(id, { state: "done", postId: r.postId }),
    onError: (_e, id) => drop(id),
  });
  const skip = useAction((id: number) => api.skipStory(id), {
    invalidate: [["dashboard"], ["stories"]],
    onSuccess: (_r, id) => patch(id, { state: "done" }),
    onError: (_e, id) => drop(id),
  });
  const actions = useRef({ pick, skip });
  actions.current = { pick, skip };

  function commit(id: number) {
    const t = timers.current.get(id);
    if (t !== undefined) window.clearTimeout(t);
    timers.current.delete(id);
    const d = decisionsRef.current.find((x) => x.story.id === id);
    if (!d || d.state !== "pending") return;
    patch(id, { state: "sending" });
    if (d.dir === "right") actions.current.pick.mutate(id);
    else actions.current.skip.mutate(id);
  }

  // Leaving the page sends anything still waiting.
  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const [id, t] of map) {
        window.clearTimeout(t);
        const d = decisionsRef.current.find((x) => x.story.id === id);
        if (d?.state === "pending")
          (d.dir === "right"
            ? actions.current.pick
            : actions.current.skip
          ).mutate(id);
      }
      map.clear();
    };
  }, []);

  function onSwipe(story: Story, dir: "left" | "right") {
    setReturning(null);
    setDecisions((ds) => [
      ...ds.filter((d) => d.story.id !== story.id),
      { story, dir, state: "pending" },
    ]);
    timers.current.set(
      story.id,
      window.setTimeout(() => commit(story.id), COMMIT_MS),
    );
  }

  const last = decisions[decisions.length - 1];
  const canUndo = !!last && last.state === "pending";
  function undo() {
    if (!last || last.state !== "pending") return;
    const t = timers.current.get(last.story.id);
    if (t !== undefined) window.clearTimeout(t);
    timers.current.delete(last.story.id);
    setReturning({ key: String(last.story.id), dir: last.dir });
    drop(last.story.id);
    buzz(6);
  }

  const decided = new Set(decisions.map((d) => d.story.id));
  const remaining = shortlist.filter((s) => !decided.has(s.id));
  const total = remaining.length + decisions.length;
  const position = decisions.length + 1;
  useEffect(
    () => onRemaining(remaining.length),
    [remaining.length, onRemaining],
  );
  const top = remaining[0] ?? null;
  const onCurrentRef = useRef(onCurrent);
  onCurrentRef.current = onCurrent;
  useEffect(() => onCurrentRef.current?.(top), [top]);

  if (shortlist.length === 0 && decisions.length === 0) {
    return (
      <div className="rounded-[28px] border border-dashed border-line-strong">
        <Empty
          title="No shortlist yet"
          action={
            <Button
              variant="primary"
              icon={<Play className="size-4" />}
              loading={building}
              onClick={onBuild}
            >
              Build the shortlist
            </Button>
          }
        >
          A fresh shortlist comes {runAt ? `at ${runAt}` : "each morning"} on
          weekdays, and it refills as you pick or skip. Nothing new scores high
          enough right now, so build one by hand or browse the Inbox.
        </Empty>
      </div>
    );
  }

  return (
    <>
      <AnimatePresence mode="wait" initial={false}>
        {remaining.length > 0 ? (
          <motion.div
            key="deck"
            exit={{
              opacity: 0,
              scale: 0.97,
              transition: { delay: 0.3, duration: 0.2 },
            }}
          >
            <SwipeDeck
              controlRef={deck}
              items={remaining}
              getKey={(s) => String(s.id)}
              returning={returning}
              onSwipe={onSwipe}
              onOpen={(s) => (onOpen ? onOpen(s) : setDetail(s))}
              label="Today's shortlist"
              className="mx-auto h-[500px] w-full max-w-[400px] sm:h-[520px]"
              renderCard={(s, { index }) => (
                <StoryCard
                  story={s}
                  position={position + index}
                  total={total}
                />
              )}
            />
            <div className="mx-auto mt-10 flex max-w-[400px] items-center justify-between px-2">
              <RoundButton
                label="Undo last swipe"
                size="sm"
                onClick={undo}
                disabled={!canUndo}
                className="border border-line-strong text-ink-2 hover:border-ink hover:text-ink"
              >
                <CornerUpLeft className="size-4" />
              </RoundButton>
              <RoundButton
                label="Skip this story"
                size="lg"
                onClick={() => deck.current?.swipe("left")}
                className="border-2 border-danger bg-panel text-danger hover:bg-danger hover:text-accent-ink"
              >
                <X className="size-7" strokeWidth={2.6} />
              </RoundButton>
              <RoundButton
                label="Story details"
                onClick={() => deck.current?.swipe("up")}
                className="border border-line-strong bg-panel text-ink hover:border-ink"
              >
                <Maximize2 className="size-5" strokeWidth={2.4} />
              </RoundButton>
              <RoundButton
                label="Pick this story"
                size="lg"
                onClick={() => deck.current?.swipe("right")}
                className="bg-accent text-accent-ink shadow-card hover:bg-accent-deep"
              >
                <Check className="size-7" strokeWidth={2.8} />
              </RoundButton>
              <span className="w-10 text-center text-[11px] font-semibold tabular-nums text-muted">
                {Math.min(position, total)}/{total}
              </span>
            </div>
            <p className="mt-4 text-center text-[12px] text-muted">
              Swipe right to pick, left to skip, tap a card for details. Arrow
              keys work too.
            </p>
            <AnimatePresence>
              {last && last.state === "pending" && (
                <PendingStrip key={last.story.id} d={last} onUndo={undo} />
              )}
            </AnimatePresence>
          </motion.div>
        ) : (
          <motion.div
            key="end"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
          >
            <EndState decisions={decisions} onUndo={undo} canUndo={canUndo} />
          </motion.div>
        )}
      </AnimatePresence>

      <BottomSheet
        open={!!detail}
        onClose={() => setDetail(null)}
        title={detail?.title}
        footer={
          <>
            <Button
              variant="secondary"
              icon={<X className="size-4" />}
              onClick={() => {
                setDetail(null);
                deck.current?.swipe("left");
              }}
            >
              Skip
            </Button>
            <Button
              variant="primary"
              icon={<Check className="size-4" />}
              onClick={() => {
                setDetail(null);
                deck.current?.swipe("right");
              }}
            >
              Pick this story
            </Button>
          </>
        }
      >
        {detail && <StoryDetails story={detail} />}
      </BottomSheet>
    </>
  );
}

// ---------------------------------------------------------------- detail pane (Fold inner screen)

function StoryPane({
  story,
  onPick,
  onSkip,
}: {
  story: Story;
  onPick: () => void;
  onSkip: () => void;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.article
      key={story.id}
      initial={reduce ? { opacity: 0 } : { opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 26 }}
      aria-label={story.title}
    >
      <div className="border-t-2 border-ink pt-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
        On top of the deck
      </div>
      <h2
        className="mb-4 mt-2 font-display text-[30px] font-black leading-[0.92] tracking-[-0.03em] text-ink"
        style={condensed}
      >
        {story.title}
      </h2>
      <StoryDetails story={story} />
      <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <Button
          variant="secondary"
          icon={<X className="size-4" />}
          onClick={onSkip}
        >
          Skip
        </Button>
        <Button
          variant="primary"
          icon={<Check className="size-4" />}
          onClick={onPick}
        >
          Pick this story
        </Button>
      </div>
    </motion.article>
  );
}

// ---------------------------------------------------------------- next step

type Step = { label: string; to?: string; anchor?: string };

/** The one thing most worth doing now, in order: fix, approve, pick, write. */
function nextStep(today: Dashboard["today"], waiting: number | null): Step {
  const stopped = today.inReview.find((p) => p.status === "failed");
  if (stopped)
    return { label: "Fix the stopped post", to: `/posts/${stopped.id}` };
  const review = today.inReview.filter((p) => p.status === "in_review");
  if (review.length === 1)
    return { label: "Approve your draft", to: `/posts/${review[0]!.id}` };
  if (review.length > 1)
    return {
      label: `Approve ${review.length} drafts`,
      to: `/posts/${review[0]!.id}`,
    };
  if ((waiting ?? today.shortlist.length) > 0)
    return { label: "Pick today's story", anchor: "shortlist" };
  return { label: "Write your own", anchor: "write-about" };
}

function NextStep({ step }: { step: Step }) {
  const cls =
    "inline-flex h-8 items-center gap-1.5 rounded-full bg-accent-ink px-3.5 text-[12.5px] font-semibold text-accent shadow-sm transition hover:brightness-110";
  if (step.to)
    return (
      <Link to={step.to} className={cls}>
        {step.label} <ArrowRight className="size-3.5" />
      </Link>
    );
  return (
    <button
      type="button"
      className={cls}
      onClick={() =>
        document
          .getElementById(step.anchor!)
          ?.scrollIntoView({ behavior: "smooth", block: "start" })
      }
    >
      {step.label} <ArrowRight className="size-3.5" />
    </button>
  );
}

// ---------------------------------------------------------------- page

export function TodayPage() {
  // Every 30 s normally, every 4 s while a post on the desk is drafting so its step line keeps up.
  const q = useQuery({
    queryKey: ["dashboard"],
    queryFn: api.dashboard,
    refetchInterval: (query) =>
      query.state.data?.today.inReview.some((p) => p.status === "drafting")
        ? 4000
        : 30_000,
  });
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: api.settings,
    staleTime: 60_000,
  });
  const accounts = useQuery({
    queryKey: ["accounts"],
    queryFn: api.accounts,
    staleTime: 30_000,
  });
  const guide = useSetupGuide(accounts.data);
  const qc = useQueryClient();
  const run = useAction((job: "ingest" | "shortlist") => api.runJob(job), {
    success: (_r, job) =>
      job === "ingest"
        ? "Fetching sources now. New stories appear in the Inbox shortly."
        : "Building today's shortlist now.",
    invalidate: [["dashboard"]],
  });
  const [waiting, setWaiting] = useState<number | null>(null);
  // Two panes on the Fold inner screen: the deck beside the top story, or a draft you tap.
  const twoPane = useTwoPane();
  const deck = useRef<SwipeDeckHandle>(null);
  const [topStory, setTopStory] = useState<Story | null>(null);
  const [panePost, setPanePost] = useState<number | null>(null);

  const refresh = () =>
    Promise.all([
      q.refetch(),
      qc.invalidateQueries({ queryKey: ["stories"] }),
      qc.invalidateQueries({ queryKey: ["accounts"] }),
      qc.invalidateQueries({ queryKey: ["queue"] }),
    ]);
  const runAt = cronTime(settings.data?.schedule.shortlistCron);
  const building = run.isPending && run.variables === "shortlist";

  return (
    <PullToRefresh onRefresh={refresh}>
      <h1 className="sr-only">Today</h1>
      {q.isPending && <Loading label="Setting today's type" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      <AnimatePresence initial={false}>
        {guide.visible && accounts.data && (
          <motion.div
            key="setup"
            className="mb-10 overflow-hidden"
            exit={{ opacity: 0, height: 0, marginBottom: 0 }}
            transition={{ type: "spring", stiffness: 260, damping: 26 }}
          >
            <SetupGuide
              accounts={accounts.data}
              dash={q.data}
              onDismiss={guide.dismiss}
            />
          </motion.div>
        )}
      </AnimatePresence>
      {q.data && (
        <div className="space-y-10">
          <IssueHero
            toApprove={
              q.data.today.inReview.filter((p) => p.status === "in_review")
                .length
            }
            stopped={
              q.data.today.inReview.filter((p) => p.status === "failed").length
            }
            outThisWeek={q.data.today.outThisWeek ?? 0}
            views30d={q.data.today.views30d ?? 0}
            nextOut={
              q.data.today.scheduled[0]
                ? `${localDayKey(q.data.today.scheduled[0].runAt) === localDayKey(new Date()) ? "Today" : weekday(q.data.today.scheduled[0].runAt)} ${fmtTime(q.data.today.scheduled[0].runAt)}`
                : null
            }
            actions={
              <>
                <NextStep step={nextStep(q.data.today, waiting)} />
                <Button
                  size="sm"
                  variant="onAccent"
                  icon={<Play className="size-3.5" />}
                  loading={run.isPending && run.variables === "ingest"}
                  onClick={() => run.mutate("ingest")}
                >
                  Fetch news
                </Button>
                <Link
                  to="/inbox"
                  className="ml-auto inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent-ink/85 hover:text-accent-ink"
                >
                  All stories <ArrowRight className="size-3.5" />
                </Link>
              </>
            }
          />
          <NotifyNudge />
          <div
            className={
              twoPane
                ? "panes"
                : "grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-12"
            }
          >
            <section
              id="shortlist"
              aria-label="Shortlist"
              className="pane-main min-w-0 scroll-mt-24"
            >
              <SectionHead
                right={
                  <Link
                    to="/inbox"
                    className="font-semibold text-ink hover:text-accent"
                  >
                    Inbox
                  </Link>
                }
              >
                The shortlist
              </SectionHead>
              <Shortlist
                shortlist={q.data.today.shortlist}
                runAt={runAt}
                onBuild={() => run.mutate("shortlist")}
                building={building}
                onRemaining={setWaiting}
                deckRef={deck}
                onCurrent={setTopStory}
                onOpen={
                  twoPane
                    ? (s) => {
                        setPanePost(null);
                        setTopStory(s);
                      }
                    : undefined
                }
              />
            </section>
            {twoPane ? (
              <aside aria-label="Details" className="pane-side min-w-0">
                <AnimatePresence mode="wait" initial={false}>
                  {panePost !== null ? (
                    <PostPeek key={`post-${panePost}`} postId={panePost} />
                  ) : topStory ? (
                    <StoryPane
                      key={`story-${topStory.id}`}
                      story={topStory}
                      onPick={() => deck.current?.swipe("right")}
                      onSkip={() => deck.current?.swipe("left")}
                    />
                  ) : q.data.today.inReview[0] ? (
                    <PostPeek
                      key={`post-${q.data.today.inReview[0].id}`}
                      postId={q.data.today.inReview[0].id}
                    />
                  ) : (
                    <p
                      key="none"
                      className="rounded-[28px] border border-dashed border-line-strong px-5 py-10 text-[13.5px] text-muted"
                    >
                      Pick a story or tap a draft on your desk to see it here.
                    </p>
                  )}
                </AnimatePresence>
              </aside>
            ) : (
              <div className="space-y-10">
                <DeskList posts={q.data.today.inReview} />
                <GoingOut items={q.data.today.scheduled} />
              </div>
            )}
          </div>
          {twoPane && (
            <motion.div layout className="grid grid-cols-2 gap-8">
              <DeskList
                posts={q.data.today.inReview}
                selectedId={panePost}
                onSelect={(id) => {
                  setPanePost(id);
                  buzz(6);
                }}
              />
              <GoingOut items={q.data.today.scheduled} />
            </motion.div>
          )}
          <div className="grid grid-cols-1 gap-10 md:grid-cols-2 lg:grid-cols-3 lg:gap-12">
            <LastWeek />
            <Spend spend={q.data.spend} />
            <PressCheck health={q.data.health} />
            <div className="md:col-span-2 lg:col-span-3">
              <WriteAbout />
            </div>
          </div>
        </div>
      )}
    </PullToRefresh>
  );
}
