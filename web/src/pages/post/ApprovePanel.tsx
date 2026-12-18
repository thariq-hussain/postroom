import { useEffect, useId, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  CalendarClock,
  Check,
  CircleCheck,
  FlaskConical,
  OctagonX,
  Send,
  ShieldCheck,
  TriangleExclamationPoint,
  Undo2,
} from "lucide-react";
import type {
  Approval,
  Platform,
  PubSummary,
  SuggestedTimes,
  Variant,
} from "../../api/types";
import { BestTimes } from "./BestTimes";
import { PLATFORMS } from "../../api/types";
import { Callout, StatusChip, cx } from "../../components/ui";
import { ManageLiveButton } from "../../components/LivePostSheet";
import { PlatformMark } from "../../components/platform";
import { SlideToApprove } from "../../components/motion/SlideToApprove";
import { buzz } from "../../lib/haptics";
import { needsReapproval, showDryRunTag } from "../../lib/publications";
import { PubProgress } from "../../components/PubProgress";
import { Kicker, fieldCls } from "./bits";

import { earliestSlot } from "../../lib/schedule";
import {
  appTz,
  fmtDateTime,
  fromLocalInput,
  platformLabel,
  toLocalInput,
  tzLabel,
} from "../../lib/format";
import { BrandIcon } from "../../components/platform";

export type ScheduleMode = "best" | "next" | "now" | "custom";

export type ApprovePanelProps = {
  variants: Pick<Variant, "platform" | "enabled">[];
  approvals: Approval[];
  publications: PubSummary[];
  postStatus: string;
  /** Global DRY_RUN on the server. */
  dryRun: boolean;
  killSwitch: boolean;
  /** settings.platforms.live: real posting per platform. */
  live: Record<string, boolean>;
  /** settings.platforms.enabled: platform switched on at all. */
  platformEnabled: Record<string, boolean>;
  slots: Record<string, string[]>;
  /** Best times per platform, with the reason for each. Missing while loading or if it fails: fixed slots then. */
  suggested?: SuggestedTimes | null;
  hardFailures?: string[];
  busy?: boolean;
  /** New images are being made right now: approving would be refused (and void at once), so wait. */
  imagesWorking?: boolean;
  onApprove: (input: {
    platforms: Platform[];
    at?: string;
    times?: Partial<Record<Platform, string>>;
  }) => void;
  onRevoke?: () => void;
};

function listWords(xs: string[]): string {
  if (xs.length <= 1) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/** The sentence under the Approve button that says exactly what will happen. */
export function describeApproval(input: {
  platforms: Platform[];
  mode: ScheduleMode;
  customIso: string | null;
  dryRun: boolean;
  killSwitch: boolean;
  live: Record<string, boolean>;
  slots: Record<string, string[]>;
  /** Picked best time per platform (mode "best"). */
  picked?: Partial<Record<Platform, string>>;
}): { headline: string; lines: string[] } {
  const {
    platforms,
    mode,
    customIso,
    dryRun,
    killSwitch,
    live,
    slots,
    picked,
  } = input;
  const names = platforms.map(platformLabel);
  const lines: string[] = [];
  let when = "";
  if (
    mode === "best" &&
    picked &&
    platforms.length > 0 &&
    platforms.every((p) => picked[p])
  ) {
    const times = [...new Set(platforms.map((p) => picked[p]!))];
    when =
      times.length === 1
        ? `at ${fmtDateTime(times[0]!)} (${tzLabel()} time)`
        : "at the times below";
  } else if (mode === "now") when = "right away";
  else if (mode === "custom")
    when = customIso
      ? `at ${fmtDateTime(customIso)} (${tzLabel()} time)`
      : "at the time you pick";
  else when = "at each platform's next posting slot";

  const realPlatforms = platforms.filter((p) => !dryRun && live[p]);
  const dryPlatforms = platforms.filter((p) => dryRun || !live[p]);

  let headline: string;
  if (platforms.length === 0) headline = "Choose at least one platform.";
  else if (dryRun)
    headline = `Test mode: nothing will be posted. Approving runs a dry run for ${listWords(names)} ${when}.`;
  else if (realPlatforms.length === platforms.length)
    headline = `This will publish for real to ${listWords(names)} ${when}.`;
  else if (realPlatforms.length === 0)
    headline = `Nothing will be posted for real: ${listWords(names)} ${platforms.length === 1 ? "is" : "are"} not live yet, so this is a dry run ${when}.`;
  else
    headline = `This will publish for real to ${listWords(realPlatforms.map(platformLabel))} ${when}.`;

  if (!dryRun && realPlatforms.length > 0 && dryPlatforms.length > 0) {
    lines.push(
      `${listWords(dryPlatforms.map(platformLabel))} ${dryPlatforms.length === 1 ? "is" : "are"} not live yet and will only be a dry run.`,
    );
  }
  if (
    mode === "best" &&
    picked &&
    platforms.length > 0 &&
    platforms.every((p) => picked[p])
  ) {
    lines.push(
      `Times (${tzLabel()}): ${platforms.map((p) => `${platformLabel(p)} ${fmtDateTime(picked[p]!)}`).join("; ")}.`,
    );
    // Say so plainly when two or more platforms would go out at the same moment.
    const byTime = new Map<string, Platform[]>();
    for (const p of platforms) {
      const key = new Date(picked[p]!).toISOString();
      byTime.set(key, [...(byTime.get(key) ?? []), p]);
    }
    for (const [at, same] of byTime) {
      if (same.length > 1 && platforms.length > same.length)
        lines.push(
          `${listWords(same.map(platformLabel))} go out together at ${fmtDateTime(at)}.`,
        );
    }
  } else if ((mode === "next" || mode === "best") && platforms.length > 0) {
    const parts = platforms.map((p) => {
      const t = earliestSlot(slots[p]);
      return `${platformLabel(p)} ${t ? fmtDateTime(t) : "(no slot set, goes now)"}`;
    });
    lines.push(`Times (${tzLabel()}): ${parts.join("; ")}.`);
  }
  if (platforms.includes("blog") && platforms.length > 1)
    lines.push(
      "The blog goes first. Socials wait until the article URL is live.",
    );
  if (killSwitch)
    lines.push(
      "The kill switch is on, so nothing goes out until you turn it off in Settings.",
    );
  if (dryRun)
    lines.push(
      "Dry run logs the exact request each platform would get and gives a fake link.",
    );
  return { headline, lines };
}

const OUT_STATUSES: string[] = ["published", "publishing", "unknown"];

const WHEN: [ScheduleMode, string][] = [
  ["best", "Best time"],
  ["now", "Now"],
  ["custom", "Pick a time"],
];

export function ApprovePanel(props: ApprovePanelProps) {
  const {
    variants,
    approvals,
    publications,
    postStatus,
    dryRun,
    killSwitch,
    live,
    platformEnabled,
    slots,
    suggested,
    hardFailures,
    busy,
    imagesWorking,
    onApprove,
    onRevoke,
  } = props;
  const reduce = useReducedMotion();
  const uid = useId();

  const available = useMemo(
    () =>
      PLATFORMS.filter(
        (p) =>
          variants.some((v) => v.platform === p && v.enabled) &&
          platformEnabled[p] !== false,
      ),
    [variants, platformEnabled],
  );
  // A platform that is out (or may be) can't be approved again, and one already queued under the current
  // approval needs nothing more. Only the rest are offered.
  const hasActive = approvals.some((a) => !a.revokedAt);
  const isOut = (p: Platform) =>
    publications.some(
      (x) => x.platform === p && OUT_STATUSES.includes(x.status),
    );
  // A pending row whose content no longer matches its approval (stale) would only fail at its time: its platform
  // is open again, and selected by default.
  const isQueued = (p: Platform) =>
    hasActive &&
    publications.some(
      (x) => x.platform === p && x.status === "pending" && !x.stale,
    );
  const open = available.filter((p) => !isOut(p) && !isQueued(p));
  const [selected, setSelected] = useState<Platform[]>(open);
  const [mode, setMode] = useState<ScheduleMode>("best");
  const [choice, setChoice] = useState<Partial<Record<Platform, number>>>({});
  const [custom, setCustom] = useState(() =>
    toLocalInput(new Date(Date.now() + 2 * 3_600_000)),
  );
  const openKey = open.join(",");
  useEffect(() => {
    setSelected((cur) => {
      const kept = cur.filter((p) => open.includes(p));
      return kept.length > 0 ? kept : open;
    });
  }, [openKey]);

  const active = approvals
    .filter((a) => !a.revokedAt)
    .sort((a, b) => b.approvedAt.localeCompare(a.approvedAt));
  // The live approval no longer matches what is queued: say so instead of "Approved".
  const staleApproval =
    active.length > 0 &&
    publications.some((x) => x.status === "pending" && x.stale);
  // Every platform the live approvals cover, in platform order (none named: the approval covers the whole post).
  const approvedPlatforms = active.some((a) => !a.platform)
    ? []
    : PLATFORMS.filter((p) => active.some((a) => a.platform === p));
  const revokedOnly = approvals.length > 0 && active.length === 0;
  const latestRevoked = approvals
    .filter((a) => a.revokedAt)
    .sort((a, b) => (b.revokedAt ?? "").localeCompare(a.revokedAt ?? ""))[0];
  const published = publications.filter((p) => p.status === "published");
  // Failed because the content changed after approval, with no newer row for that platform since.
  const reapprove = publications.filter(
    (p) =>
      needsReapproval(p) &&
      !publications.some((q) => q.platform === p.platform && q.id > p.id),
  );
  const customIso = mode === "custom" ? fromLocalInput(custom) : null;
  const customInPast =
    mode === "custom" &&
    customIso !== null &&
    new Date(customIso).getTime() < Date.now();
  const drafting = postStatus === "drafting";
  // A platform is being sent right now: approving or revoking waits for its outcome (the server refuses both).
  const sendingNow = publications.some((x) => x.status === "publishing");
  const done = postStatus === "published" || postStatus === "skipped";
  // Nothing left to approve: show where it stands instead of a slider that can only fail.
  const settled = done || (active.length > 0 && open.length === 0);

  // Best time: each platform at its picked suggestion. A platform with no suggestion falls back to its slot.
  const picked = useMemo(() => {
    const out: Partial<Record<Platform, string>> = {};
    for (const p of selected) {
      const opts = suggested?.platforms[p];
      if (opts?.length)
        out[p] = opts[Math.min(choice[p] ?? 0, opts.length - 1)]!.at;
    }
    return out;
  }, [selected, suggested, choice]);
  const desc = describeApproval({
    platforms: selected,
    mode,
    customIso,
    dryRun,
    killSwitch,
    live,
    slots,
    picked,
  });
  // Lines that change what happens stay in view; the schedule and how a dry run works sit behind one tap.
  const keyLines = desc.lines.filter((l) => /not live|kill switch/i.test(l));
  const moreLines = desc.lines.filter((l) => !keyLines.includes(l));
  const [showMore, setShowMore] = useState(false);
  const canApprove =
    !drafting &&
    !imagesWorking &&
    !sendingNow &&
    !done &&
    selected.length > 0 &&
    !(mode === "custom" && (!customIso || customInPast));
  const someReal = !dryRun && selected.some((p) => live[p]);
  const realCount = selected.filter((p) => live[p]).length;

  const more =
    active.length > 0 && !staleApproval ? ` (${selected.length} more)` : "";
  const buttonLabel =
    (dryRun
      ? "Approve test run"
      : someReal
        ? `Approve and publish to ${realCount} ${realCount === 1 ? "platform" : "platforms"}`
        : "Approve dry run") + more;

  const toggle = (p: Platform) => {
    buzz(5);
    setSelected((cur) =>
      cur.includes(p)
        ? cur.filter((x) => x !== p)
        : PLATFORMS.filter((x) => x === p || cur.includes(x)),
    );
  };

  return (
    <section
      aria-labelledby={`${uid}-h`}
      className="overflow-hidden rounded-[28px] border border-line bg-panel shadow-card"
    >
      {/* masthead */}
      <div className="relative overflow-hidden bg-ink px-5 pb-5 pt-4 text-bg">
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] opacity-60">
            Sign off
          </span>
          <span className="h-px flex-1 bg-bg/20" aria-hidden />
          <ShieldCheck className="size-4 opacity-60" aria-hidden />
        </div>
        <h2
          id={`${uid}-h`}
          className="mt-2 font-display text-[40px] font-black uppercase leading-[0.86] tracking-[-0.03em]"
          style={{ fontVariationSettings: '"wdth" 72' }}
        >
          Approve
        </h2>
        <p className="mt-2 max-w-[30ch] text-[13px] leading-snug opacity-70">
          Nothing public goes out without this. Any edit after approval revokes
          it.
        </p>
      </div>

      <div className="space-y-5 p-5">
        <AnimatePresence initial={false}>
          {active.length > 0 && staleApproval && (
            <motion.div
              key="stale"
              initial={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
            >
              <Callout
                tone="warn"
                icon={<TriangleExclamationPoint className="size-4" />}
                title="Approval no longer matches"
              >
                This post changed after it was approved. Approve it again.
              </Callout>
            </motion.div>
          )}
          {active.length > 0 && !staleApproval && (
            <motion.div
              key="ok"
              initial={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
            >
              <Callout
                tone="accent"
                icon={<CircleCheck className="size-4" />}
                title="Approved"
              >
                Approved {fmtDateTime(active[0]!.approvedAt)} via{" "}
                {active[0]!.approvedVia === "telegram" ? "Telegram" : "the web"}
                {approvedPlatforms.length > 0
                  ? ` for ${listWords(approvedPlatforms.map(platformLabel))}`
                  : ""}
                . Editing anything now revokes it.
              </Callout>
            </motion.div>
          )}
        </AnimatePresence>
        {revokedOnly && !done && (
          <Callout
            tone="warn"
            icon={<TriangleExclamationPoint className="size-4" />}
            title="Approval revoked"
          >
            The content changed after you approved it
            {latestRevoked?.revokedAt
              ? ` (${fmtDateTime(latestRevoked.revokedAt)})`
              : ""}
            , so the earlier approval no longer counts and scheduled posts were
            cancelled. Approve again to publish.
          </Callout>
        )}
        {drafting && (
          <Callout tone="info">
            Still drafting. You can approve once the draft and images are ready.
          </Callout>
        )}
        {imagesWorking && !drafting && !done && (
          <Callout tone="info">
            Images are still being made for this post. Approve once they&apos;re
            done.
          </Callout>
        )}
        {sendingNow && !done && (
          <Callout tone="info">
            This post is publishing right now. Approve or revoke once it
            finishes.
          </Callout>
        )}
        {reapprove.length > 0 && !done && (
          <Callout
            tone="warn"
            icon={<TriangleExclamationPoint className="size-4" />}
            title="Approve again"
          >
            {listWords(reapprove.map((p) => platformLabel(p.platform)))}{" "}
            {reapprove.length === 1 ? "was" : "were"} not sent because the post
            changed after you approved it. Retrying can&apos;t help: approve it
            again below.
          </Callout>
        )}
        {hardFailures && hardFailures.length > 0 && (
          <Callout
            tone="danger"
            icon={<TriangleExclamationPoint className="size-4" />}
            title="The critic flagged hard failures"
          >
            {hardFailures.join(" ")}
          </Callout>
        )}

        {publications.length > 0 && (
          <div>
            <Kicker>Publications</Kicker>
            <ul className="mt-2 divide-y divide-line">
              {publications.map((p, i) => (
                <motion.li
                  key={p.id}
                  initial={reduce ? { opacity: 0 } : { opacity: 0, x: -8 }}
                  animate={reduce ? { opacity: 1 } : { opacity: 1, x: 0 }}
                  transition={{ delay: Math.min(i, 10) * 0.03 }}
                  className="flex flex-wrap items-center gap-2.5 py-2 text-[13px]"
                >
                  <PlatformMark
                    platform={p.platform}
                    className="size-5 text-[9.5px]"
                  />
                  <span className="text-ink-2">
                    {platformLabel(p.platform)}
                  </span>
                  <StatusChip status={p.status} />
                  {showDryRunTag(p) && <StatusChip status="dry_run" />}
                  {p.editedAt && p.status === "published" && (
                    <StatusChip status="edited" />
                  )}
                  <span className="ml-auto text-[12px] text-muted">
                    {p.url && p.status !== "deleted" ? (
                      <a
                        href={p.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="font-medium text-accent hover:underline"
                      >
                        Open
                      </a>
                    ) : (
                      fmtDateTime(p.publishedAt ?? p.runAt)
                    )}
                  </span>
                  <ManageLiveButton
                    pub={p}
                    className="h-7 px-2.5 text-[12px]"
                  />
                  <PubProgress
                    p={p}
                    now={Date.now()}
                    defaultOpen={p.status === "publishing"}
                    className="mt-0 basis-full pl-[30px]"
                  />
                </motion.li>
              ))}
            </ul>
            {published.length > 0 && (
              <p className="mt-1 text-[12px] text-muted">
                Already published platforms are not posted again.
              </p>
            )}
          </div>
        )}

        {settled ? (
          <div
            data-testid="approve-settled"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-panel-2 px-4 py-3"
          >
            <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">
              {postStatus === "skipped"
                ? "This post was skipped, so there is nothing to approve."
                : done
                  ? published.length > 0 && published.every((x) => x.dryRun)
                    ? "Every platform finished its test run. Nothing was posted, and nothing is left to approve."
                    : "Every platform has gone out. Nothing is left to approve."
                  : dryRun
                    ? "Every platform is approved for the test run. Nothing is left to approve."
                    : "Every platform is approved and queued or out. Revoke to change platforms or times."}
            </p>
            {active.length > 0 && !done && !sendingNow && onRevoke && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                onClick={() => {
                  buzz(12);
                  onRevoke();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-danger/40 px-3.5 text-[13px] font-semibold text-danger transition hover:bg-danger/10"
              >
                <Undo2 className="size-4" /> Revoke
              </motion.button>
            )}
          </div>
        ) : (
          <>
            <fieldset disabled={drafting || done} className="min-w-0">
              <legend className="contents">
                <Kicker>Platforms</Kicker>
              </legend>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {PLATFORMS.map((p) => {
                  const isAvailable = open.includes(p);
                  const on = selected.includes(p);
                  const reason = isOut(p)
                    ? "already out"
                    : isQueued(p)
                      ? "approved and queued"
                      : !variants.some((v) => v.platform === p)
                        ? "no variant"
                        : platformEnabled[p] === false
                          ? "off in Settings"
                          : !variants.some((v) => v.platform === p && v.enabled)
                            ? "turned off in its tab"
                            : null;
                  return (
                    <motion.button
                      key={p}
                      type="button"
                      disabled={!isAvailable}
                      aria-pressed={on}
                      onClick={() => toggle(p)}
                      title={reason ?? undefined}
                      whileTap={isAvailable ? { scale: 0.95 } : undefined}
                      className={cx(
                        "relative flex h-10 items-center gap-2 rounded-full border pl-1.5 pr-3.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35",
                        on
                          ? "border-ink bg-ink text-bg"
                          : "border-line-strong bg-panel text-muted hover:text-ink",
                      )}
                    >
                      <span
                        className={cx(
                          "relative flex size-7 items-center justify-center rounded-full",
                          on ? "bg-hi text-hi-ink" : "bg-panel-3 text-ink-2",
                        )}
                      >
                        <AnimatePresence initial={false} mode="popLayout">
                          {on ? (
                            <motion.span
                              key="on"
                              initial={
                                reduce
                                  ? { opacity: 0 }
                                  : { scale: 0, rotate: -45 }
                              }
                              animate={
                                reduce
                                  ? { opacity: 1 }
                                  : { scale: 1, rotate: 0 }
                              }
                              exit={reduce ? { opacity: 0 } : { scale: 0 }}
                              transition={{
                                type: "spring",
                                stiffness: 500,
                                damping: 28,
                              }}
                            >
                              <Check className="size-4" strokeWidth={3} />
                            </motion.span>
                          ) : (
                            <motion.span
                              key="off"
                              initial={{ opacity: 0 }}
                              animate={{ opacity: 1 }}
                              exit={{ opacity: 0 }}
                              className="inline-flex size-3.5"
                            >
                              <BrandIcon id={p} className="size-full" />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </span>
                      {platformLabel(p)}
                      {!dryRun && isAvailable && (
                        <span
                          className={cx(
                            "rounded px-1 text-[10px] font-bold uppercase tracking-wide",
                            live[p]
                              ? "bg-danger text-accent-ink"
                              : on
                                ? "text-bg/50"
                                : "text-faint",
                          )}
                        >
                          {live[p] ? "live" : "dry"}
                        </span>
                      )}
                    </motion.button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset disabled={drafting || done} className="min-w-0">
              <legend className="contents">
                <Kicker>When</Kicker>
              </legend>
              <div
                className="mt-2.5 grid grid-cols-3 gap-1 rounded-full border border-line bg-panel-2 p-1"
                role="radiogroup"
                aria-label="When to publish"
              >
                {WHEN.map(([v, l]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={mode === v}
                    onClick={() => setMode(v)}
                    className={cx(
                      "relative z-0 h-9 rounded-full text-[13px] font-semibold transition-colors",
                      mode === v
                        ? "text-accent-ink"
                        : "text-muted hover:text-ink",
                    )}
                  >
                    {mode === v && (
                      <motion.span
                        layoutId={`${uid}-when`}
                        className="absolute inset-0 -z-10 rounded-full bg-accent"
                        transition={
                          reduce
                            ? { duration: 0 }
                            : { type: "spring", stiffness: 420, damping: 34 }
                        }
                      />
                    )}
                    {l}
                  </button>
                ))}
              </div>
              <AnimatePresence initial={false}>
                {mode === "best" && suggested && (
                  <motion.div
                    key="best"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    className="overflow-hidden"
                  >
                    <BestTimes
                      suggested={suggested}
                      platforms={selected}
                      choice={choice}
                      onChoose={(p, i) => setChoice((c) => ({ ...c, [p]: i }))}
                    />
                  </motion.div>
                )}
                {mode === "custom" && (
                  <motion.div
                    key="custom"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    className="overflow-hidden"
                  >
                    <div className="pt-2.5">
                      <input
                        type="datetime-local"
                        value={custom}
                        onChange={(e) => setCustom(e.target.value)}
                        aria-label={`Publish time, ${tzLabel()} time`}
                        className={cx(
                          fieldCls,
                          "h-11 py-0 font-mono text-[14px]",
                        )}
                      />
                      <p
                        className={cx(
                          "mt-1.5 text-[12px]",
                          customInPast ? "text-danger" : "text-muted",
                        )}
                      >
                        {customInPast
                          ? "That time has passed. Pick a time in the future."
                          : `Time is ${tzLabel()} time (${appTz()}). Every selected platform goes out at this time.`}
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </fieldset>

            <div
              data-testid="approve-summary"
              className={cx(
                "border-l-4 py-1 pl-4",
                dryRun
                  ? "border-warn"
                  : someReal
                    ? "border-danger"
                    : "border-line-strong",
              )}
            >
              <div
                className={cx(
                  "flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em]",
                  dryRun
                    ? "text-warn"
                    : someReal
                      ? "text-danger"
                      : "text-muted",
                )}
              >
                {dryRun ? (
                  <FlaskConical className="size-3.5" />
                ) : someReal ? (
                  <Send className="size-3.5" />
                ) : (
                  <CalendarClock className="size-3.5" />
                )}
                {dryRun
                  ? "Test mode"
                  : someReal
                    ? "Goes out for real"
                    : "Dry run"}
              </div>
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={desc.headline}
                  initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
                  exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                  className="mt-1 text-[16px] font-semibold leading-snug text-ink"
                >
                  {desc.headline}
                </motion.p>
              </AnimatePresence>
              {keyLines.length > 0 && (
                <ul className="mt-2 space-y-1 text-[12.5px] leading-relaxed text-ink-2">
                  {keyLines.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              )}
              {moreLines.length > 0 && (
                <>
                  <button
                    type="button"
                    aria-expanded={showMore}
                    onClick={() => setShowMore((v) => !v)}
                    className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                  >
                    {showMore
                      ? "Hide details"
                      : mode === "next" || mode === "best"
                        ? "Times and details"
                        : "Details"}
                  </button>
                  <AnimatePresence initial={false}>
                    {showMore && (
                      <motion.ul
                        initial={
                          reduce ? { opacity: 0 } : { opacity: 0, height: 0 }
                        }
                        animate={
                          reduce
                            ? { opacity: 1 }
                            : { opacity: 1, height: "auto" }
                        }
                        exit={
                          reduce ? { opacity: 0 } : { opacity: 0, height: 0 }
                        }
                        className="mt-1 space-y-1 overflow-hidden text-[12.5px] leading-relaxed text-ink-2"
                      >
                        {moreLines.map((l) => (
                          <li key={l}>{l}</li>
                        ))}
                      </motion.ul>
                    )}
                  </AnimatePresence>
                </>
              )}
            </div>

            {killSwitch && (
              <Callout tone="danger" icon={<OctagonX className="size-4" />}>
                Kill switch is on. Approving records your approval, but nothing
                is published until you turn the kill switch off.
              </Callout>
            )}

            <div className="space-y-2.5">
              <SlideToApprove
                label={busy ? "Approving" : buttonLabel}
                tone={someReal ? "danger" : "accent"}
                disabled={!canApprove || busy}
                onConfirm={() =>
                  onApprove({
                    platforms: selected,
                    at:
                      mode === "now"
                        ? new Date().toISOString()
                        : mode === "custom"
                          ? (customIso ?? undefined)
                          : undefined,
                    ...(mode === "best" && Object.keys(picked).length > 0
                      ? { times: picked }
                      : {}),
                  })
                }
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] text-muted">
                  Slide to the end, or focus it and press Enter.
                </span>
                {active.length > 0 && !sendingNow && onRevoke && (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    onClick={() => {
                      buzz(12);
                      onRevoke();
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full border border-danger/40 px-3.5 text-[13px] font-semibold text-danger transition hover:bg-danger/10"
                  >
                    <Undo2 className="size-4" /> Revoke
                  </motion.button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
