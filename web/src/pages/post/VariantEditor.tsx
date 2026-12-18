import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Info, Plus, Trash } from "lucide-react";
import { api } from "../../api/client";
import type { Platform, Variant, VariantExtras } from "../../api/types";
import { Button, Callout, Toggle, cx } from "../../components/ui";
import { useToast } from "../../components/toast";
import { useAutosave } from "../../lib/hooks";
import { PLATFORM_LIMITS, counterState } from "../../lib/text-rules";
import { platformLabel } from "../../lib/format";
import { CharCounter, FieldShell, RuleWarnings, SaveIndicator, fieldCls, useRegisterFlush } from "./bits";

type Draft = { body: string; extras: VariantExtras };

const LINKEDIN_COMMENT_MAX = 1250;
const URL_IN_TEXT = /https?:\/\/\S+/;

export function VariantEditor({
  postId,
  variant,
  bannedPhrases,
  isLive,
  dryRun,
  onSaved,
}: {
  postId: number;
  variant: Variant;
  bannedPhrases: string[];
  isLive: boolean;
  dryRun: boolean;
  onSaved: () => void;
}) {
  const toast = useToast();
  const platform = variant.platform;
  const [draft, setDraft] = useState<Draft>({ body: variant.body, extras: variant.extras ?? {} });
  const [enabled, setEnabled] = useState(variant.enabled);
  const saver = useAutosave<Draft>(async (d) => {
    await api.patchVariant(postId, platform, { body: d.body, extras: d.extras });
    onSaved();
  });
  useRegisterFlush(saver.flush);

  const seen = useRef(`${variant.version}:${variant.updatedAt}`);
  useEffect(() => {
    const k = `${variant.version}:${variant.updatedAt}`;
    if (k === seen.current) return;
    seen.current = k;
    if (!saver.hasPending()) setDraft({ body: variant.body, extras: variant.extras ?? {} });
    setEnabled(variant.enabled);
  }, [variant.version, variant.updatedAt, variant.body, variant.extras, variant.enabled, saver]);

  function update(next: Draft) {
    setDraft(next);
    saver.change(next);
  }

  async function toggleEnabled(v: boolean) {
    setEnabled(v);
    try {
      await saver.flush();
      await api.patchVariant(postId, platform, { enabled: v });
      toast.success(v ? `${platformLabel(platform)} turned on for this post.` : `${platformLabel(platform)} turned off for this post.`);
      onSaved();
    } catch (e) {
      setEnabled(!v);
      toast.error(e);
    }
  }

  const mode = platform === "x" && (draft.extras.thread?.length ?? 0) > 1 ? "thread" : "single";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-panel-2 px-4 py-3">
        <Toggle
          checked={enabled}
          onChange={toggleEnabled}
          label={`Post to ${platformLabel(platform)}`}
          description={`${PLATFORM_LIMITS[platform].note}.${dryRun || !isLive ? " Dry run only." : " Live: posts for real."}`}
        />
        <SaveIndicator state={saver.state} />
      </div>

      <div className={cx("space-y-5 transition-[opacity,filter] duration-300", !enabled && "pointer-events-none opacity-45 grayscale")} aria-disabled={!enabled}>
        {platform === "blog" && (
          <Callout tone="info" icon={<Info className="size-4" />}>
            The blog publishes the article below: title, body, SEO description and the banner image.
          </Callout>
        )}

        {(platform === "linkedin" || platform === "threads" || platform === "instagram") && (
          <div>
            <FieldShell htmlFor={`body-${platform}`} label={platform === "instagram" ? "Caption" : "Post"} right={<CharCounter platform={platform} text={draft.body} />}>
              <textarea
                id={`body-${platform}`}
                rows={platform === "threads" ? 7 : 12}
                value={draft.body}
                onChange={(e) => update({ ...draft, body: e.target.value })}
                className={cx(fieldCls, "resize-y leading-[1.6]", counterState(platform, draft.body).level === "over" && "border-danger/60")}
              />
            </FieldShell>
            <RuleWarnings
              text={draft.body}
              bannedPhrases={bannedPhrases}
              onFix={(t) => update({ ...draft, body: t })}
              extra={[
                ...(platform === "linkedin" && URL_IN_TEXT.test(draft.body) ? [{ rule: "banned_phrase" as const, detail: "link in the body (put it in the first comment)" }] : []),
                ...(platform === "instagram" && (draft.body.match(/#\w+/g)?.length ?? 0) > 30 ? [{ rule: "too_long" as const, detail: "more than 30 hashtags" }] : []),
              ]}
            />
            {platform === "linkedin" && <p className="mt-1.5 text-[12px] text-muted">The first two lines show before "see more". Make them the hook.</p>}
          </div>
        )}

        {platform === "linkedin" && (
          <div>
            <FieldShell htmlFor="first-comment" label="First comment" hint="posted right after, with the link" right={<CharCounter platform="linkedin" text={draft.extras.firstComment ?? ""} max={LINKEDIN_COMMENT_MAX} />}>
              <textarea
                id="first-comment"
                rows={3}
                value={draft.extras.firstComment ?? ""}
                onChange={(e) => update({ ...draft, extras: { ...draft.extras, firstComment: e.target.value } })}
                placeholder="Full write-up: https://..."
                className={cx(fieldCls, "resize-y")}
              />
            </FieldShell>
            <RuleWarnings
              text={draft.extras.firstComment ?? ""}
              bannedPhrases={bannedPhrases}
              onFix={(t) => update({ ...draft, extras: { ...draft.extras, firstComment: t } })}
            />
          </div>
        )}

        {platform === "x" && <XEditor draft={draft} mode={mode} update={update} bannedPhrases={bannedPhrases} />}

        {platform === "instagram" && <CarouselEditor draft={draft} update={update} bannedPhrases={bannedPhrases} />}
      </div>
    </div>
  );
}

function XEditor({ draft, mode, update, bannedPhrases }: { draft: Draft; mode: "single" | "thread"; update: (d: Draft) => void; bannedPhrases: string[] }) {
  const thread = draft.extras.thread && draft.extras.thread.length > 0 ? draft.extras.thread : [draft.body];

  function setThread(next: string[]) {
    const clean = next.length === 0 ? [""] : next;
    update({ body: clean[0] ?? "", extras: { ...draft.extras, thread: clean.length > 1 ? clean : [] } });
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">{mode === "thread" ? `Thread of ${thread.length}` : "Single post"}</span>
        <span className="text-[12px] text-muted">280 per post. Links count as 23.</span>
      </div>
      <ol className="space-y-3">
        {thread.map((t, i) => {
          const over = counterState("x", t).level === "over";
          return (
            <li key={i} className="relative pl-10">
              <span aria-hidden className="absolute left-0 top-1 flex size-7 items-center justify-center rounded-full bg-ink font-mono text-[11px] font-bold text-bg">
                {i + 1}
              </span>
              {i < thread.length - 1 && <span aria-hidden className="absolute bottom-[-14px] left-[13px] top-9 w-0.5 rounded-full bg-line-strong" />}
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-muted">{thread.length > 1 ? `Post ${i + 1} of ${thread.length}` : "Post"}</span>
                <div className="flex items-center gap-2">
                  <CharCounter platform="x" text={t} />
                  {thread.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setThread(thread.filter((_, j) => j !== i))}
                      className="rounded-md p-1 text-muted hover:bg-panel-3 hover:text-danger"
                      aria-label={`Remove post ${i + 1}`}
                    >
                      <Trash className="size-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <textarea
                rows={3}
                value={t}
                aria-label={`X post ${i + 1}`}
                onChange={(e) => setThread(thread.map((x, j) => (j === i ? e.target.value : x)))}
                className={cx(fieldCls, "resize-y", over && "border-danger/60")}
              />
              <RuleWarnings text={t} bannedPhrases={bannedPhrases} onFix={(f) => setThread(thread.map((x, j) => (j === i ? f : x)))} />
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="subtle" icon={<Plus className="size-3.5" />} onClick={() => setThread([...thread, ""])} disabled={thread.length >= 12}>
          Add post to thread
        </Button>
        {thread.length > 6 && <span className="text-[12px] text-warn">Threads longer than 6 posts lose readers.</span>}
        {thread.length > 1 && <span className="text-[12px] text-muted">Put the link in the last post.</span>}
      </div>
    </div>
  );
}

function CarouselEditor({ draft, update, bannedPhrases }: { draft: Draft; update: (d: Draft) => void; bannedPhrases: string[] }) {
  const slides = draft.extras.carousel ?? [];
  const set = (next: { heading: string; body: string }[]) => update({ ...draft, extras: { ...draft.extras, carousel: next } });
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= slides.length) return;
    const next = slides.slice();
    [next[i], next[j]] = [next[j]!, next[i]!];
    set(next);
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">Carousel, {slides.length} slides</span>
        <span className={cx("text-[12px]", slides.length > 0 && (slides.length < 5 || slides.length > 7) ? "text-warn" : "text-muted")}>5 to 7 slides works best</span>
      </div>
      {slides.length === 0 && <p className="mb-3 text-[13px] text-muted">No slides yet. Add some, or post the caption with the portrait image only.</p>}
      <ol className="space-y-3">
        {slides.map((s, i) => (
          <li key={i} className="rounded-2xl border border-line bg-panel p-3.5 transition-shadow focus-within:shadow-card">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-baseline gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                <span className="font-display text-[22px] font-black leading-none tabular-nums text-ink" style={{ fontVariationSettings: '"wdth" 70' }}>
                  {String(i + 1).padStart(2, "0")}
                </span>
                Slide
              </span>
              <div className="flex items-center gap-0.5">
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded-md p-1 text-muted hover:bg-panel-3 hover:text-ink disabled:opacity-30" aria-label={`Move slide ${i + 1} up`}>
                  <ArrowUp className="size-3.5" />
                </button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === slides.length - 1} className="rounded-md p-1 text-muted hover:bg-panel-3 hover:text-ink disabled:opacity-30" aria-label={`Move slide ${i + 1} down`}>
                  <ArrowDown className="size-3.5" />
                </button>
                <button type="button" onClick={() => set(slides.filter((_, j) => j !== i))} className="rounded-md p-1 text-muted hover:bg-panel-3 hover:text-danger" aria-label={`Remove slide ${i + 1}`}>
                  <Trash className="size-3.5" />
                </button>
              </div>
            </div>
            <input
              value={s.heading}
              onChange={(e) => set(slides.map((x, j) => (j === i ? { ...x, heading: e.target.value } : x)))}
              placeholder="Heading"
              aria-label={`Slide ${i + 1} heading`}
              className={cx(fieldCls, "mb-2 h-11 py-0 font-semibold")}
            />
            <textarea rows={2} value={s.body} onChange={(e) => set(slides.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))} placeholder="One short point" aria-label={`Slide ${i + 1} text`} className={cx(fieldCls, "resize-y")} />
            <RuleWarnings text={`${s.heading}\n${s.body}`} bannedPhrases={bannedPhrases} />
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="subtle" icon={<Plus className="size-3.5" />} onClick={() => set([...slides, { heading: "", body: "" }])} disabled={slides.length >= 10}>
          Add slide
        </Button>
        <span className="text-[12px] text-muted">Slide images are redrawn from this text when you regenerate images.</span>
      </div>
    </div>
  );
}

export function variantIssues(platform: Platform, v: Variant, banned: string[]): number {
  const texts = platform === "x" && v.extras.thread?.length ? v.extras.thread : [v.body];
  let n = 0;
  for (const t of texts) {
    if (counterState(platform, t).level === "over") n++;
    if (/\u2014/.test(t)) n++;
    const lower = t.toLowerCase();
    for (const b of banned) if (b && lower.includes(b.toLowerCase())) n++;
  }
  return n;
}
