import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ExternalLink, FlaskConical, Pause, Play, Plus, Rss, Trash, TriangleExclamationPoint } from "lucide-react";
import { api } from "../api/client";
import { SOURCE_KINDS, type Source, type SourceKind } from "../api/types";
import { Button, Empty, ErrorBox, Input, Label, Loading, PageHeader, cx } from "../components/ui";
import { BottomSheet } from "../components/motion/BottomSheet";
import { CountUp } from "../components/motion/CountUp";
import { SwipeRow } from "../components/motion/SwipeRow";
import { CAPS, DISPLAY, ISwitch, InkDots, Rise, SPRING, SectionHead } from "../components/motion/IKit";
import { useAction } from "../lib/hooks";
import { buzz } from "../lib/haptics";
import { fmtRelative } from "../lib/format";

const KIND_LABEL: Record<SourceKind, string> = {
  rss: "RSS or Atom feed",
  reddit: "Reddit",
  hn: "Hacker News",
  newsapi: "NewsAPI search",
  email: "Newsletter inbox",
  github: "GitHub",
  manual: "Manual",
};

const KIND_SHORT: Record<SourceKind, string> = { rss: "RSS", reddit: "Reddit", hn: "HN", newsapi: "NewsAPI", email: "Inbox", github: "GitHub", manual: "Manual" };

const KIND_HINT: Record<SourceKind, string> = {
  rss: "The feed URL, e.g. https://example.com/feed.xml",
  reddit: "A subreddit listing, e.g. https://www.reddit.com/r/LocalLLaMA/top.json?t=day",
  hn: "An Algolia HN search URL",
  newsapi: "A NewsAPI query URL (needs the NewsAPI key in Accounts)",
  email: "The IMAP label or folder to read",
  github: "A user or repo URL",
  manual: "Any URL you want to keep an eye on",
};

function health(s: Source): { tone: "accent" | "warn" | "danger" | "muted"; text: string } {
  if (!s.enabled) return { tone: "muted", text: "Off" };
  if (s.consecutiveFailures >= 3) return { tone: "danger", text: `Failing (${s.consecutiveFailures} runs)` };
  if (s.consecutiveFailures > 0) return { tone: "warn", text: `${s.consecutiveFailures} recent ${s.consecutiveFailures === 1 ? "failure" : "failures"}` };
  if (!s.lastFetchedAt) return { tone: "muted", text: "Not fetched yet" };
  return { tone: "accent", text: "Healthy" };
}

const HEALTH_TEXT = { accent: "text-ok", warn: "text-warn", danger: "text-danger", muted: "text-muted" } as const;

/** Keeps a drag on the slider from also dragging the swipe row around it. */
function stopDrag(el: HTMLInputElement | null) {
  el?.addEventListener("pointerdown", (e) => e.stopPropagation());
}

function WeightSlider({ s }: { s: Source }) {
  const [v, setV] = useState(s.weight);
  const save = useAction((w: number) => api.patchSource(s.id, { weight: w }), { success: "Weight saved.", invalidate: [["sources"]] });
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={0}
        max={2}
        step={0.1}
        value={v}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={() => v !== s.weight && save.mutate(v)}
        onKeyUp={() => v !== s.weight && save.mutate(v)}
        ref={stopDrag}
        aria-label={`Weight for ${s.name}`}
        className="w-full max-w-40"
      />
      <span className="w-10 font-mono text-[12.5px] font-semibold tabular-nums text-ink">{v.toFixed(1)}x</span>
    </div>
  );
}

function SourceBody({ s, onTest, onDelete, onToggle, toggling }: { s: Source; onTest: () => void; onDelete: () => void; onToggle: (on: boolean) => void; toggling: boolean }) {
  const h = health(s);
  return (
    <div className="px-4 py-4 sm:px-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-accent">{KIND_SHORT[s.kind] ?? s.kind}</span>
            <span className={cx("text-[16px] font-semibold leading-snug", s.enabled ? "text-ink" : "text-muted line-through decoration-line-strong")}>{s.name}</span>
          </div>
          <a href={s.url} target="_blank" rel="noreferrer noopener" className="mt-0.5 flex items-center gap-1 text-[12.5px] text-muted hover:text-ink" title={KIND_LABEL[s.kind]}>
            <span className="truncate">{s.url}</span>
            <ExternalLink className="size-3 shrink-0" />
          </a>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
            <InkDots fails={s.consecutiveFailures} known={s.enabled && Boolean(s.lastFetchedAt)} label={`${h.text}. ${s.consecutiveFailures} failed runs in a row.`} />
            <span className={cx("font-semibold", HEALTH_TEXT[h.tone])}>{h.text}</span>
            <span className="text-faint">fetched {fmtRelative(s.lastFetchedAt)}</span>
          </div>
          {s.lastError && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[12.5px] text-danger">
              <TriangleExclamationPoint className="mt-0.5 size-3.5 shrink-0" /> {s.lastError}
            </p>
          )}
        </div>
        <ISwitch checked={s.enabled} disabled={toggling} onChange={onToggle} ariaLabel={`Fetch ${s.name}`} />
      </div>
      <div className={cx("mt-3 flex flex-wrap items-center justify-between gap-3", !s.enabled && "opacity-60")}>
        <div className="flex items-center gap-2 text-[12.5px] text-muted">
          <span className={CAPS}>Weight</span>
          <WeightSlider s={s} />
        </div>
        <div className="flex gap-1.5">
          <Button size="sm" variant="subtle" icon={<FlaskConical className="size-3.5" />} onClick={onTest}>
            Test
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash className="size-3.5" />} onClick={onDelete} aria-label={`Delete ${s.name}`} />
        </div>
      </div>
    </div>
  );
}

function SourceRow({ s, first, onTest, onDelete }: { s: Source; first: boolean; onTest: () => void; onDelete: () => void }) {
  const toggle = useAction((on: boolean) => api.patchSource(s.id, { enabled: on }), {
    success: (_r, on) => (on ? `${s.name} is on.` : `${s.name} is off.`),
    invalidate: [["sources"]],
    onSuccess: () => buzz(8),
  });
  return (
    <SwipeRow
      as="li"
      menuLabel={`Actions for ${s.name}`}
      className={cx(!first && "border-t border-line")}
      right={
        s.enabled
          ? { label: "Test now", tone: "accent", icon: <FlaskConical className="size-5" />, keep: true, onCommit: onTest }
          : { label: "Resume", tone: "accent", icon: <Play className="size-5" />, keep: true, onCommit: () => toggle.mutate(true) }
      }
      left={
        s.enabled
          ? { label: "Pause", tone: "danger", icon: <Pause className="size-5" />, keep: true, onCommit: () => toggle.mutate(false) }
          : { label: "Delete", tone: "danger", icon: <Trash className="size-5" />, keep: true, onCommit: onDelete }
      }
    >
      <SourceBody s={s} onTest={onTest} onDelete={onDelete} onToggle={(v) => toggle.mutate(v)} toggling={toggle.isPending} />
    </SwipeRow>
  );
}

function AddSourceSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [kind, setKind] = useState<SourceKind>("rss");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const formId = useId();
  const reduce = useReducedMotion();
  const add = useAction(() => api.createSource({ kind, name: name.trim(), url: url.trim() }), {
    success: "Source added. It is fetched on the next ingest run.",
    invalidate: [["sources"]],
    onSuccess: () => {
      buzz(12);
      setName("");
      setUrl("");
      onClose();
    },
  });
  const valid = name.trim() && /^(https?|imap):\/\//.test(url.trim());
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Add a source"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={!valid} loading={add.isPending} icon={<Plus className="size-4" />}>
            Add source
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) add.mutate(undefined);
        }}
      >
        <div>
          <div className="mb-2 text-[13px] font-medium text-ink-2" id={`${formId}-kind`}>
            Kind
          </div>
          <div role="radiogroup" aria-labelledby={`${formId}-kind`} className="flex flex-wrap gap-1.5">
            {SOURCE_KINDS.map((k) => (
              <motion.button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                whileTap={{ scale: 0.95 }}
                onClick={() => setKind(k)}
                className={cx("relative h-9 rounded-full border px-3.5 text-[13px] font-medium", kind === k ? "border-ink text-accent-ink" : "border-line-strong text-ink-2 hover:text-ink")}
              >
                {kind === k && <motion.span layoutId="src-kind" transition={reduce ? { duration: 0 } : SPRING} className="absolute inset-0 rounded-full bg-accent" />}
                <span className="relative">{KIND_LABEL[k]}</span>
              </motion.button>
            ))}
          </div>
        </div>
        <div>
          <Label htmlFor="src-name">Name</Label>
          <Input id="src-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="My favourite AI blog" />
        </div>
        <div>
          <Label htmlFor="src-url">URL</Label>
          <Input id="src-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" inputMode="url" />
          <AnimatePresence mode="wait" initial={false}>
            <motion.p key={kind} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.15 }} className="mt-1.5 text-[12px] text-muted">
              {KIND_HINT[kind]}
            </motion.p>
          </AnimatePresence>
        </div>
      </form>
    </BottomSheet>
  );
}

export function SourcesPage() {
  const q = useQuery({ queryKey: ["sources"], queryFn: api.sources });
  const [testing, setTesting] = useState<Source | null>(null);
  const [deleting, setDeleting] = useState<Source | null>(null);
  const [adding, setAdding] = useState(false);
  const test = useAction((s: Source) => api.testSource(s.id), { silentError: true });
  const del = useAction((s: Source) => api.deleteSource(s.id), {
    success: "Source deleted.",
    invalidate: [["sources"]],
    onSuccess: () => {
      buzz(14);
      setDeleting(null);
    },
  });

  const sources = q.data ?? [];
  const on = sources.filter((s) => s.enabled).length;
  const failing = sources.filter((s) => s.enabled && s.consecutiveFailures >= 3).length;
  const runTest = (s: Source) => {
    setTesting(s);
    test.mutate(s);
  };

  return (
    <>
      <PageHeader
        title="Sources"
        subtitle="Where stories come from. Weight raises or lowers how much a source counts in scoring. Fetched every 2 hours. Swipe left to pause, right to test."
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
            Add source
          </Button>
        }
      />
      {q.isPending && <Loading />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      {q.data && (
        <>
          <Rise className="mb-8 flex flex-wrap items-end gap-x-8 gap-y-4 border-b-2 border-ink pb-4">
            {(
              [
                ["sources", sources.length, "text-ink"],
                ["on", on, "text-accent"],
                ["failing", failing, failing ? "text-danger" : "text-faint"],
              ] as const
            ).map(([l, v, c], i) => (
              <div key={l} className="flex items-baseline gap-2">
                <CountUp value={v} className={cx(DISPLAY, "tabular-nums", i === 0 ? "text-7xl" : "text-5xl", c)} />
                <span className={CAPS}>{l}</span>
              </div>
            ))}
          </Rise>

          {sources.length === 0 ? (
            <div className="rounded-[28px] border border-dashed border-line-strong">
              <Empty
                icon={<Rss className="size-5" />}
                title="No sources yet"
                action={
                  <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                    Add a source
                  </Button>
                }
              >
                Add feeds, subreddits or searches. Postroom fetches them every 2 hours, merges duplicates and scores each story.
              </Empty>
            </div>
          ) : (
            <>
              <SectionHead right={failing > 0 ? <span className="text-[12px] font-semibold text-danger">{failing} failing. Test them or check the URL.</span> : undefined}>All sources</SectionHead>
              <ul className="mt-3 overflow-hidden rounded-[28px] border border-line bg-panel shadow-card">
                <AnimatePresence initial={false}>
                  {sources.map((s, i) => (
                    <SourceRow key={s.id} s={s} first={i === 0} onTest={() => runTest(s)} onDelete={() => setDeleting(s)} />
                  ))}
                </AnimatePresence>
              </ul>
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={() => setAdding(true)}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-[28px] border-2 border-dashed border-line-strong py-5 text-[14px] font-semibold text-muted transition-colors hover:border-accent hover:text-accent"
              >
                <Plus className="size-4" /> Add a source
              </motion.button>
            </>
          )}
        </>
      )}

      <AddSourceSheet open={adding} onClose={() => setAdding(false)} />

      <BottomSheet open={testing !== null} onClose={() => setTesting(null)} title={`Test: ${testing?.name ?? ""}`}>
        {test.isPending && <Loading label="Fetching" />}
        {test.isError && <ErrorBox error={test.error} />}
        {test.data && (
          <>
            <p className="mb-3 text-[13px] text-muted">Fetched {test.data.items.length} items. Nothing was saved.</p>
            {test.data.items.length === 0 ? (
              <p>The source answered but had no items.</p>
            ) : (
              <ol className="divide-y divide-line">
                {test.data.items.map((it, i) => (
                  <Rise key={it.url} as="li" i={i} className="flex gap-3 py-2.5">
                    <span className="w-5 shrink-0 text-right font-mono text-[12px] tabular-nums text-faint">{i + 1}</span>
                    <a href={it.url} target="_blank" rel="noreferrer noopener" className="text-[13.5px] text-ink hover:text-accent hover:underline">
                      {it.title}
                    </a>
                  </Rise>
                ))}
              </ol>
            )}
          </>
        )}
      </BottomSheet>

      <BottomSheet
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this source?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={del.isPending} onClick={() => deleting && del.mutate(deleting)}>
              Delete
            </Button>
          </>
        }
      >
        <span className="text-ink">{deleting?.name}</span> stops being fetched. Stories already found stay in the Inbox. To pause it instead, turn it off.
      </BottomSheet>
    </>
  );
}
