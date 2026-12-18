import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, ExternalLink, ImageIcon, RefreshCw } from "lucide-react";
import { api, mediaUrl } from "../../api/client";
import type { Asset, AssetKind, ImagesRun } from "../../api/types";
import { useToast } from "../../components/toast";
import { Button, Empty, cx } from "../../components/ui";
import { useAction } from "../../lib/hooks";
import { buzz } from "../../lib/haptics";
import { FieldShell, Kicker, fieldCls } from "./bits";

const FORMAT_LABEL: Record<AssetKind, string> = {
  background_wide: "Background 16:9",
  background_tall: "Background 4:5",
  banner: "Blog banner",
  og: "Link preview (OG)",
  linkedin: "LinkedIn",
  x: "X",
  portrait: "Portrait 4:5",
  carousel: "Carousel slide",
};

/** Minimum time the darkroom effect stays up, so a fast server still reads as "developing". */
const DEVELOP_MS = 1900;

/** Ink blooms spreading over a print while new images are made. */
function Developing({ seed }: { seed: number }) {
  const reduce = useReducedMotion();
  const blots = [
    { x: 30 + ((seed * 17) % 30), y: 40, d: 0 },
    { x: 70 - ((seed * 11) % 25), y: 30 + ((seed * 7) % 30), d: 0.35 },
    { x: 50, y: 75 - ((seed * 5) % 20), d: 0.7 },
  ];
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.5 } }}
      className="pointer-events-none absolute inset-0 overflow-hidden bg-ink/55"
      aria-hidden
    >
      {!reduce &&
        blots.map((b, i) => (
          <motion.span
            key={i}
            className="absolute size-24 rounded-full bg-accent mix-blend-screen"
            style={{ left: `${b.x}%`, top: `${b.y}%`, x: "-50%", y: "-50%", filter: "blur(18px)" }}
            initial={{ scale: 0, opacity: 0.9 }}
            animate={{ scale: [0, 3.2], opacity: [0.85, 0] }}
            transition={{ duration: 1.8, delay: b.d, repeat: Infinity, ease: [0.2, 0.7, 0.3, 1] }}
          />
        ))}
      {!reduce && (
        <motion.span
          className="absolute inset-x-0 h-1/3 bg-linear-to-b from-transparent via-hi/25 to-transparent"
          initial={{ top: "-35%" }}
          animate={{ top: "110%" }}
          transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
        />
      )}
      <motion.span
        className="absolute bottom-2 left-2 rounded-md bg-ink px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-bg"
        animate={reduce ? { opacity: [0.6, 1, 0.6] } : undefined}
        transition={reduce ? { duration: 1.4, repeat: Infinity } : undefined}
      >
        Developing
      </motion.span>
    </motion.div>
  );
}

function Print({
  a,
  label,
  selected,
  onClick,
  developing,
  fresh,
  big,
}: {
  a: Asset;
  label?: string;
  selected?: boolean;
  onClick?: () => void;
  developing: boolean;
  fresh: boolean;
  big?: boolean;
}) {
  const reduce = useReducedMotion();
  const hidden = reduce ? { opacity: 0 } : { opacity: 0.2, clipPath: "circle(0% at 50% 55%)", filter: "grayscale(1) blur(14px) contrast(1.6)" };
  const dim = reduce ? { opacity: 0.6 } : { opacity: 0.7, clipPath: "circle(150% at 50% 55%)", filter: "grayscale(0.9) blur(3px) contrast(1.2)" };
  const shown = reduce ? { opacity: 1 } : { opacity: 1, clipPath: "circle(150% at 50% 55%)", filter: "grayscale(0) blur(0px) contrast(1)" };
  const img = (
    <motion.img
      src={mediaUrl(a)}
      alt={label ?? FORMAT_LABEL[a.kind]}
      loading="lazy"
      draggable={false}
      initial={fresh ? hidden : false}
      animate={developing ? (fresh ? hidden : dim) : shown}
      transition={{ duration: fresh && !developing ? 1.1 : 0.5, ease: [0.22, 1, 0.36, 1] }}
      className="block w-full bg-panel-3 object-cover"
      style={{ aspectRatio: `${a.width} / ${a.height}` }}
    />
  );
  const overlay = <AnimatePresence>{developing && <Developing seed={a.id} />}</AnimatePresence>;
  return (
    <figure className="min-w-0">
      {onClick ? (
        <motion.button
          type="button"
          onClick={onClick}
          aria-pressed={selected}
          whileTap={{ scale: 0.97 }}
          className={cx(
            "relative block w-full overflow-hidden ring-offset-2 ring-offset-bg transition-[box-shadow,opacity]",
            big ? "rounded-[22px]" : "rounded-2xl",
            selected ? "ring-[3px] ring-accent" : "opacity-80 hover:opacity-100",
          )}
        >
          {img}
          {overlay}
          {selected && (
            <motion.span
              layoutId={`picked-${a.kind}`}
              className="absolute right-2.5 top-2.5 flex size-7 items-center justify-center rounded-full bg-accent text-accent-ink shadow-card"
              transition={{ type: "spring", stiffness: 420, damping: 30 }}
            >
              <Check className="size-4" strokeWidth={3} />
            </motion.span>
          )}
        </motion.button>
      ) : (
        <a href={mediaUrl(a)} target="_blank" rel="noreferrer noopener" className="group relative block overflow-hidden rounded-2xl border border-line">
          {img}
          {overlay}
          <span className="absolute right-2 top-2 rounded-full bg-panel/90 p-1.5 text-ink opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
            <ExternalLink className="size-3.5" />
          </span>
        </a>
      )}
      <figcaption className="mt-1.5 flex justify-between gap-2 text-[11.5px] text-muted">
        <span className="truncate font-medium">{label ?? FORMAT_LABEL[a.kind]}</span>
        <span className="shrink-0 font-mono text-faint">
          {a.width}x{a.height}
        </span>
      </figcaption>
    </figure>
  );
}

/** "40s", "2m 05s". */
export function elapsedText(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`;
}

/** The image provider's error, cut to something readable ("background_wide: gemini 429: ..." to the reason). */
export function artErrorText(error: string): string {
  const e = error.replace(/^(background_(wide|tall)|backgrounds|image prompt):\s*/i, "");
  if (/quota|429|rate/i.test(e)) return "The art model is out of quota right now.";
  if (/credit|billing|insufficient/i.test(e)) return "The art model account is out of credit.";
  if (/not configured|no key|api key/i.test(e)) return "No art model is connected.";
  return e.length > 140 ? `${e.slice(0, 140)}...` : e;
}

export function ImagesPanel({ postId, assets, run, onChanged }: { postId: number; assets: Asset[]; run?: ImagesRun | null; onChanged: () => void }) {
  const toast = useToast();
  const [prompt, setPrompt] = useState("");
  // From the tap until the server reports the run: the request is in flight.
  const [starting, setStarting] = useState(false);
  const [minUntil, setMinUntil] = useState(0);
  const pendingStart = useRef<string | null>(null);
  const announced = useRef<string | null>(run && !run.working ? run.startedAt : null);
  const seenWorking = useRef<string | null>(run?.working ? run.startedAt : null);
  const [now, setNow] = useState(() => Date.now());
  // Images that were on screen when the panel opened reveal plainly; anything newer develops in.
  const firstIds = useRef<Set<number> | null>(null);
  if (firstIds.current === null) firstIds.current = new Set(assets.map((a) => a.id));
  const isFresh = (a: Asset) => !firstIds.current!.has(a.id);

  const working = starting || Boolean(run?.working);
  const developing = working || now < minUntil;

  // Tick while working (elapsed time) and until the minimum darkroom time has passed.
  useEffect(() => {
    if (!developing) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [developing]);

  useEffect(() => {
    if (!run) return;
    if (run.working) seenWorking.current = run.startedAt;
    if (pendingStart.current && run.startedAt === pendingStart.current) {
      pendingStart.current = null;
      setStarting(false);
      seenWorking.current = run.startedAt;
    }
    if (!run.working && seenWorking.current === run.startedAt && announced.current !== run.startedAt) {
      announced.current = run.startedAt;
      onChanged();
      if (run.error || !run.made) toast.error(`No new art this time. ${artErrorText(run.error ?? "")}`.trim());
      else toast.success(run.made === 1 ? "New art is in, for one of the two shapes." : "New images are in.");
    }
  }, [run, onChanged, toast]);

  const pick = useAction((a: Asset) => api.patchAsset(a.id, true), {
    success: "Background chosen. Templates use it from now on.",
    onSuccess: () => {
      buzz(8);
      onChanged();
    },
  });
  const regen = useAction(() => api.regenerateImages(postId, prompt.trim() ? { prompt: prompt.trim() } : {}), {
    onSuccess: (res) => {
      setPrompt("");
      if (res.run) {
        pendingStart.current = res.run.startedAt;
        seenWorking.current = res.run.startedAt;
      } else setStarting(false);
      onChanged();
    },
    onError: () => setStarting(false),
  });

  const start = () => {
    if (working) return;
    buzz(10);
    setStarting(true);
    setMinUntil(Date.now() + DEVELOP_MS);
    setNow(Date.now());
    regen.mutate(undefined);
  };

  const startedMs = run?.working ? Date.parse(run.startedAt) : null;
  const lastFailed = run && !run.working && (run.error || !run.made) ? artErrorText(run.error ?? "") : null;

  const wide = assets.filter((a) => a.kind === "background_wide").sort((a, b) => a.position - b.position);
  const tall = assets.filter((a) => a.kind === "background_tall").sort((a, b) => a.position - b.position);
  const formats = (["banner", "og", "linkedin", "x", "portrait"] as const).flatMap((k) => assets.filter((a) => a.kind === k));
  const slides = assets.filter((a) => a.kind === "carousel").sort((a, b) => a.position - b.position);
  const bgPrompt = wide.find((a) => a.selected)?.prompt ?? wide[0]?.prompt;
  const hero = wide.find((a) => a.selected) ?? wide[0];
  const others = wide.filter((a) => a !== hero);

  return (
    <div className="space-y-8">
      <div className="rounded-[22px] bg-ink p-4 text-bg sm:p-5">
        <FieldShell label={<span className="text-bg/60">New images</span>} hint={<span className="text-bg/40">optional prompt</span>} htmlFor="regen-prompt">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="regen-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. a single GPU card glowing in a dark server rack"
              className={cx(fieldCls, "h-12 py-0")}
              onKeyDown={(e) => {
                if (e.key === "Enter") start();
              }}
            />
            <Button
              variant="primary"
              size="lg"
              className="rounded-full!"
              icon={
                <motion.span animate={developing ? { rotate: 360 } : { rotate: 0 }} transition={developing ? { duration: 1, repeat: Infinity, ease: "linear" } : { duration: 0 }} className="flex">
                  <RefreshCw className="size-4" />
                </motion.span>
              }
              disabled={working}
              onClick={start}
            >
              {working ? "Developing" : wide.length || tall.length ? "Regenerate" : "Make art"}
            </Button>
          </div>
        </FieldShell>
        {working ? (
          <p className="mt-2 flex items-center gap-2 text-[12px] text-bg/80" role="status" aria-live="polite">
            <motion.span aria-hidden className="size-1.5 rounded-full bg-hi" animate={{ opacity: [1, 0.25, 1] }} transition={{ duration: 1.2, repeat: Infinity }} />
            Making new background art. This usually takes a minute or two.
            {startedMs ? <span className="font-mono text-bg/55">{elapsedText(now - startedMs)}</span> : null}
          </p>
        ) : lastFailed ? (
          <p className="mt-2 text-[12px] text-danger" role="status">
            The last remake made no new art. {lastFailed} The images below are unchanged.
          </p>
        ) : (
          <p className="mt-2 text-[12px] text-bg/55">
            {wide.length || tall.length
              ? "Leave empty to let Postroom write the prompt from the article. Your brand style is always applied. Regenerating revokes any approval."
              : "No art yet, so the cards use the plain design. Art is made when you approve, or now if you tap Make art. Leave the prompt empty to let Postroom write it from the article."}
          </p>
        )}
      </div>

      {assets.length === 0 ? (
        <Empty icon={<ImageIcon className="size-5" />} title="No images yet">
          Images are made after the draft: background art first, then every size with the title drawn on top.
        </Empty>
      ) : (
        <>
          {(wide.length > 0 || tall.length > 0) && (
            <section className="space-y-3">
              <Kicker>Background</Kicker>
              <p className="text-[13px] text-muted">
                Pick the art behind the title. {bgPrompt && <span className="text-faint">Prompt: {bgPrompt}</span>}
              </p>
              {hero && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                  <Print key={hero.id} a={hero} label="Wide, in use" big selected={hero.selected} onClick={() => !hero.selected && pick.mutate(hero)} developing={developing} fresh={isFresh(hero)} />
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-1">
                    {others.map((a) => (
                      <Print key={a.id} a={a} label={`Wide option ${wide.indexOf(a) + 1}`} selected={a.selected} onClick={() => !a.selected && pick.mutate(a)} developing={developing} fresh={isFresh(a)} />
                    ))}
                  </div>
                </div>
              )}
              {tall.length > 0 && (
                <div className="grid grid-cols-3 gap-3">
                  {tall.map((a, i) => (
                    <Print key={a.id} a={a} label={`Tall ${i + 1}`} selected={a.selected} onClick={() => !a.selected && pick.mutate(a)} developing={developing} fresh={isFresh(a)} />
                  ))}
                </div>
              )}
            </section>
          )}
          {formats.length > 0 && (
            <section className="space-y-3">
              <Kicker>Every format</Kicker>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {formats.map((a) => (
                  <Print key={a.id} a={a} developing={developing} fresh={isFresh(a)} />
                ))}
              </div>
            </section>
          )}
          {slides.length > 0 && (
            <section className="space-y-3">
              <Kicker right={<span className="font-mono text-[12px] text-muted">{slides.length}</span>}>Instagram carousel</Kicker>
              <div className="scrollbar-thin -mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-2">
                {slides.map((a, i) => (
                  <div key={a.id} className="w-40 shrink-0 snap-start sm:w-48">
                    <Print a={a} label={`Slide ${i + 1}`} developing={developing} fresh={isFresh(a)} />
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
