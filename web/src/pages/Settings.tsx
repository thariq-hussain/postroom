import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Lock,
  OctagonX,
  Plus,
  Save,
  Trash,
  TriangleExclamationPoint,
} from "lucide-react";
import { api } from "../api/client";
import { PLATFORMS, type Settings, type SettingsKey } from "../api/types";
import {
  Button,
  Callout,
  ErrorBox,
  Input,
  Label,
  Loading,
  PageHeader,
  Select,
  Textarea,
  cx,
} from "../components/ui";
import { BottomSheet } from "../components/motion/BottomSheet";
import {
  CAPS,
  DISPLAY,
  ISwitch,
  SNAP,
  SOFT,
  SPRING,
  wdth,
} from "../components/motion/IKit";
import { useAction, useHashScroll } from "../lib/hooks";
import { buzz } from "../lib/haptics";
import { cronToWords } from "../lib/cron";
import { fmtClock, platformLabel, tzLabel } from "../lib/format";
import { NotificationsSection } from "../components/PhoneApp";

type SectionProps<K extends SettingsKey> = {
  value: Settings[K];
  onChange: (v: Settings[K]) => void;
};

function lines(v: string[]): string {
  return v.join("\n");
}
function fromLines(s: string): string[] {
  return s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
}
function fromCommas(s: string): string[] {
  return s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Textarea bound to a string[] (one item per line) that keeps what you type until blur. */
function LinesField({
  id,
  label,
  hint,
  value,
  onChange,
  rows = 5,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string[];
  onChange: (v: string[]) => void;
  rows?: number;
}) {
  const [text, setText] = useState(lines(value));
  useEffect(() => setText(lines(value)), [value]);
  return (
    <div>
      <Label htmlFor={id} hint={hint ?? "one per line"}>
        {label}
      </Label>
      <Textarea
        id={id}
        rows={rows}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => onChange(fromLines(text))}
      />
    </div>
  );
}

function CommaField({
  id,
  label,
  hint,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(value.join(", "));
  useEffect(() => setText(value.join(", ")), [value]);
  return (
    <div>
      <Label htmlFor={id} hint={hint ?? "comma separated"}>
        {label}
      </Label>
      <Input
        id={id}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => onChange(fromCommas(text))}
      />
    </div>
  );
}

function NumberField({
  id,
  label,
  hint,
  value,
  onChange,
  step = 1,
  min,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
}) {
  return (
    <div>
      <Label htmlFor={id} hint={hint}>
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) =>
          onChange(e.target.value === "" ? 0 : Number(e.target.value))
        }
      />
    </div>
  );
}

/** A labelled springy switch (same props as the old Toggle row). */
function SwitchRow({
  checked,
  onChange,
  label,
  description,
  tone,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: ReactNode;
  tone?: "accent" | "danger";
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[14.5px] font-medium text-ink">{label}</div>
        {description && (
          <div className="mt-0.5 text-[13px] text-muted">{description}</div>
        )}
      </div>
      <ISwitch
        checked={checked}
        onChange={onChange}
        ariaLabel={label}
        tone={tone}
      />
    </div>
  );
}

// ---------- sections ----------

function ProfileSection({ value, onChange }: SectionProps<"profile">) {
  const set = (patch: Partial<Settings["profile"]>) =>
    onChange({ ...value, ...patch });
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="p-name">Name</Label>
          <Input
            id="p-name"
            value={value.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="p-aud">Audience</Label>
          <Input
            id="p-aud"
            value={value.audience}
            onChange={(e) => set({ audience: e.target.value })}
          />
        </div>
      </div>
      <div>
        <Label htmlFor="p-one" hint="who you are, in one or two sentences">
          One-liner
        </Label>
        <Textarea
          id="p-one"
          rows={2}
          value={value.oneLiner}
          onChange={(e) => set({ oneLiner: e.target.value })}
        />
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[13px] font-medium text-ink-2">Topics</span>
          <span className="text-[12px] text-muted">
            Weight sets how much a topic counts in scoring
          </span>
        </div>
        <ul className="space-y-2.5">
          {value.topics.map((t, i) => (
            <li
              key={i}
              className="rounded-xl border border-line bg-panel-2/60 p-3"
            >
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <Input
                  value={t.name}
                  aria-label={`Topic ${i + 1} name`}
                  onChange={(e) =>
                    set({
                      topics: value.topics.map((x, j) =>
                        j === i ? { ...x, name: e.target.value } : x,
                      ),
                    })
                  }
                  className="sm:flex-1"
                />
                <div className="flex items-center gap-2.5">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={t.weight}
                    aria-label={`Weight for ${t.name}`}
                    onChange={(e) =>
                      set({
                        topics: value.topics.map((x, j) =>
                          j === i
                            ? { ...x, weight: Number(e.target.value) }
                            : x,
                        ),
                      })
                    }
                    className="w-32"
                  />
                  <span className="w-9 font-mono text-[12.5px] tabular-nums text-ink-2">
                    {t.weight.toFixed(2)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      set({ topics: value.topics.filter((_, j) => j !== i) })
                    }
                    className="rounded-md p-1.5 text-muted hover:bg-panel-3 hover:text-danger"
                    aria-label={`Remove ${t.name}`}
                  >
                    <Trash className="size-3.5" />
                  </button>
                </div>
              </div>
              <div className="mt-2">
                <CommaField
                  id={`topic-kw-${i}`}
                  label="Keywords"
                  value={t.keywords}
                  onChange={(kw) =>
                    set({
                      topics: value.topics.map((x, j) =>
                        j === i ? { ...x, keywords: kw } : x,
                      ),
                    })
                  }
                />
              </div>
            </li>
          ))}
        </ul>
        <Button
          size="sm"
          variant="subtle"
          className="mt-2.5"
          icon={<Plus className="size-3.5" />}
          onClick={() =>
            set({
              topics: [
                ...value.topics,
                { name: "New topic", weight: 0.5, keywords: [] },
              ],
            })
          }
        >
          Add topic
        </Button>
      </div>
      <CommaField
        id="p-avoid"
        label="Avoid"
        hint="stories about these are scored down"
        value={value.avoid}
        onChange={(v) => set({ avoid: v })}
      />
      <LinesField
        id="p-voice"
        label="Voice rules"
        value={value.voiceRules}
        onChange={(v) => set({ voiceRules: v })}
        rows={6}
      />
      <LinesField
        id="p-banned"
        label="Banned phrases"
        hint="one per line; drafts with these are flagged and fixed"
        value={value.bannedPhrases}
        onChange={(v) => set({ bannedPhrases: v })}
        rows={6}
      />
      <LinesField
        id="p-proj"
        label="Your own projects"
        hint="the writer may mention these when they fit"
        value={value.ownProjects}
        onChange={(v) => set({ ownProjects: v })}
        rows={4}
      />
    </div>
  );
}

function LockedRow({
  label,
  description,
}: {
  label: string;
  description: string;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <div className="text-sm text-ink">{label}</div>
        <div className="mt-0.5 text-[13px] text-muted">{description}</div>
      </div>
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-ink px-3 py-1 text-[11px] font-bold uppercase tracking-[0.1em] text-bg">
        <Lock className="size-3" /> Always on
      </span>
    </div>
  );
}

function GatesSection({ value, onChange }: SectionProps<"gates">) {
  return (
    <div className="space-y-5">
      <div>
        <div className="text-sm text-ink">Gate 1: picking the story</div>
        <p className="mt-0.5 text-[13px] text-muted">
          Auto takes the top story if you do not tap one in time. Manual waits
          for you.
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-3">
          <div
            role="radiogroup"
            aria-label="Gate 1 mode"
            className="grid w-56 grid-cols-2 gap-1 rounded-full border border-line bg-panel-2 p-1"
          >
            {(["auto", "manual"] as const).map((m) => (
              <motion.button
                key={m}
                type="button"
                role="radio"
                aria-checked={value.pick === m}
                whileTap={{ scale: 0.96 }}
                onClick={() => onChange({ ...value, pick: m })}
                className={cx(
                  "relative h-9 rounded-full text-[13px] font-semibold capitalize",
                  value.pick === m
                    ? "text-accent-ink"
                    : "text-muted hover:text-ink",
                )}
              >
                {value.pick === m && (
                  <motion.span
                    layoutId="gate-pick"
                    transition={SPRING}
                    className="absolute inset-0 rounded-full bg-accent"
                  />
                )}
                <span className="relative">{m}</span>
              </motion.button>
            ))}
          </div>
          {value.pick === "auto" && (
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              Wait
              <Input
                type="number"
                min={5}
                value={value.pickAutoConfirmMinutes}
                onChange={(e) =>
                  onChange({
                    ...value,
                    pickAutoConfirmMinutes: Number(e.target.value),
                  })
                }
                className="h-9 w-20"
                aria-label="Minutes before auto pick"
              />
              minutes before auto-picking
            </label>
          )}
        </div>
      </div>
      <SwitchRow
        checked={value.draftReview}
        onChange={(v) => onChange({ ...value, draftReview: v })}
        label="Gate 2: review the draft before images"
        description="Off by default, because you review everything at the approval step anyway."
      />
      <LockedRow
        label="Gate 3: approve before anything is posted"
        description="Every publish checks for your approval of the exact text and images. This cannot be turned off."
      />
      <LockedRow
        label="Gate 4: approve the newsletter"
        description="The weekly issue never sends without your approval."
      />
    </div>
  );
}

function CronField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="font-mono text-[13px]"
      />
      <p className="mt-1 text-[12.5px] text-accent/90">
        {cronToWords(value)} ({tzLabel()} time)
      </p>
    </div>
  );
}

/** Places a reader audience can be in, west to east. The label is what the app shows (text before " (" is kept). */
const AUDIENCE_ZONES: [string, string][] = [
  // Americas
  ["America/Los_Angeles", "US West"],
  ["America/Denver", "US Mountain"],
  ["America/Chicago", "US Central"],
  ["America/New_York", "US East"],
  ["America/Toronto", "Canada East"],
  ["America/Mexico_City", "Mexico"],
  ["America/Bogota", "Colombia and Peru"],
  ["America/Sao_Paulo", "Brazil"],
  ["America/Argentina/Buenos_Aires", "Argentina"],
  // Europe
  ["Europe/London", "UK and Ireland"],
  ["Europe/Berlin", "Central Europe"],
  ["Europe/Athens", "Eastern Europe"],
  ["Europe/Istanbul", "Turkey"],
  // Africa
  ["Africa/Lagos", "West Africa"],
  ["Africa/Cairo", "Egypt"],
  ["Africa/Nairobi", "East Africa"],
  ["Africa/Johannesburg", "Southern Africa"],
  // Middle East
  ["Asia/Riyadh", "Saudi Arabia, Kuwait, Qatar"],
  ["Asia/Dubai", "UAE and Oman"],
  // South Asia
  ["Asia/Karachi", "Pakistan"],
  ["Asia/Kolkata", "India"],
  ["Asia/Dhaka", "Bangladesh"],
  // East and Southeast Asia
  ["Asia/Jakarta", "Indonesia (Jakarta)"],
  ["Asia/Singapore", "Singapore and Malaysia"],
  ["Asia/Manila", "Philippines"],
  ["Asia/Shanghai", "China"],
  ["Asia/Seoul", "South Korea"],
  ["Asia/Tokyo", "Japan"],
  // Oceania
  ["Australia/Perth", "Australia West"],
  ["Australia/Sydney", "Australia East"],
  ["Pacific/Auckland", "New Zealand"],
];

/** Where the user's readers are, as shares that add up to 100%. Best times read each study's hours in these zones. */
function AudienceField({
  value,
  confirmed,
  onChange,
}: {
  value: Settings["schedule"]["audience"];
  confirmed: boolean;
  onChange: (v: Settings["schedule"]["audience"]) => void;
}) {
  const total = value.reduce((s, z) => s + z.weight, 0);
  const pct = (w: number) => Math.round((total > 0 ? w / total : 0) * 100);
  const update = (
    i: number,
    patch: Partial<Settings["schedule"]["audience"][number]>,
  ) => onChange(value.map((z, j) => (j === i ? { ...z, ...patch } : z)));
  const used = new Set(value.map((z) => z.tz));
  const next = AUDIENCE_ZONES.find(([tz]) => !used.has(tz));
  return (
    <div>
      <div className="mb-1 text-[13px] font-medium text-ink-2">
        Where your readers are
      </div>
      <p className="mb-3 text-[12.5px] text-muted">
        Best times read the posting studies in each place's own hours, weighted
        by these shares.
        {confirmed ? "" : " These are a guess until you change them."}
      </p>
      <ul className="space-y-2">
        {value.map((z, i) => (
          <li key={i} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Select
                aria-label="Place"
                value={z.tz}
                onChange={(e) =>
                  update(i, {
                    tz: e.target.value,
                    label: (
                      AUDIENCE_ZONES.find(
                        ([tz]) => tz === e.target.value,
                      )?.[1] ?? e.target.value
                    ).split(" (")[0]!,
                  })
                }
                className="w-full"
              >
                {AUDIENCE_ZONES.filter(
                  ([tz]) => tz === z.tz || !used.has(tz),
                ).map(([tz, name]) => (
                  <option key={tz} value={tz}>
                    {name}
                  </option>
                ))}
                {!AUDIENCE_ZONES.some(([tz]) => tz === z.tz) && (
                  <option value={z.tz}>{z.label}</option>
                )}
              </Select>
            </div>
            <div className="w-[4.5rem] shrink-0">
              <Input
                aria-label={`Share of readers in ${z.label}`}
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                value={pct(z.weight)}
                onChange={(e) =>
                  update(i, {
                    weight:
                      Math.max(0, Math.min(100, Number(e.target.value) || 0)) /
                      100,
                  })
                }
                className="w-full px-3 text-right tabular-nums"
              />
            </div>
            <span className="text-[13px] text-muted">%</span>
            <button
              type="button"
              aria-label={`Remove ${z.label}`}
              disabled={value.length <= 1}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted hover:text-danger disabled:opacity-30"
            >
              <Trash className="size-4" />
            </button>
          </li>
        ))}
      </ul>
      {next && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Plus className="size-3.5" />}
          className="mt-2"
          onClick={() =>
            onChange([
              ...value,
              { tz: next[0], label: next[1].split(" (")[0]!, weight: 0.1 },
            ])
          }
        >
          Add a place
        </Button>
      )}
    </div>
  );
}

function ScheduleSection({ value, onChange }: SectionProps<"schedule">) {
  const set = (patch: Partial<Settings["schedule"]>) =>
    onChange({ ...value, ...patch });
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <CronField
          id="s-ingest"
          label="Fetch sources"
          value={value.ingestCron}
          onChange={(v) => set({ ingestCron: v })}
        />
        <CronField
          id="s-short"
          label="Send the shortlist"
          value={value.shortlistCron}
          onChange={(v) => set({ shortlistCron: v })}
        />
        <CronField
          id="s-news"
          label="Draft the newsletter"
          value={value.newsletterCron}
          onChange={(v) => set({ newsletterCron: v })}
        />
      </div>
      <p className="text-[12.5px] text-muted">
        Cron format: minute, hour, day of month, month, day of week. For example
        "30 6 * * 1-5" means 6:30 AM on weekdays.
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <NumberField
          id="s-size"
          label="Stories in the shortlist"
          value={value.shortlistSize}
          min={1}
          onChange={(v) => set({ shortlistSize: v })}
        />
        <NumberField
          id="s-min"
          label="Minimum score to shortlist"
          hint="0 to 100"
          value={value.minScoreToShortlist}
          min={0}
          onChange={(v) => set({ minScoreToShortlist: v })}
        />
      </div>
      <AudienceField
        value={value.audience}
        confirmed={value.audienceConfirmed}
        onChange={(audience) => set({ audience, audienceConfirmed: true })}
      />
      <div>
        <div className="mb-2 text-[13px] font-medium text-ink-2">
          Posting slots per platform
        </div>
        <p className="mb-3 text-[12.5px] text-muted">
          Used when a post is approved from Telegram, or when best times can't
          be worked out. Type them in 24-hour {tzLabel()} time, comma separated (18:00 is 6:00 PM).
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {PLATFORMS.map((p) => (
            <CommaField
              key={p}
              id={`slot-${p}`}
              label={platformLabel(p)}
              hint={(value.slots[p] ?? []).map(fmtClock).join(", ")}
              placeholder="09:00, 18:00"
              value={value.slots[p] ?? []}
              onChange={(v) =>
                set({
                  slots: {
                    ...value.slots,
                    [p]: v
                      .filter((x) => /^\d{1,2}:\d{2}$/.test(x))
                      .map((x) => x.padStart(5, "0")),
                  },
                })
              }
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** The kill switch: a full-width red control nobody can miss. Applies at once, no Save. */
function KillSwitch({ on }: { on: boolean }) {
  const reduce = useReducedMotion();
  const kill = useAction((v: boolean) => api.killSwitch(v), {
    success: (_r, v) =>
      v
        ? "Kill switch on. Nothing will be published."
        : "Kill switch off. Approved posts can go out again.",
    invalidate: [["dashboard"], ["settings"]],
    onSuccess: () => buzz([20, 40, 20]),
  });
  return (
    <motion.section
      aria-label="Kill switch"
      layout={!reduce}
      transition={SOFT}
      className={cx(
        "relative mb-10 overflow-hidden rounded-[28px] border-[3px] border-danger",
        on ? "bg-danger text-accent-ink" : "bg-panel text-ink",
      )}
    >
      {!on && (
        <div
          aria-hidden
          className="absolute inset-y-0 left-0 w-3"
          style={{
            backgroundImage:
              "repeating-linear-gradient(135deg, var(--color-danger) 0 8px, transparent 8px 16px)",
          }}
        />
      )}
      <div className="relative flex flex-col gap-5 p-5 pl-7 sm:flex-row sm:items-center sm:justify-between sm:p-7 sm:pl-9">
        <div className="min-w-0">
          <div
            className={cx(
              "flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em]",
              on ? "opacity-90" : "text-danger",
            )}
          >
            <span className="relative flex size-2.5">
              {on && !reduce && (
                <motion.span
                  className="absolute inset-0 rounded-full bg-accent-ink"
                  animate={{ scale: [1, 2.4], opacity: [0.8, 0] }}
                  transition={{ duration: 1.2, repeat: Infinity }}
                />
              )}
              <span
                className={cx(
                  "relative size-2.5 rounded-full",
                  on ? "bg-accent-ink" : "bg-danger",
                )}
              />
            </span>
            Kill switch {on ? "is on" : "is off"}
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={on ? "on" : "off"}
              initial={{ opacity: 0, y: reduce ? 0 : 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reduce ? 0 : -8 }}
              transition={SPRING}
              className={cx(
                DISPLAY,
                "mt-2 text-[2.6rem] font-black uppercase sm:text-6xl",
              )}
              style={wdth(68)}
            >
              {on ? "Publishing stopped" : "Publishing allowed"}
            </motion.div>
          </AnimatePresence>
          <p
            className={cx(
              "mt-2 max-w-xl text-[13.5px] leading-relaxed",
              on ? "opacity-90" : "text-muted",
            )}
          >
            {on
              ? "Nothing goes out, scheduled posts included, until you turn this off."
              : "Stops every publish at once, scheduled ones included."}{" "}
            Takes effect immediately, no Save needed.
          </p>
        </div>
        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          whileHover={reduce ? undefined : { scale: 1.03 }}
          disabled={kill.isPending}
          onClick={() => kill.mutate(!on)}
          aria-pressed={on}
          className={cx(
            "inline-flex h-16 shrink-0 items-center justify-center gap-2.5 rounded-full px-8 font-display text-[18px] font-black uppercase tracking-[0.02em] shadow-card transition-colors disabled:opacity-60",
            on ? "bg-accent-ink text-danger" : "bg-danger text-accent-ink",
          )}
          style={wdth(85)}
        >
          <OctagonX className="size-6" />
          {kill.isPending ? "Working" : on ? "Turn off" : "Stop everything"}
        </motion.button>
      </div>
    </motion.section>
  );
}

function PlatformsSection({
  value,
  onChange,
  dryRun,
}: SectionProps<"platforms"> & { dryRun: boolean }) {
  const [confirmLive, setConfirmLive] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  return (
    <div className="space-y-6">
      {dryRun && (
        <Callout
          tone="warn"
          icon={<TriangleExclamationPoint className="size-4" />}
          title="Test mode is on for the whole server"
        >
          DRY_RUN is set on the server, so nothing posts for real even if a
          platform is live here. Change it in the server environment.
        </Callout>
      )}

      <div className="overflow-hidden rounded-2xl border border-line">
        <div className="grid grid-cols-[1fr_auto_auto] gap-x-6 border-b border-line bg-panel-2 px-4 py-2">
          <span className={CAPS}>Platform</span>
          <span className={cx(CAPS, "w-10 text-center")}>On</span>
          <span className={cx(CAPS, "w-10 text-center")}>Live</span>
        </div>
        {PLATFORMS.map((p) => {
          const live = value.live[p] ?? false;
          const on = value.enabled[p] ?? false;
          return (
            <div
              key={p}
              className={cx(
                "grid grid-cols-[1fr_auto_auto] items-center gap-x-6 border-b border-line px-4 py-3.5 transition-colors last:border-0",
                live && on && "bg-danger/5",
              )}
            >
              <div>
                <div
                  className={cx(
                    DISPLAY,
                    "text-[1.35rem] uppercase",
                    on ? "text-ink" : "text-faint",
                  )}
                  style={wdth(75)}
                >
                  {platformLabel(p)}
                </div>
                <div
                  className={cx(
                    "mt-0.5 text-[12px]",
                    live ? "font-semibold text-danger" : "text-muted",
                  )}
                >
                  {!on
                    ? "Off: never drafted or posted"
                    : live
                      ? dryRun
                        ? "Live, but server test mode wins"
                        : "Posts for real"
                      : "Dry run: logs what it would send"}
                </div>
              </div>
              <ISwitch
                size="sm"
                checked={on}
                ariaLabel={`${platformLabel(p)} on`}
                onChange={(v) =>
                  onChange({ ...value, enabled: { ...value.enabled, [p]: v } })
                }
              />
              <ISwitch
                size="sm"
                tone="danger"
                checked={live}
                ariaLabel={`${platformLabel(p)} live`}
                onChange={(v) => {
                  if (v) {
                    setTyped("");
                    setConfirmLive(p);
                  } else
                    onChange({ ...value, live: { ...value.live, [p]: false } });
                }}
              />
            </div>
          );
        })}
      </div>
      <p className="text-[12.5px] text-muted">
        Turn real posting on one platform at a time, blog first. Live changes
        apply after you Save.
      </p>

      <BottomSheet
        open={confirmLive !== null}
        onClose={() => setConfirmLive(null)}
        title={`Post to ${confirmLive ? platformLabel(confirmLive) : ""} for real?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmLive(null)}>
              Keep dry run
            </Button>
            <Button
              variant="danger"
              disabled={
                typed.trim().toLowerCase() !== (confirmLive ?? "").toLowerCase()
              }
              onClick={() => {
                if (confirmLive)
                  onChange({
                    ...value,
                    live: { ...value.live, [confirmLive]: true },
                  });
                buzz(14);
                setConfirmLive(null);
              }}
            >
              Make it live
            </Button>
          </>
        }
      >
        <Callout
          tone="danger"
          icon={<TriangleExclamationPoint className="size-4" />}
        >
          After you save, every approved post for{" "}
          {confirmLive ? platformLabel(confirmLive) : "this platform"} is
          published publicly under your name. Posts cannot be unsent.
        </Callout>
        <p className="mt-3">
          Make sure the account is connected and checked in Accounts, and that a
          few dry runs looked right.
        </p>
        <div className="mt-3">
          <Label htmlFor="type-confirm">
            Type <span className="font-mono text-ink">{confirmLive}</span> to
            confirm
          </Label>
          <Input
            id="type-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
          />
        </div>
      </BottomSheet>
    </div>
  );
}

const MODEL_ROWS: {
  key: keyof Omit<Settings["models"], "search">;
  label: string;
  hint: string;
}[] = [
  { key: "fast", label: "Fast", hint: "scoring and summaries" },
  { key: "writer", label: "Writer", hint: "research, drafts and the critic" },
  {
    key: "flagship",
    label: "Flagship",
    hint: "articles, critic and newsletter",
  },
  { key: "embeddings", label: "Embeddings", hint: "dedupe and voice samples" },
  { key: "image", label: "Images", hint: "background art" },
];

function ModelsSection({ value, onChange }: SectionProps<"models">) {
  return (
    <div className="space-y-4">
      {MODEL_ROWS.map((r) => (
        <div
          key={r.key}
          className="grid grid-cols-1 gap-2 sm:grid-cols-[160px_160px_1fr] sm:items-end"
        >
          <div className="text-sm text-ink">
            {r.label}
            <div className="text-[12px] text-muted">{r.hint}</div>
          </div>
          <Select
            aria-label={`${r.label} provider`}
            value={value[r.key].provider}
            onChange={(e) =>
              onChange({
                ...value,
                [r.key]: { ...value[r.key], provider: e.target.value },
              })
            }
          >
            {["anthropic", "openai", "gemini", "ollama"].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
          <Input
            aria-label={`${r.label} model`}
            value={value[r.key].model}
            onChange={(e) =>
              onChange({
                ...value,
                [r.key]: { ...value[r.key], model: e.target.value },
              })
            }
            className="font-mono text-[13px]"
          />
        </div>
      ))}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[160px_160px_1fr] sm:items-end">
        <div className="text-sm text-ink">
          Web research
          <div className="text-[12px] text-muted">search during research</div>
        </div>
        <Select
          aria-label="Search provider"
          value={value.search.provider}
          onChange={(e) =>
            onChange({ ...value, search: { provider: e.target.value } })
          }
        >
          {["anthropic", "perplexity"].map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}

const TIERS = [
  { v: "fast", l: "Fast model" },
  { v: "writer", l: "Writer model" },
  { v: "flagship", l: "Flagship model" },
] as const;

function WritingSection({ value, onChange }: SectionProps<"writing">) {
  const rows = [
    { key: "draftTier", label: "Drafts", hint: "the article and its rewrite" },
    { key: "criticTier", label: "Critic", hint: "the checking pass" },
  ] as const;
  return (
    <div className="space-y-4">
      {rows.map((r) => (
        <div
          key={r.key}
          className="grid grid-cols-1 gap-2 sm:grid-cols-[160px_220px] sm:items-end"
        >
          <div className="text-sm text-ink">
            {r.label}
            <div className="text-[12px] text-muted">{r.hint}</div>
          </div>
          <Select
            aria-label={`${r.label} model tier`}
            value={value[r.key]}
            onChange={(e) =>
              onChange({
                ...value,
                [r.key]: e.target.value as (typeof TIERS)[number]["v"],
              })
            }
          >
            {TIERS.map((t) => (
              <option key={t.v} value={t.v}>
                {t.l}
              </option>
            ))}
          </Select>
        </div>
      ))}
      <p className="text-[12.5px] text-muted">
        The tiers map to the models above. The flagship model writes the
        article, checks it and rewrites it. The writer model does the outline
        and the platform versions, and the fast model scores stories.
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[160px_220px] sm:items-end">
        <div className="text-sm text-ink">
          Background art
          <div className="text-[12px] text-muted">paid image generation</div>
        </div>
        <Select
          aria-label="When background art is made"
          value={value.art ?? "approve"}
          onChange={(e) => onChange({ ...value, art: e.target.value as "approve" | "tap" | "draft" })}
        >
          <option value="approve">When I approve</option>
          <option value="tap">Only when I tap Make art</option>
          <option value="draft">While drafting</option>
        </Select>
      </div>
      <p className="text-[12.5px] text-muted">
        Until art is made, the cards use the plain design, so nothing is spent on posts you skip. With "When I
        approve", the art is made as you approve and the post is approved once it&apos;s in, usually within two
        minutes, so the art goes out without a separate look. You can always tap Make art on a post first.
      </p>
      <SwitchRow
        checked={value.readInstagram ?? true}
        onChange={(v) => onChange({ ...value, readInstagram: v })}
        label="Read shared Instagram posts"
        description="When you share an Instagram post to Postroom, it reads the caption, pictures and video from the post's public page without signing in, through Jina's free reader when Instagram turns Postroom away. Instagram's rules don't allow automated reading, and it can stop working if Instagram changes that page. Turn it off to use only the text you share."
      />
    </div>
  );
}

/** Pause: no picks and no publishing until resumed. Gentler than the kill switch; same as /pause on Telegram. */
function PauseRow({ paused }: { paused: boolean }) {
  const pause = useAction((v: boolean) => api.pause(v), {
    success: (_r, v) =>
      v
        ? "Paused. No picks and nothing goes out until you resume."
        : "Resumed. The schedule runs again.",
    invalidate: [["dashboard"], ["settings"]],
    onSuccess: () => buzz(10),
  });
  return (
    <div className="-mt-6 mb-10 flex items-center justify-between gap-4 rounded-[22px] border border-line bg-panel px-5 py-4">
      <div className="min-w-0">
        <div className={cx(CAPS, paused ? "text-warn" : "")}>
          {paused ? "Paused" : "Running"}
        </div>
        <p className="mt-1 text-[13.5px] leading-snug text-ink-2">
          {paused
            ? "The morning shortlist and scheduled posts wait until you resume."
            : "Pause stops picks and publishing for a while, like /pause on Telegram. Nothing is cancelled."}
        </p>
      </div>
      <ISwitch
        checked={paused}
        disabled={pause.isPending}
        onChange={(v) => pause.mutate(v)}
        ariaLabel="Pause the schedule"
      />
    </div>
  );
}

function BudgetsSection({ value, onChange }: SectionProps<"budgets">) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <NumberField
          id="b-day"
          label="Daily budget (USD)"
          hint="over the last 24 hours"
          step={0.5}
          min={0}
          value={value.dailyUsd}
          onChange={(v) => onChange({ ...value, dailyUsd: v })}
        />
        <NumberField
          id="b-month"
          label="Monthly budget (USD)"
          step={1}
          min={0}
          value={value.monthlyUsd}
          onChange={(v) => onChange({ ...value, monthlyUsd: v })}
        />
      </div>
      <p className="text-[13px] leading-relaxed text-muted">
        All AI work stops at either cap. Raising a cap starts the posts it
        stopped again.{" "}
        <Link to="/usage" className="font-semibold text-accent hover:underline">
          See what was spent
        </Link>
      </p>
    </div>
  );
}

function ColorField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <input
          type="color"
          value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-10 w-12 shrink-0 cursor-pointer rounded-lg border border-line bg-panel-2 p-1"
          aria-label={`${label} picker`}
        />
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="font-mono text-[13px]"
        />
      </div>
    </div>
  );
}

function BrandSection({ value, onChange }: SectionProps<"brand">) {
  const set = (patch: Partial<Settings["brand"]>) =>
    onChange({ ...value, ...patch });
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <ColorField
          id="br-bg"
          label="Background"
          value={value.background}
          onChange={(v) => set({ background: v })}
        />
        <ColorField
          id="br-fg"
          label="Text"
          value={value.foreground}
          onChange={(v) => set({ foreground: v })}
        />
        <ColorField
          id="br-ac"
          label="Accent"
          value={value.accent}
          onChange={(v) => set({ accent: v })}
        />
        <ColorField
          id="br-mu"
          label="Muted"
          value={value.muted}
          onChange={(v) => set({ muted: v })}
        />
      </div>
      <div
        className="overflow-hidden rounded-xl border border-line"
        style={{ background: value.background }}
      >
        <div className="px-6 py-7">
          <div
            className="text-[11px] font-semibold uppercase tracking-[0.2em]"
            style={{ color: value.accent }}
          >
            Local AI
          </div>
          <div
            className="mt-2 text-2xl font-bold leading-tight"
            style={{ color: value.foreground, fontFamily: value.fontFamily }}
          >
            How your titles look on every image
          </div>
          <div className="mt-4 text-[12px]" style={{ color: value.muted }}>
            {value.handle}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="br-font">Font</Label>
          <Input
            id="br-font"
            value={value.fontFamily}
            onChange={(e) => set({ fontFamily: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="br-handle">Handle on images</Label>
          <Input
            id="br-handle"
            value={value.handle}
            onChange={(e) => set({ handle: e.target.value })}
          />
        </div>
      </div>
      <div>
        <Label htmlFor="br-variety">Art look</Label>
        <Select
          id="br-variety"
          value={value.imageVariety ?? "mix"}
          onChange={(e) => set({ imageVariety: e.target.value as "mix" | "house" })}
        >
          <option value="mix">Mix it up</option>
          <option value="house">Always my image style</option>
        </Select>
        <p className="mt-1.5 text-[12.5px] text-muted">
          With Mix it up, each new art takes a different look (photograph, collage, 3D, print, painting and more)
          and a matching card layout, and avoids the looks and ideas used most recently.
        </p>
      </div>
      <div>
        <Label htmlFor="br-style" hint={value.imageVariety === "house" ? "added to every image prompt" : "used when Art look is your style"}>
          Image style
        </Label>
        <Textarea
          id="br-style"
          rows={3}
          value={value.imageStyle}
          onChange={(e) => set({ imageStyle: e.target.value })}
        />
      </div>
      <CommaField
        id="br-never"
        label="Never in images"
        value={value.imageNever}
        onChange={(v) => set({ imageNever: v })}
      />
    </div>
  );
}

function BlogSection({ value, onChange }: SectionProps<"blog">) {
  const set = (patch: Partial<Settings["blog"]>) =>
    onChange({ ...value, ...patch });
  const text = (k: keyof Settings["blog"], label: string, hint?: string) => (
    <div>
      <Label htmlFor={`blog-${k}`} hint={hint}>
        {label}
      </Label>
      <Input
        id={`blog-${k}`}
        value={String(value[k])}
        onChange={(e) =>
          set({ [k]: e.target.value } as Partial<Settings["blog"]>)
        }
        className="font-mono text-[13px]"
      />
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {text("siteUrl", "Site URL")}
        {text("repo", "Repo", "owner/name")}
        {text("branch", "Branch")}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {text("articlePathTemplate", "Article path", "{slug}")}
        {text("imagePathTemplate", "Image path", "{slug}")}
        {text("articleUrlTemplate", "Article URL", "{siteUrl} {slug}")}
        {text("imageUrlTemplate", "Image URL", "{siteUrl} {slug}")}
      </div>
      <div>
        <Label
          htmlFor="blog-fm"
          hint="{title} {description} {slug} {date} {tags}"
        >
          Frontmatter template
        </Label>
        <Textarea
          id="blog-fm"
          rows={8}
          value={value.frontmatterTemplate}
          onChange={(e) => set({ frontmatterTemplate: e.target.value })}
          className="font-mono text-[12.5px]"
        />
      </div>
      <div className="sm:w-64">
        <NumberField
          id="blog-wait"
          label="Wait for the site to go live"
          hint="minutes"
          value={value.waitForLiveMinutes}
          min={1}
          onChange={(v) => set({ waitForLiveMinutes: v })}
        />
      </div>
    </div>
  );
}

function NewsletterSection({ value, onChange }: SectionProps<"newsletter">) {
  const set = (patch: Partial<Settings["newsletter"]>) =>
    onChange({ ...value, ...patch });
  return (
    <div className="space-y-4">
      <SwitchRow
        checked={value.enabled}
        onChange={(v) => set({ enabled: v })}
        label="Weekly newsletter"
        description="Draft an issue every week from what you published."
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <Label htmlFor="nl-name">Newsletter name</Label>
          <Input
            id="nl-name"
            value={value.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="nl-from">From email</Label>
          <Input
            id="nl-from"
            type="email"
            value={value.fromEmail}
            onChange={(e) => set({ fromEmail: e.target.value })}
          />
        </div>
        <CommaField
          id="nl-lists"
          label="Listmonk list ids"
          value={value.listIds.map(String)}
          onChange={(v) =>
            set({
              listIds: v
                .map(Number)
                .filter((n) => Number.isInteger(n) && n > 0),
            })
          }
          placeholder="3, 7"
        />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="nl-test" hint="tests go only here">Test address</Label>
          <Input
            id="nl-test"
            type="email"
            placeholder="you@example.com"
            value={value.testEmail}
            onChange={(e) => set({ testEmail: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="nl-sig" hint="blank uses your first name">Signature</Label>
          <Input
            id="nl-sig"
            value={value.signature}
            onChange={(e) => set({ signature: e.target.value })}
          />
        </div>
      </div>
      <div>
        <Label htmlFor="nl-signoff" hint="the line above your name">Sign-off</Label>
        <Input
          id="nl-signoff"
          value={value.signoff}
          onChange={(e) => set({ signoff: e.target.value })}
        />
      </div>
    </div>
  );
}

// ---------- page ----------

const SECTIONS: {
  key: SettingsKey;
  label: string;
  title: string;
  subtitle: string;
}[] = [
  {
    key: "profile",
    label: "Profile",
    title: "Profile and voice",
    subtitle: "What you write about, for whom, and how it should sound.",
  },
  {
    key: "gates",
    label: "Gates",
    title: "Approval gates",
    subtitle: "Where Postroom stops and waits for you.",
  },
  {
    key: "schedule",
    label: "Schedule",
    title: "Schedule",
    subtitle: "When jobs run and when each platform posts.",
  },
  {
    key: "platforms",
    label: "Platforms",
    title: "Platforms",
    subtitle: "Which platforms are used and which post for real.",
  },
  {
    key: "models",
    label: "Models",
    title: "Models",
    subtitle: "Which AI model does which job.",
  },
  {
    key: "writing",
    label: "Writing",
    title: "Writing",
    subtitle: "Which model tier drafts and which one checks the draft.",
  },
  {
    key: "budgets",
    label: "Budgets",
    title: "Budgets",
    subtitle: "Spending caps for AI calls.",
  },
  {
    key: "brand",
    label: "Brand",
    title: "Brand",
    subtitle: "Colors, fonts and image style for every generated image.",
  },
  {
    key: "blog",
    label: "Blog",
    title: "Blog",
    subtitle: "Where articles are committed and how the files look.",
  },
  {
    key: "newsletter",
    label: "Newsletter",
    title: "Newsletter",
    subtitle: "The weekly issue sent through Listmonk.",
  },
  {
    key: "notifications",
    label: "Phone app",
    title: "Phone app and notifications",
    subtitle:
      "Install Postroom on your phone and choose what it tells you. The switches for this device act at once; quiet hours save with Save.",
  },
];

function SectionEditor<K extends SettingsKey>({
  k,
  meta,
  server,
  render,
  prepare = (v) => v,
}: {
  k: K;
  meta: (typeof SECTIONS)[number];
  server: Settings[K];
  render: (value: Settings[K], onChange: (v: Settings[K]) => void) => ReactNode;
  /** Adjust the value right before saving (e.g. keep the live kill switch state). */
  prepare?: (v: Settings[K]) => Settings[K];
}) {
  const [value, setValue] = useState<Settings[K]>(server);
  const [dirty, setDirty] = useState(false);
  const reduce = useReducedMotion();
  useEffect(() => {
    if (!dirty) setValue(server);
  }, [server, dirty]);
  const save = useAction((v: Settings[K]) => api.putSetting(k, prepare(v)), {
    success: "Settings saved.",
    invalidate: [["settings"], ["dashboard"]],
    onSuccess: () => {
      buzz(10);
      setDirty(false);
    },
  });
  const n = SECTIONS.findIndex((s) => s.key === k) + 1;
  return (
    <section
      id={`settings-${k}`}
      aria-labelledby={`settings-${k}-title`}
      className="scroll-mt-28 fold:scroll-mt-4"
    >
      <div className="sticky top-[calc(3rem+env(safe-area-inset-top))] z-20 -mx-4 border-b-2 border-ink bg-bg/92 px-4 py-2.5 backdrop-blur fold:top-[env(safe-area-inset-top)] fold:-mx-2 fold:px-2">
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] tabular-nums text-faint">
            {String(n).padStart(2, "0")}
          </span>
          <h2 id={`settings-${k}-title`} className={cx(CAPS, "text-ink")}>
            {meta.title}
          </h2>
          <span aria-hidden className="h-px flex-1 bg-line" />
          <AnimatePresence initial={false}>
            {dirty && (
              <motion.div
                key="dirty"
                initial={{ opacity: 0, x: reduce ? 0 : 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: reduce ? 0 : 10 }}
                transition={SNAP}
                className="flex items-center gap-2"
              >
                <span className="hidden rounded-[6px] bg-hi px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.08em] text-hi-ink sm:inline">
                  Unsaved
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setValue(server);
                    setDirty(false);
                  }}
                >
                  Discard
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
          <Button
            variant="primary"
            size="sm"
            disabled={!dirty}
            loading={save.isPending}
            icon={<Save className="size-3.5" />}
            onClick={() => save.mutate(value)}
            aria-label={`Save ${meta.title}`}
          >
            Save
          </Button>
        </div>
      </div>
      <p className="mt-3 max-w-2xl text-[13.5px] text-muted">{meta.subtitle}</p>
      <div className="mt-4 rounded-[28px] border border-line bg-panel p-4 sm:p-6">
        {render(value, (v) => {
          setValue(v);
          setDirty(true);
        })}
      </div>
    </section>
  );
}

function JumpNav({ active }: { active: SettingsKey }) {
  const reduce = useReducedMotion();
  return (
    <nav
      aria-label="Settings sections"
      className="mb-8 flex flex-wrap gap-1 pb-1"
    >
      {SECTIONS.map((s) => (
        <motion.a
          key={s.key}
          href={`#settings-${s.key}`}
          whileTap={{ scale: 0.95 }}
          onClick={(e) => {
            e.preventDefault();
            document
              .getElementById(`settings-${s.key}`)
              ?.scrollIntoView({
                behavior: reduce ? "auto" : "smooth",
                block: "start",
              });
          }}
          aria-current={active === s.key ? "true" : undefined}
          className={cx(
            "relative shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-semibold",
            active === s.key ? "text-accent-ink" : "text-muted hover:text-ink",
          )}
        >
          {active === s.key && (
            <motion.span
              layoutId="settings-nav"
              transition={reduce ? { duration: 0 } : SPRING}
              className="absolute inset-0 rounded-full bg-accent"
            />
          )}
          <span className="relative">{s.label}</span>
        </motion.a>
      ))}
    </nav>
  );
}

function useActiveSection(ready: boolean): SettingsKey {
  const [active, setActive] = useState<SettingsKey>("profile");
  useEffect(() => {
    if (!ready || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        const hit = entries
          .filter((e) => e.isIntersecting)
          .sort(
            (a, b) => a.boundingClientRect.top - b.boundingClientRect.top,
          )[0];
        if (hit)
          setActive(hit.target.id.replace("settings-", "") as SettingsKey);
      },
      { rootMargin: "-20% 0px -70% 0px" },
    );
    for (const s of SECTIONS) {
      const el = document.getElementById(`settings-${s.key}`);
      if (el) obs.observe(el);
    }
    return () => obs.disconnect();
  }, [ready]);
  return active;
}

export function SettingsPage() {
  const q = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  useHashScroll(Boolean(q.data), "settings-");
  const dash = useQuery({
    queryKey: ["dashboard"],
    queryFn: api.dashboard,
    staleTime: 30_000,
  });
  const dryRun = dash.data?.health.dryRun ?? true;
  const active = useActiveSection(Boolean(q.data));
  const meta = (k: SettingsKey) => SECTIONS.find((s) => s.key === k)!;

  return (
    <>
      <PageHeader
        title="Settings"
        subtitle="Voice, gates, schedule, platforms, models, budgets and brand. Each section saves on its own."
      />
      {q.isPending && <Loading />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      {q.data && (
        <>
          <KillSwitch
            on={dash.data?.health.killSwitch ?? q.data.platforms.killSwitch}
          />
          <PauseRow
            paused={dash.data?.health.paused ?? q.data.runtime.paused}
          />
          <JumpNav active={active} />
          <div className="space-y-14">
            <SectionEditor
              k="profile"
              meta={meta("profile")}
              server={q.data.profile}
              render={(v, c) => <ProfileSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="gates"
              meta={meta("gates")}
              server={q.data.gates}
              render={(v, c) => <GatesSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="schedule"
              meta={meta("schedule")}
              server={q.data.schedule}
              render={(v, c) => <ScheduleSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="platforms"
              meta={meta("platforms")}
              server={q.data.platforms}
              prepare={(v) => ({
                ...v,
                killSwitch:
                  dash.data?.health.killSwitch ?? q.data.platforms.killSwitch,
              })}
              render={(v, c) => (
                <PlatformsSection value={v} onChange={c} dryRun={dryRun} />
              )}
            />
            <SectionEditor
              k="models"
              meta={meta("models")}
              server={q.data.models}
              render={(v, c) => <ModelsSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="writing"
              meta={meta("writing")}
              server={q.data.writing}
              render={(v, c) => <WritingSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="budgets"
              meta={meta("budgets")}
              server={q.data.budgets}
              render={(v, c) => <BudgetsSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="brand"
              meta={meta("brand")}
              server={q.data.brand}
              render={(v, c) => <BrandSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="blog"
              meta={meta("blog")}
              server={q.data.blog}
              render={(v, c) => <BlogSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="newsletter"
              meta={meta("newsletter")}
              server={q.data.newsletter}
              render={(v, c) => <NewsletterSection value={v} onChange={c} />}
            />
            <SectionEditor
              k="notifications"
              meta={meta("notifications")}
              server={q.data.notifications}
              render={(v, c) => <NotificationsSection value={v} onChange={c} />}
            />
          </div>
        </>
      )}
    </>
  );
}
