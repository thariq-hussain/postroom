import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { BookOpen, Check, ExternalLink, Gauge, PenLine, TriangleExclamationPoint } from "lucide-react";
import { api } from "../../api/client";
import type { EditRun, EditTarget, PostDetail, QualityReport, Research } from "../../api/types";
import { Button, Callout, Empty, Spinner, cx } from "../../components/ui";
import { FieldShell, Kicker, fieldCls } from "./bits";
import { CountUp } from "../../components/motion/CountUp";
import { Markdown } from "../../components/Markdown";
import { useAction } from "../../lib/hooks";
import { fmtElapsed, platformLabel } from "../../lib/format";

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function normalizeResearch(r: PostDetail["research"]): Research | null {
  if (!r) return null;
  if (Array.isArray(r)) return r[r.length - 1] ?? null;
  return r;
}

export function ResearchPanel({ research }: { research: Research | null }) {
  const reduce = useReducedMotion();
  if (!research) {
    return (
      <Empty icon={<BookOpen className="size-5" />} title="No research yet">
        Research runs right after a story is picked. Facts with their source links show up here, and every claim in the draft should trace back to one.
      </Empty>
    );
  }
  return (
    <div className="space-y-7">
      {research.brief && (
        <div>
          <Kicker>Brief</Kicker>
          <p className="mt-2.5 font-display text-[20px] font-bold leading-[1.2] tracking-[-0.01em] text-ink" style={{ fontVariationSettings: '"wdth" 88' }}>
            {research.brief}
          </p>
        </div>
      )}
      <div>
        <Kicker right={<span className="font-mono text-[12px] tabular-nums text-muted">{research.facts.length}</span>}>Facts</Kicker>
        {research.facts.length === 0 ? (
          <p className="mt-2 text-[13px] text-muted">No facts were saved.</p>
        ) : (
          <ol className="mt-1 divide-y divide-line">
            {research.facts.map((f, i) => (
              <motion.li
                key={i}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
                animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
                transition={{ delay: Math.min(i, 10) * 0.04, type: "spring", stiffness: 260, damping: 26 }}
                className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-2 py-4"
              >
                <span className="font-display text-[32px] font-black leading-[0.8] tabular-nums text-accent" style={{ fontVariationSettings: '"wdth" 66' }}>
                  {i + 1}
                </span>
                <div>
                  <p className="text-[14.5px] leading-relaxed text-ink">{f.claim}</p>
                  {f.quote && <blockquote className="mt-2 border-l-2 border-hi pl-3 text-[13px] italic text-muted">"{f.quote}"</blockquote>}
                  <a href={f.sourceUrl} target="_blank" rel="noreferrer noopener" className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent hover:underline">
                    <ExternalLink className="size-3" /> {host(f.sourceUrl)}
                  </a>
                </div>
              </motion.li>
            ))}
          </ol>
        )}
      </div>
      {research.notes && (
        <div>
          <Kicker>Notes</Kicker>
          <Markdown source={research.notes} className="mt-2.5 text-[13.5px]" />
        </div>
      )}
      {research.sources.length > 0 && (
        <div>
          <Kicker>All sources</Kicker>
          <ul className="mt-2 space-y-2">
            {research.sources.map((s) => (
              <li key={s.url} className="flex items-baseline gap-2">
                <span className="size-1.5 shrink-0 translate-y-[-2px] rounded-full bg-ink" aria-hidden />
                <a href={s.url} target="_blank" rel="noreferrer noopener" className="text-[13.5px] text-ink-2 hover:text-accent hover:underline">
                  {s.title || s.url}
                </a>
                <span className="ml-auto shrink-0 font-mono text-[11.5px] text-faint">{host(s.url)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function scoreTone(n: number) {
  return n >= 85 ? "bg-accent" : n >= 70 ? "bg-ink" : n >= 50 ? "bg-warn" : "bg-danger";
}

export function QualityPanel({ quality }: { quality: QualityReport | null }) {
  const reduce = useReducedMotion();
  if (!quality) {
    return (
      <Empty icon={<Gauge className="size-5" />} title="No quality report yet">
        After drafting, a separate critic checks facts, tone, banned phrases, dashes, length and the hook, then the draft is revised once.
      </Empty>
    );
  }
  return (
    <div className="space-y-6">
      <div className="flex items-end gap-4">
        <span className="font-display text-[88px] font-black leading-[0.8] tracking-[-0.04em] tabular-nums text-ink" style={{ fontVariationSettings: '"wdth" 66' }}>
          <CountUp value={quality.overall} />
        </span>
        <div className="pb-1">
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">Overall quality</div>
          <div className="mt-1 text-[13px] text-ink-2">From the critic pass after revision. Out of 100.</div>
        </div>
      </div>
      {quality.hardFailures.length > 0 && (
        <Callout tone="danger" icon={<TriangleExclamationPoint className="size-4" />} title="Hard failures">
          <ul className="list-disc pl-4">
            {quality.hardFailures.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        </Callout>
      )}
      <ul className="divide-y divide-line border-y border-line">
        {quality.checks.map((c, i) => (
          <li key={c.name} className="py-3.5">
            <div className="mb-2 flex items-baseline justify-between gap-3 text-[13.5px]">
              <span className="font-medium text-ink">{c.name}</span>
              <span className="font-mono text-[13px] font-semibold tabular-nums">{c.score}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-panel-3">
              <motion.div
                className={cx("h-full origin-left rounded-full", scoreTone(c.score))}
                initial={reduce ? false : { scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ delay: 0.1 + i * 0.06, type: "spring", stiffness: 160, damping: 24 }}
                style={{ width: `${c.score}%` }}
              />
            </div>
            {c.notes.length > 0 && (
              <ul className="mt-2 space-y-0.5 text-[12.5px] text-muted">
                {c.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const SUGGESTIONS = ["Shorter and punchier", "Stronger first line", "Mention my Atlas setup", "More concrete numbers", "Less formal"];

/** What an edit rewrites, in words: "everything", "the article", "the LinkedIn post". */
export function editTargetLabel(target: string): string {
  if (target === "all") return "everything";
  if (target === "article") return "the article";
  return `the ${platformLabel(target)} post`;
}

/** Ticks once a second while on, so an elapsed time can count up. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

/** Small pill for the top of the post page while the writer is on an edit. */
export function EditRunPill({ run }: { run: EditRun | null | undefined }) {
  const now = useTick(Boolean(run?.working));
  if (!run?.working) return null;
  return (
    <a
      href="#ask-writer"
      role="status"
      className="inline-flex items-center gap-1.5 rounded-full bg-hi px-3 py-1 text-[12px] font-semibold text-hi-ink"
    >
      <Spinner className="size-3.5 text-current" />
      Rewriting {editTargetLabel(run.target)} · {fmtElapsed(now - Date.parse(run.startedAt))}
    </a>
  );
}

/** Where the last edit the user asked for stands: rewriting, done, or failed. */
export function EditRunNote({ run }: { run: EditRun | null | undefined }) {
  const now = useTick(Boolean(run?.working));
  if (!run) return null;
  const quote = run.instruction.length > 120 ? `${run.instruction.slice(0, 117)}...` : run.instruction;
  if (run.working) {
    return (
      <div role="status" aria-live="polite" className="flex items-start gap-3 rounded-2xl border border-line-strong bg-panel-2 px-4 py-3">
        <Spinner className="mt-0.5 size-4 text-ink" />
        <div className="min-w-0 text-[13.5px]">
          <p className="font-semibold text-ink">
            Rewriting {editTargetLabel(run.target)} <span className="font-normal text-muted">· {fmtElapsed(now - Date.parse(run.startedAt))}</span>
          </p>
          <p className="mt-0.5 text-muted">
            "{quote}"{run.via === "telegram" ? " (from Telegram)" : ""}. The preview updates on its own when the new text is in.
          </p>
        </div>
      </div>
    );
  }
  if (run.error) {
    return (
      <Callout tone="danger" title={`The edit of ${editTargetLabel(run.target)} didn't go through`}>
        {run.error} Nothing was changed, so you can ask again.
      </Callout>
    );
  }
  return (
    <p role="status" className="flex items-center gap-2 text-[13px] text-muted">
      <Check className="size-4 text-ink" /> Rewrote {editTargetLabel(run.target)}: "{quote}"
    </p>
  );
}

export function AiEditBox({ postId, platforms, run, onDone }: { postId: number; platforms: string[]; run?: EditRun | null; onDone: () => void }) {
  const [target, setTarget] = useState<EditTarget>("all");
  const [instruction, setInstruction] = useState("");
  const busy = Boolean(run?.working);
  const edit = useAction(() => api.editPost(postId, target, instruction.trim()), {
    success: "Asked the writer. You'll see it rewriting here, and any approval is revoked when the new text is in.",
    onSuccess: () => {
      setInstruction("");
      onDone();
    },
  });
  return (
    <div className="space-y-4">
    <EditRunNote run={run} />
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (instruction.trim()) edit.mutate(undefined);
      }}
      className="space-y-3"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[170px_1fr]">
        <FieldShell label="Edit" htmlFor="ai-target">
          <select id="ai-target" value={target} onChange={(e) => setTarget(e.target.value as EditTarget)} className={cx(fieldCls, "h-12 py-0")}>
            <option value="all">Everything</option>
            <option value="article">Article only</option>
            {platforms.map((p) => (
              <option key={p} value={p}>
                {platformLabel(p)} only
              </option>
            ))}
          </select>
        </FieldShell>
        <FieldShell label="What to change" htmlFor="ai-instruction">
          <textarea id="ai-instruction" rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="In plain words, like you would on Telegram" className={cx(fieldCls, "resize-y")} />
        </FieldShell>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {SUGGESTIONS.map((s) => (
          <motion.button
            key={s}
            type="button"
            whileTap={{ scale: 0.95 }}
            onClick={() => setInstruction(s)}
            aria-pressed={instruction === s}
            className={cx(
              "rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors",
              instruction === s ? "border-ink bg-hi text-hi-ink" : "border-line-strong text-muted hover:border-ink hover:text-ink",
            )}
          >
            {s}
          </motion.button>
        ))}
        <Button
          type="submit"
          size="sm"
          variant="primary"
          className="ml-auto"
          disabled={!instruction.trim() || busy}
          loading={edit.isPending || busy}
          icon={<PenLine className="size-3.5" />}
        >
          {busy ? "Writer is on it" : "Ask the writer"}
        </Button>
      </div>
    </form>
    </div>
  );
}
