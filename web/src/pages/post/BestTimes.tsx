import { motion, useReducedMotion } from "motion/react";
import { Link } from "react-router";
import type { Platform, SuggestedTimes } from "../../api/types";
import { BrandIcon } from "../../components/platform";
import { cx } from "../../components/ui";
import { buzz } from "../../lib/haptics";
import { appTz, fmtTime, platformLabel } from "../../lib/format";

function dayKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: appTz() }).format(d);
}

/** "Today 4:00 PM" or "Wed 9:00 AM": short enough that three fit on one line of a foldable's cover screen. */
export function slotLabel(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const time = fmtTime(d);
  if (dayKey(d) === dayKey(new Date(now))) return `Today ${time}`;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: appTz(), weekday: "short" }).format(d)} ${time}`;
}

const TYPE_WORDS: Record<SuggestedTimes["postType"], string> = {
  news: "Fresh news, so the picks lean early.",
  analysis: "Analysis keeps a day or two, so the picks can wait for a stronger hour.",
  evergreen: "Evergreen, so the picks are the strongest hours this week.",
};

export function audienceWords(a: SuggestedTimes["audience"]): string {
  const names = a.filter((z) => z.weight > 0).map((z) => z.label);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One line under the picks: what the times rest on, so the user can judge them. */
export function basisLine(s: SuggestedTimes, platforms: Platform[]): string {
  const own = platforms.reduce((n, p) => n + (s.ownPosts[p] ?? 0), 0);
  const readers = `readers in ${audienceWords(s.audience)}${s.audienceConfirmed ? "" : " (a guess for now)"}`;
  if (own === 0) return `Based on 2026 studies of millions of posts, for ${readers}. Your own results take over as your posts go out.`;
  return `Based on your ${own} published ${own === 1 ? "post" : "posts"} and 2026 studies of millions of posts, for ${readers}.`;
}

export function BestTimes(props: {
  suggested: SuggestedTimes;
  platforms: Platform[];
  choice: Partial<Record<Platform, number>>;
  onChoose: (p: Platform, i: number) => void;
}) {
  const { suggested, platforms, choice, onChoose } = props;
  const reduce = useReducedMotion();
  const rows = platforms.filter((p) => (suggested.platforms[p]?.length ?? 0) > 0);
  if (rows.length === 0) return null;
  return (
    <div className="pt-3" data-testid="best-times">
      <p className="text-[12px] leading-snug text-muted">{TYPE_WORDS[suggested.postType]}</p>
      <ul className="mt-2 divide-y divide-line">
        {rows.map((p) => {
          const opts = suggested.platforms[p]!;
          const idx = Math.min(choice[p] ?? 0, opts.length - 1);
          const picked = opts[idx]!;
          return (
            <li key={p} className="py-2">
              <div className="flex items-center gap-2">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-panel-3 text-ink-2" title={platformLabel(p)} aria-label={platformLabel(p)}>
                  <BrandIcon id={p} className="size-3.5" />
                </span>
                <div className="grid min-w-0 flex-1 grid-cols-3 gap-0.5" role="radiogroup" aria-label={`${platformLabel(p)} time`}>
                  {opts.map((o, i) => (
                    <button
                      key={o.at}
                      type="button"
                      role="radio"
                      aria-checked={i === idx}
                      onClick={() => {
                        buzz(5);
                        onChoose(p, i);
                      }}
                      className={cx(
                        "relative z-0 h-7 min-w-0 whitespace-nowrap rounded-full px-1 text-[12px] font-semibold tabular-nums transition-colors",
                        i === idx ? "text-accent-ink" : "text-muted hover:text-ink",
                      )}
                    >
                      {i === idx && (
                        <motion.span
                          layoutId={`best-${p}`}
                          className="absolute inset-0 -z-10 rounded-full bg-accent"
                          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }}
                        />
                      )}
                      {slotLabel(o.at)}
                    </button>
                  ))}
                </div>
              </div>
              <p className="mt-0.5 line-clamp-3 pl-8 text-[11.5px] leading-snug text-muted">
                {picked.source !== "research" && <span className="mr-1 rounded bg-hi px-1 text-[10px] font-bold uppercase tracking-wide text-hi-ink">your data</span>}
                {picked.reason}
              </p>
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-[11.5px] leading-snug text-faint">
        {basisLine(suggested, rows)}{" "}
        <Link to="/settings#settings-schedule" className="font-semibold text-muted underline-offset-2 hover:text-ink hover:underline">
          {suggested.audienceConfirmed ? "Change readers" : "Set your readers"}
        </Link>
      </p>
    </div>
  );
}
