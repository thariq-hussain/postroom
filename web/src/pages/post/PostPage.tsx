import { StoppedActions, stopReason } from "../../components/StoppedPost";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowLeft, BookOpen, Gauge, ImageIcon, MessageSquare, PenLine, TriangleExclamationPoint, X } from "lucide-react";
import { api } from "../../api/client";
import { PLATFORMS, type Platform, type PostDetail } from "../../api/types";
import { Button, Callout, ErrorBox, Loading, cx } from "../../components/ui";
import { useToast } from "../../components/toast";
import { BottomSheet } from "../../components/motion/BottomSheet";
import { PlatformCarousel } from "../../components/motion/PlatformCarousel";
import { buildPreviewItems, type PreviewId } from "../../components/motion/HPlatformPreviews";
import { usePreviewIdentity } from "../../lib/preview-identity";
import { PausedNote } from "../../components/PausedNote";
import { useAction } from "../../lib/hooks";
import { buzz } from "../../lib/haptics";
import { fmtRelative, platformLabel } from "../../lib/format";
import { ArticleEditor } from "./ArticleEditor";
import { VariantEditor, variantIssues } from "./VariantEditor";
import { ImagesPanel } from "./ImagesPanel";
import { AiEditBox, EditRunPill, QualityPanel, ResearchPanel, normalizeResearch } from "./InfoPanels";
import { ApprovePanel } from "./ApprovePanel";
import { canApproveAgain } from "../../lib/publications";
import { FlushContext, Kicker, StatusTag } from "./bits";
import { DraftProgress } from "./DraftProgress";
import { BrandIcon } from "../../components/platform";

type DeskTab = "article" | Exclude<Platform, "blog"> | "images" | "research" | "quality";

const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

export function PostPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const postId = Number(id);
  const qc = useQueryClient();
  const toast = useToast();
  const reduce = useReducedMotion();

  const post = useQuery({
    queryKey: ["post", postId],
    queryFn: () => api.post(postId),
    enabled: Number.isFinite(postId),
    refetchInterval: (q) =>
      q.state.data?.editRun?.working
        ? 2000
        : q.state.data?.status === "drafting" || q.state.data?.imagesRun?.working
        ? 3000
        : q.state.data?.status === "publishing" ||
            (q.state.data?.publications ?? []).some(
              (x) => x.status === "publishing" || (x.status === "pending" && x.runAt && new Date(x.runAt).getTime() <= Date.now() + 2 * 60_000),
            )
          ? 4000
          : false,
  });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  const suggested = useQuery({
    queryKey: ["suggested", postId],
    queryFn: () => api.suggestedTimes(postId),
    staleTime: 5 * 60_000,
    // A post whose publishing failed (or that has platforms left while others went out) is approved again from here
    // too. Whether it can be approved goes by its publications, not only its status.
    enabled: post.data ? canApproveAgain(post.data) : false,
  });
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard, staleTime: 30_000 });

  // Opened from a notification's Approve button (?approve=1): bring the approve panel into view once the post loads.
  const [search, setSearch] = useSearchParams();
  const wantsApprove = search.get("approve") === "1";
  const loaded = Boolean(post.data);
  useEffect(() => {
    if (!wantsApprove || !loaded) return;
    const t = window.setTimeout(() => {
      document.getElementById("approve-panel")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      buzz(8);
      setSearch(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("approve");
          return next;
        },
        { replace: true },
      );
    }, 350);
    return () => window.clearTimeout(t);
  }, [wantsApprove, loaded, reduce, setSearch]);

  // Flush registry: every editor registers a save function so Approve can save first.
  const flushers = useRef(new Set<() => Promise<void>>());
  const registry = useMemo(
    () => ({
      register: (fn: () => Promise<void>) => {
        flushers.current.add(fn);
        return () => {
          flushers.current.delete(fn);
        };
      },
    }),
    [],
  );
  const flushAll = useCallback(async () => {
    await Promise.all([...flushers.current].map((f) => f()));
  }, []);

  const hadApproval = useRef(false);
  hadApproval.current = Boolean(post.data?.approvals.some((a) => !a.revokedAt));
  const onSaved = useCallback(() => {
    if (hadApproval.current) {
      toast.info("You edited an approved post, so its approval was revoked. Approve again to publish.");
      hadApproval.current = false;
    }
    void qc.invalidateQueries({ queryKey: ["post", postId] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
  }, [qc, postId, toast]);
  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["post", postId] });
  }, [qc, postId]);

  // An edit the user asked for just landed (or failed): say so, since the text changed under them.
  const editWasWorking = useRef(false);
  const editRunNow = post.data?.editRun;
  useEffect(() => {
    const working = Boolean(editRunNow?.working);
    if (editWasWorking.current && !working && editRunNow) {
      if (editRunNow.error) toast.error("The edit didn't go through. The details are under Ask the writer.");
      else toast.success("The writer's edit is in. Have a look at the preview.");
      buzz(8);
    }
    editWasWorking.current = working;
  }, [editRunNow, toast]);

  // A drafting step just finished: reload the post so its preview shows up at once.
  const onStepDone = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["post", postId] });
  }, [qc, postId]);

  const [tab, setTab] = useState<DeskTab>("research");
  const [slide, setSlide] = useState(0);
  const [confirmSkip, setConfirmSkip] = useState(false);

  const approve = useAction(
    async (input: { platforms: Platform[]; at?: string; times?: Partial<Record<Platform, string>> }) => {
      await flushAll();
      return api.approve(postId, input);
    },
    {
      success: (r) =>
        r.artFirst
          ? "Making the art first. The post is approved as soon as it's in, usually within two minutes."
          : (r.scheduled.length ? `Approved. ${r.scheduled.length} ${r.scheduled.length === 1 ? "platform" : "platforms"} scheduled.` : "Approved.") +
        (dash.data?.health.paused ? " Postroom is paused, so nothing goes out until you resume it in Settings." : ""),
      invalidate: [["post", postId], ["dashboard"], ["queue"]],
    },
  );
  const revoke = useAction(() => api.revoke(postId), { success: "Approval revoked. Nothing scheduled will go out.", invalidate: [["post", postId], ["dashboard"], ["queue"]] });
  const skip = useAction(() => api.skipPost(postId), {
    success: "Post skipped.",
    invalidate: [["post", postId], ["dashboard"]],
    onSuccess: () => {
      buzz(12);
      setConfirmSkip(false);
    },
  });

  const { who } = usePreviewIdentity();

  const items = useMemo(
    () => (post.data ? buildPreviewItems(post.data, who, { newsletter: settings.data?.newsletter.enabled !== false }) : []),
    [post.data, who, settings.data?.newsletter.enabled],
  );

  if (!Number.isFinite(postId)) return <ErrorBox error={new Error("That post id is not valid.")} />;
  if (post.isPending) return <Loading label="Loading post" />;
  if (post.isError) return <ErrorBox error={post.error} onRetry={() => post.refetch()} />;

  const p: PostDetail = post.data;
  const banned = settings.data?.profile.bannedPhrases ?? [];
  const dryRun = dash.data?.health.dryRun ?? true;
  const killSwitch = dash.data?.health.killSwitch ?? settings.data?.platforms.killSwitch ?? false;
  const live = settings.data?.platforms.live ?? {};
  const research = normalizeResearch(p.research);
  const variantsByPlatform = new Map(p.variants.map((v) => [v.platform, v]));
  const socialTabs = PLATFORMS.filter((pl) => variantsByPlatform.has(pl));
  const socialOnly = socialTabs.filter((pl): pl is Exclude<Platform, "blog"> => pl !== "blog");
  const isSocial = (t: DeskTab): t is Exclude<Platform, "blog"> => t !== "article" && t !== "images" && t !== "research" && t !== "quality";
  const activeTab: DeskTab = isSocial(tab) && !variantsByPlatform.has(tab) ? (socialOnly[0] ?? "article") : tab;
  const revoked = p.approvals.length > 0 && p.approvals.every((a) => a.revokedAt) && !["published", "skipped"].includes(p.status);
  const blogVariant = variantsByPlatform.get("blog");

  // Keep the preview carousel and the editing desk pointing at the same platform.
  const slideIndex = Math.min(slide, Math.max(0, items.length - 1));
  const onSlide = (i: number) => {
    setSlide(i);
    const pid = items[i]?.id as PreviewId | undefined;
    if (!pid || pid === "newsletter") return;
    setTab(pid === "blog" ? "article" : pid);
  };
  const onTab = (t: DeskTab) => {
    setTab(t);
    const pid: PreviewId | null = t === "article" ? "blog" : isSocial(t) ? t : null;
    const i = pid ? items.findIndex((it) => it.id === pid) : -1;
    if (i >= 0) setSlide(i);
  };

  const openPlatform = (pl: Exclude<Platform, "blog">) => {
    onTab(pl);
    document.getElementById("previews")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  };

  // Research and Quality come first: they are what to read before judging the drafts.
  const deskTabs: { value: DeskTab; label: ReactNode; warn?: number; off?: boolean }[] = [
    { value: "research", label: <><BookOpen className="size-3.5" /> Research</> },
    { value: "quality", label: <><Gauge className="size-3.5" /> Quality</> },
    { value: "article", label: <><PenLine className="size-3.5" /> Article</>, off: blogVariant ? !blogVariant.enabled : false },
    ...socialOnly.map((pl) => {
      const v = variantsByPlatform.get(pl)!;
      return {
        value: pl as DeskTab,
        label: (
          <>
            <BrandIcon id={pl} className="size-3.5" /> {platformLabel(pl)}
          </>
        ),
        warn: variantIssues(pl, v, banned),
        off: !v.enabled,
      };
    }),
    { value: "images", label: <><ImageIcon className="size-3.5" /> Images</> },
  ];

  const enter = reduce ? { opacity: 0 } : { opacity: 0, y: 12 };
  const shown = reduce ? { opacity: 1 } : { opacity: 1, y: 0 };

  return (
    <FlushContext.Provider value={registry}>
      {/* masthead */}
      <motion.header initial={enter} animate={shown} transition={{ type: "spring", stiffness: 260, damping: 26 }} className="mb-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <nav aria-label="Go to" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] font-medium">
            <button
              type="button"
              onClick={() => (location.key !== "default" ? navigate(-1) : navigate("/"))}
              className="inline-flex items-center gap-1.5 rounded-full py-1 pr-1 text-muted transition hover:text-ink"
            >
              <ArrowLeft className="size-3.5" /> Back
            </button>
            <Link to="/posts" className="text-muted transition hover:text-ink">
              All posts
            </Link>
            {["approved", "scheduled", "publishing"].includes(p.status) && (
              <Link to="/queue" className="text-accent hover:underline">
                In the queue
              </Link>
            )}
            {["published", "partially_published"].includes(p.status) && (
              <Link to="/published" className="text-accent hover:underline">
                Results
              </Link>
            )}
            <Link to="/activity" className="text-muted transition hover:text-ink">
              Activity
            </Link>
          </nav>
          {!["published", "skipped"].includes(p.status) && (
            <Button size="sm" variant="ghost" className="rounded-full!" icon={<X className="size-3.5" />} onClick={() => setConfirmSkip(true)}>
              Skip post
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t-2 border-ink pt-2.5">
          <StatusTag status={p.status} />
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
            Post {p.id} <span className="text-faint">/</span> Version {p.version} <span className="text-faint">/</span> Updated {fmtRelative(p.updatedAt)}
          </span>
          {p.status !== "drafting" && <DraftProgress postId={p.id} drafting={false} />}
          {p.storyId && (
            <Link to="/inbox" className="text-[11px] font-semibold uppercase tracking-[0.14em] text-accent hover:underline">
              From story {p.storyId}
            </Link>
          )}
        </div>
        <h1
          className="mt-3 max-w-[18ch] font-display text-[42px] font-black leading-[0.88] tracking-[-0.035em] text-ink sm:text-6xl xl:text-7xl"
          style={{ fontVariationSettings: '"wdth" 72' }}
        >
          {p.title || p.seed || `Post ${p.id}`}
        </h1>
        {p.angle && <p className="mt-3 max-w-2xl text-[15px] leading-snug text-ink-2">{p.angle}</p>}
      </motion.header>

      <div className="mb-6 space-y-3 empty:hidden">
        {p.status === "drafting" && (
          <DraftProgress postId={p.id} drafting onStepDone={onStepDone} onOpenPlatform={openPlatform} />
        )}
        {p.status === "failed" ? (
          <Callout tone="danger" icon={<TriangleExclamationPoint className="size-4" />} title="This post stopped">
            <p>{stopReason(p.error)}</p>
            <div className="mt-2.5">
              <StoppedActions postId={p.id} error={p.error} />
            </div>
          </Callout>
        ) : (
          p.error && (
            <Callout tone="danger" icon={<TriangleExclamationPoint className="size-4" />} title="A step failed">
              {stopReason(p.error)}
            </Callout>
          )
        )}
        {revoked && (
          <Callout tone="warn" icon={<TriangleExclamationPoint className="size-4" />} title="Approval was revoked">
            This post changed after you approved it. The old approval no longer counts. Review the changes and approve again to publish.
          </Callout>
        )}
      </div>

      <div className="grid grid-cols-1 gap-x-8 gap-y-8 fold:max-lg:grid-cols-2 fold:max-lg:gap-x-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        {/* hero preview */}
        <motion.section
          initial={enter}
          animate={shown}
          transition={{ type: "spring", stiffness: 260, damping: 26, delay: 0.05 }}
          aria-label="How it looks"
          id="previews"
          className="scroll-mt-6 min-w-0 fold:max-lg:sticky fold:max-lg:top-[calc(env(safe-area-inset-top)+1rem)] fold:max-lg:col-start-1 fold:max-lg:row-span-3 fold:max-lg:row-start-1 fold:max-lg:self-start xl:col-start-1 xl:row-start-1"
        >
          <Kicker
            className="mb-3"
            right={p.editRun?.working ? <EditRunPill run={p.editRun} /> : <span className="hidden text-[12px] text-muted sm:inline">Swipe, or use the arrows</span>}
          >
            How it looks
          </Kicker>
          {items.length > 0 ? (
            <div className="rounded-[28px] bg-bg-2 px-2 pb-4 pt-3 sm:px-4">
              <PlatformCarousel items={items} index={slideIndex} onIndexChange={onSlide} />
            </div>
          ) : (
            <p className="flex items-center gap-2 rounded-[28px] border border-dashed border-line-strong px-5 py-10 text-[13.5px] text-muted">
              <MessageSquare className="size-4" /> {p.status === "drafting" ? "Each platform's preview shows up here the moment it's written." : "Previews appear here after the article is drafted."}
            </p>
          )}
        </motion.section>

        {/* approve, sticky on desktop */}
        <motion.div
          initial={enter}
          animate={shown}
          transition={{ type: "spring", stiffness: 260, damping: 26, delay: 0.1 }}
          id="approve-panel"
          className="min-w-0 scroll-mt-6 fold:max-lg:col-start-2 fold:max-lg:row-start-1 xl:sticky xl:top-6 xl:col-start-2 xl:row-span-3 xl:row-start-1 xl:self-start"
        >
          <PausedNote className="mb-3" />
          <ApprovePanel
            variants={p.variants}
            approvals={p.approvals}
            publications={p.publications}
            postStatus={p.status}
            dryRun={dryRun}
            killSwitch={killSwitch}
            live={live}
            platformEnabled={settings.data?.platforms.enabled ?? {}}
            slots={settings.data?.schedule.slots ?? {}}
            suggested={suggested.data ?? null}
            hardFailures={p.quality?.hardFailures}
            busy={approve.isPending}
            imagesWorking={Boolean(p.imagesRun?.working)}
            onApprove={(input) => approve.mutate(input)}
            onRevoke={() => revoke.mutate(undefined)}
          />
        </motion.div>

        {/* editing desk */}
        <section aria-label="Edit" className="min-w-0 fold:max-lg:col-start-2 fold:max-lg:row-start-2 xl:col-start-1 xl:row-start-2">
          <Kicker className="mb-3">The desk</Kicker>
          <div role="tablist" aria-label="What to edit" className="mb-6 flex flex-wrap gap-1.5 pb-1">
            {deskTabs.map((t) => {
              const on = activeTab === t.value;
              return (
                <motion.button
                  key={t.value}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  whileTap={{ scale: 0.96 }}
                  onClick={() => onTab(t.value)}
                  className={cx(
                    "relative z-0 flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[13px] font-semibold transition-colors",
                    on ? "border-transparent text-bg" : "border-line-strong text-muted hover:border-ink hover:text-ink",
                  )}
                >
                  {on && <motion.span layoutId="desk-pill" className="absolute inset-0 -z-10 rounded-full bg-ink" transition={reduce ? { duration: 0 } : SPRING} />}
                  <span className={cx("inline-flex items-center gap-1.5", t.off && "line-through opacity-60")}>{t.label}</span>
                  {t.warn ? (
                    <span className="flex size-4 items-center justify-center rounded-full bg-hi text-[10px] font-bold text-hi-ink" aria-label={`${t.warn} warnings`}>
                      {t.warn}
                    </span>
                  ) : null}
                </motion.button>
              );
            })}
          </div>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeTab}
              role="tabpanel"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10, filter: "blur(3px)" }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, filter: "blur(3px)" }}
              transition={{ duration: 0.2 }}
            >
              {activeTab === "article" && (
                <div className="space-y-6">
                  {blogVariant && (
                    <VariantEditor key={`${p.id}-blog`} postId={p.id} variant={blogVariant} bannedPhrases={banned} isLive={Boolean(live.blog)} dryRun={dryRun} onSaved={onSaved} />
                  )}
                  <ArticleEditor key={p.id} post={p} bannedPhrases={banned} onSaved={onSaved} />
                </div>
              )}
              {activeTab === "images" && <ImagesPanel postId={p.id} assets={p.assets} run={p.imagesRun} onChanged={onSaved} />}
              {activeTab === "research" && <ResearchPanel research={research} />}
              {activeTab === "quality" && <QualityPanel quality={p.quality} />}
              {isSocial(activeTab) && variantsByPlatform.get(activeTab) && (
                <VariantEditor
                  key={`${p.id}-${activeTab}`}
                  postId={p.id}
                  variant={variantsByPlatform.get(activeTab)!}
                  bannedPhrases={banned}
                  isLive={Boolean(live[activeTab])}
                  dryRun={dryRun}
                  onSaved={onSaved}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </section>

        {/* ask the writer */}
        <section id="ask-writer" aria-label="Ask the writer" className="scroll-mt-6 min-w-0 fold:max-lg:col-start-2 fold:max-lg:row-start-3 xl:col-start-1 xl:row-start-3">
          <Kicker className="mb-3">Ask the writer</Kicker>
          <p className="mb-4 max-w-xl text-[13.5px] text-muted">Describe the change in plain words. Only the part you choose is rewritten.</p>
          <AiEditBox postId={p.id} platforms={socialTabs} run={p.editRun} onDone={refresh} />
        </section>
      </div>

      <BottomSheet
        open={confirmSkip}
        onClose={() => setConfirmSkip(false)}
        title="Skip this post?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmSkip(false)}>
              Keep it
            </Button>
            <Button variant="danger" loading={skip.isPending} onClick={() => skip.mutate(undefined)}>
              Skip post
            </Button>
          </>
        }
      >
        <p className="text-[14px] leading-relaxed text-ink-2">Skipping cancels any approval and anything scheduled for this post. The draft stays here if you change your mind later.</p>
      </BottomSheet>
    </FlushContext.Provider>
  );
}
