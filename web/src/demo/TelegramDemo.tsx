import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Check, ChevronLeft, Mic, Paperclip, RotateCcw, Send, X } from "lucide-react";
import { PageHeader, cx } from "../components/ui";
import { buzz } from "../lib/haptics";
import { fmtTime, tzLabel } from "../lib/format";
import { Bubble, PHONE_STYLE, StatusBar, TypingBubble, type Msg, type Quote, type ReportRow } from "./HPhone";
import banner from "./banner.jpg";
import carousel from "./carousel-2.jpg";

/**
 * Demo only: a simulated Telegram chat with the Postroom bot, so the daily flow
 * (morning picks, review card, edit by reply, approve, publish report) can be tried without a bot.
 */

const SHORTLIST = [
  { n: 1, title: "Claude Agent SDK adds persistent memory and scoped tool permissions", score: 88, why: "Matches your agents work; you run scoped tools in Atlas.", sources: 5 },
  { n: 2, title: "Open-weights 32B coding model tops agent benchmarks on a single 24 GB GPU", score: 84, why: "You can test it on your home server this week and report real numbers.", sources: 4 },
  { n: 3, title: "Flowkit adds native agent nodes with MCP tool calling", score: 79, why: "Direct overlap with your automation and agent posts.", sources: 3 },
];

const LINKEDIN = `I ran my whole agent team on one 24 GB GPU for a week.

Five agents, one open-weights 32B model, my real workload. No paid API.

What held up: 96% of 1,140 tool calls were correct.
Where it broke: plans longer than six steps.
What I changed: planner hosted, specialists local. About 70% less API spend.

#AIagents #LocalLLM #Homelab`;

const LINKEDIN_EDITED = `Five agents. One 24 GB GPU. My Atlas setup, for a whole week.

96% of 1,140 tool calls were correct. Plans longer than six steps broke.

The fix: planner hosted, specialists local. About 70% less API spend.

#AIagents #LocalLLM #Homelab`;

const X_POST = "I ran my four-agent team on one 24 GB GPU for a week. 96% of tool calls were correct. It broke on long plans. A thread:";
const THREADS = "Spent a week running my agent team on one GPU at home. Most of it worked. Long plans did not. Notes and numbers here: example.com/articles/four-agent-team-one-24gb-gpu";
const SUGGESTED_EDIT = "Punchier first line, and mention my Atlas setup";

const ALL_PLATFORMS = { Blog: true, LinkedIn: true, X: true, Threads: true, Instagram: true };
type PlatformName = keyof typeof ALL_PLATFORMS;
const TARGET_LABEL: Record<string, string> = { all: "every version", article: "article", linkedin: "LinkedIn post", x: "X thread", threads: "Threads post", ig: "Instagram post" };

const REPORT: Record<PlatformName, ReportRow> = {
  Blog: { name: "Blog", glyph: "B", ok: "example.com/articles/four-agent-team-one-24gb-gpu" },
  LinkedIn: { name: "LinkedIn", glyph: "in", ok: "Posted, first comment added" },
  X: { name: "X", glyph: "X", ok: "Thread of 4" },
  Threads: { name: "Threads", glyph: "@", ok: "Posted" },
  Instagram: { name: "Instagram", glyph: "IG", ok: "Posted, carousel of 6", fail: "Token expired 2 days ago. Reconnect in Accounts, then Retry." },
};

const STEPS = [
  { time: "Every 2h", title: "Sources", text: "Every 2 hours Postroom reads your sources, groups duplicate stories and scores them against your topics." },
  { time: "6:30 AM", title: "Top three", text: "At 6:30 AM on weekdays you get the top 3. Tap one, or let it pick #1 after 30 minutes." },
  { time: "6:31 AM", title: "Writing", text: "It researches, writes the article in your voice, checks it, and makes a version for each platform plus images in every size." },
  { time: "6:44 AM", title: "Review card", text: "You get one review card. Approve, edit by replying in plain words, change the image, or skip." },
  { time: "9:00 AM", title: "Publish", text: "The blog goes first, then each social at its slot. You get one report with every link." },
  { time: "Friday", title: "Newsletter", text: "On Friday you get a newsletter draft of the week to approve." },
];

function clock(offsetMin: number) {
  const d = new Date(Date.UTC(2026, 11, 16, 2, 30 + offsetMin));
  return fmtTime(d);
}

function Timeline({ stage }: { stage: number }) {
  const reduce = useReducedMotion();
  const pct = STEPS.length > 1 ? stage / (STEPS.length - 1) : 0;
  return (
    <section aria-label="How a day goes" className="rounded-[28px] border border-line bg-panel p-5 sm:p-6">
      <div className="mb-5 flex items-center gap-3">
        <h2 className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">How a day goes</h2>
        <span className="h-px flex-1 bg-line" aria-hidden />
        <span className="font-mono text-[12px] tabular-nums text-muted">
          {stage + 1} / {STEPS.length}
        </span>
      </div>
      <ol className="relative">
        <span aria-hidden className="absolute bottom-3 left-[15px] top-3 w-0.5 rounded-full bg-line" />
        <motion.span
          aria-hidden
          className="absolute left-[15px] top-3 w-0.5 origin-top rounded-full bg-accent"
          style={{ height: "calc(100% - 24px)" }}
          initial={false}
          animate={{ scaleY: pct }}
          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 120, damping: 22 }}
        />
        {STEPS.map((s, i) => {
          const done = i < stage;
          const cur = i === stage;
          return (
            <li key={s.title} aria-current={cur ? "step" : undefined} className="relative grid grid-cols-[32px_minmax(0,1fr)] gap-3 pb-4 last:pb-0">
              <span className="relative z-10 flex size-8 items-center justify-center">
                {cur && !reduce && <motion.span className="absolute inset-0 rounded-full bg-hi" animate={{ scale: [1, 1.5], opacity: [0.7, 0] }} transition={{ duration: 1.4, repeat: Infinity }} />}
                <motion.span
                  initial={false}
                  animate={{ scale: cur ? 1 : 0.8 }}
                  transition={{ type: "spring", stiffness: 420, damping: 30 }}
                  className={cx(
                    "relative flex size-8 items-center justify-center rounded-full font-mono text-[11px] font-bold transition-colors",
                    cur ? "bg-hi text-hi-ink ring-2 ring-ink" : done ? "bg-accent text-accent-ink" : "border-2 border-line-strong bg-panel text-muted",
                  )}
                >
                  {done ? <Check className="size-4" strokeWidth={3} /> : i + 1}
                </motion.span>
              </span>
              <div className="min-w-0 pt-1">
                <div className="flex items-baseline gap-2">
                  <span className={cx("relative font-display font-extrabold uppercase leading-none tracking-[-0.01em] transition-colors", cur ? "text-[20px] text-ink" : "text-[15px]", !cur && (done ? "text-ink-2" : "text-muted"))} style={{ fontVariationSettings: '"wdth" 80' }}>
                    {s.title}
                  </span>
                  <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-faint">{s.time}</span>
                </div>
                <motion.p
                  initial={false}
                  animate={{ opacity: cur ? 1 : 0.62 }}
                  className={cx("mt-1 leading-relaxed", cur ? "text-[14px] text-ink-2" : "text-[13px] text-muted")}
                >
                  {s.text}
                </motion.p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function TelegramDemoPage() {
  const reduce = useReducedMotion();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [typing, setTyping] = useState(false);
  const [awaitingEdit, setAwaitingEdit] = useState(false);
  const [draft, setDraft] = useState("");
  const [edited, setEdited] = useState(false);
  const [replyTo, setReplyTo] = useState<(Quote & { target: string }) | null>(null);
  const [stage, setStage] = useState(1);
  const [platforms, setPlatforms] = useState({ ...ALL_PLATFORMS });
  const idRef = useRef(0);
  const tRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const timers = useRef<number[]>([]);
  const approvedOn = useRef<PlatformName[]>(Object.keys(ALL_PLATFORMS) as PlatformName[]);

  const push = (m: Omit<Msg, "id" | "time">, advance = 1) => {
    tRef.current += advance;
    const msg = { ...m, id: ++idRef.current, time: clock(tRef.current) };
    setMsgs((x) => [...x, msg]);
    return msg.id;
  };
  const after = (ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, reduce ? Math.min(ms, 300) : ms));
  };
  const later = (ms: number, fn: () => void) => {
    setTyping(true);
    after(ms, () => {
      setTyping(false);
      fn();
    });
  };
  const dimAll = () => setMsgs((x) => x.map((m) => (m.buttons || m.reply ? { ...m, dim: true } : m)));

  const shortlist = () =>
    push(
      {
        from: "bot",
        body: (
          <>
            <b>Good morning, Alex. 3 stories worth a post today</b>
            {"\n\n"}
            {SHORTLIST.map((s) => (
              <span key={s.n}>
                <b>
                  {s.n}. {s.title}
                </b>
                {"\n"}
                <span className="text-muted">
                  Score {s.score} · {s.sources} sources · {s.why}
                </span>
                {"\n\n"}
              </span>
            ))}
            If you don't pick, I'll write about #1 at 7:00 AM.
          </>
        ),
        buttons: [
          [
            { label: "Pick 1", action: "pick1" },
            { label: "Pick 2", action: "pick2", tone: "primary" },
            { label: "Pick 3", action: "pick3" },
          ],
          [
            { label: "None today", action: "none" },
            { label: "Write about...", action: "write" },
          ],
        ],
      },
      0,
    );

  const reviewCard = (linkedinEdited: boolean, isEdit: boolean) => {
    setStage(3);
    const li = linkedinEdited ? LINKEDIN_EDITED : LINKEDIN;
    push({
      from: "bot",
      img: banner,
      reply: { title: "Review card", text: "I ran a four-agent team on one 24 GB GPU for a week", target: "all" },
      body: (
        <>
          <b>Ready for review{isEdit ? " (updated)" : ""}</b>
          {"\n"}I ran a four-agent team on one 24 GB GPU for a week
          {"\n\n"}Quality 86/100 · 6 sources checked · no em dashes or banned phrases
          {"\n"}Critic note: the opening could name the result sooner.
        </>
      ),
    });
    push(
      {
        from: "bot",
        reply: { title: "LinkedIn", text: li.split("\n")[0] ?? "", target: "linkedin" },
        body: (
          <>
            <b>LinkedIn</b> · {li.length}/3000{"\n\n"}
            {li}
            {"\n\n"}First comment: full write-up link
          </>
        ),
      },
      0,
    );
    push(
      {
        from: "bot",
        reply: { title: "X", text: X_POST, target: "x" },
        body: (
          <>
            <b>X</b> · thread of 4 · first post {X_POST.length}/280{"\n\n"}
            {X_POST}
          </>
        ),
      },
      0,
    );
    push(
      {
        from: "bot",
        reply: { title: "Threads", text: THREADS, target: "threads" },
        body: (
          <>
            <b>Threads</b> · {THREADS.length}/500{"\n\n"}
            {THREADS}
          </>
        ),
      },
      0,
    );
    push(
      {
        from: "bot",
        img: carousel,
        reply: { title: "Instagram", text: "6-slide carousel, caption 612/2200", target: "ig" },
        body: (
          <>
            <b>Instagram</b> · 6-slide carousel (slide 2 shown) · caption 612/2200
            {"\n\n"}Blog post goes out first at 9:00 AM. Socials follow at your slots once the article is live.
            {"\n\n"}
            <span className="text-muted">Swipe any part of this card left to reply with a change.</span>
          </>
        ),
        buttons: [
          [{ label: "Approve all", action: "approve", tone: "primary" }],
          [
            { label: "Edit", action: "edit" },
            { label: "New image", action: "image" },
          ],
          [
            { label: "Platforms", action: "platforms" },
            { label: "Schedule", action: "schedule" },
            { label: "Skip", action: "skip", tone: "danger" },
          ],
        ],
      },
      0,
    );
  };

  const reset = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setMsgs([]);
    setTyping(false);
    setAwaitingEdit(false);
    setEdited(false);
    setReplyTo(null);
    setDraft("");
    setStage(1);
    setPlatforms({ ...ALL_PLATFORMS });
    idRef.current = 0;
    tRef.current = 0;
    later(700, shortlist);
  };

  useEffect(() => {
    reset();
    return () => timers.current.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Smooth auto-scroll inside the phone only (never the page).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: reduce ? "auto" : "smooth" });
  }, [msgs, typing, reduce]);

  const startReply = useCallback((q: Quote & { target: string }) => {
    buzz(10);
    setReplyTo(q);
    setAwaitingEdit(true);
    setDraft((d) => d || SUGGESTED_EDIT);
    window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 60);
  }, []);

  const onReply = (m: Msg) => {
    if (m.reply) startReply(m.reply);
  };

  const tap = (a: string) => {
    if (a.startsWith("pick")) {
      dimAll();
      const n = Number(a.slice(4));
      push({ from: "me", body: `Pick ${n}` });
      setStage(2);
      later(900, () => {
        push({
          from: "bot",
          body: (
            <>
              Got it. Researching <b>story {n}</b>: reading 4 sources and searching for anything newer than 48 hours.
            </>
          ),
        });
        later(1500, () => {
          push({ from: "bot", body: "Drafting the article in your voice, then a strict critic pass, then one version per platform. Making images after that." }, 6);
          later(1800, () => reviewCard(false, false));
        });
      });
      return;
    }
    if (a === "none") {
      dimAll();
      push({ from: "me", body: "None today" });
      later(700, () => push({ from: "bot", body: "No post today. I'll learn from this: lowering the weight on these 3 topics a little.", buttons: [[{ label: "Start over", action: "restart" }]] }));
      return;
    }
    if (a === "write") {
      dimAll();
      push({ from: "me", body: "/write https://ai-notes.example.com/2026/Dec/14/32b-coder/" });
      setStage(2);
      later(900, () => {
        push({ from: "bot", body: "Writing about that link. I'll pull related coverage and send a review card." });
        later(1600, () => reviewCard(false, false));
      });
      return;
    }
    if (a === "edit") {
      push({
        from: "bot",
        reply: { title: "Edit", text: "What should change?", target: "all" },
        body: "What should change? Reply to this message. Pick what it applies to first, or it applies to everything.",
        buttons: [
          [
            { label: "All", action: "t-all" },
            { label: "Article", action: "t-article" },
            { label: "LinkedIn", action: "t-linkedin", tone: "primary" },
          ],
          [
            { label: "X", action: "t-x" },
            { label: "Threads", action: "t-threads" },
            { label: "Instagram", action: "t-ig" },
          ],
        ],
      });
      setAwaitingEdit(true);
      setReplyTo({ title: "Edit", text: "What should change?", target: "all" });
      setDraft(SUGGESTED_EDIT);
      return;
    }
    if (a.startsWith("t-")) {
      const target = a.slice(2);
      push({ from: "me", body: `Edit: ${target === "ig" ? "instagram" : target}` });
      startReply({ title: "Edit", text: `Applies to the ${TARGET_LABEL[target] ?? target}`, target });
      return;
    }
    if (a === "image") {
      push({ from: "me", body: "New image" });
      later(1400, () => push({ from: "bot", img: banner, body: "New background made from the article's key idea. All 7 sizes re-rendered. Still in test mode, nothing posted." }));
      return;
    }
    if (a === "platforms") {
      const row = (Object.keys(platforms) as PlatformName[]).map((p) => ({ label: p, action: `p-${p}`, check: platforms[p] }));
      push({ from: "bot", body: "Tap to turn a platform on or off for this post.", buttons: [row.slice(0, 3), row.slice(3)] });
      return;
    }
    if (a.startsWith("p-")) {
      const p = a.slice(2) as PlatformName;
      const next = { ...platforms, [p]: !platforms[p] };
      setPlatforms(next);
      // Update the toggles in place, like Telegram edits its inline keyboard.
      setMsgs((x) => x.map((m) => (m.buttons?.some((r) => r.some((b) => b.action === a)) ? { ...m, buttons: m.buttons.map((r) => r.map((b) => (b.action.startsWith("p-") ? { ...b, check: next[b.action.slice(2) as PlatformName] } : b))) } : m)));
      push({ from: "bot", body: `${p} is now ${next[p] ? "on" : "off"} for this post.` });
      return;
    }
    if (a === "schedule") {
      push({
        from: "bot",
        body: "When should it go out?",
        buttons: [
          [
            { label: "Now", action: "approve-now" },
            { label: "Next slots", action: "approve", tone: "primary" },
          ],
          [{ label: "Tomorrow 9:00 AM", action: "approve-tmrw" }],
        ],
      });
      return;
    }
    if (a === "skip") {
      dimAll();
      push({ from: "me", body: "Skip" });
      setReplyTo(null);
      setAwaitingEdit(false);
      later(600, () => push({ from: "bot", body: "Skipped. The story stays in your Inbox if you change your mind.", buttons: [[{ label: "Start over", action: "restart" }]] }));
      return;
    }
    if (a.startsWith("approve")) {
      dimAll();
      setReplyTo(null);
      setAwaitingEdit(false);
      push({ from: "me", body: "Approve all" });
      const on = (Object.keys(platforms) as PlatformName[]).filter((p) => platforms[p]);
      approvedOn.current = on;
      setStage(4);
      const slots: Record<string, string> =
        a === "approve-now"
          ? { Blog: "now", LinkedIn: "after blog is live", X: "after blog is live", Threads: "after blog is live", Instagram: "after blog is live" }
          : a === "approve-tmrw"
            ? { Blog: "Thu 9:00 AM", LinkedIn: "Thu 9:30 AM", X: "Thu 10:00 AM", Threads: "Thu 12:30 PM", Instagram: "Thu 7:00 PM" }
            : { Blog: "9:00 AM", LinkedIn: "9:30 AM", X: "10:00 AM", Threads: "12:30 PM", Instagram: "7:00 PM" };
      later(700, () => {
        push({
          from: "bot",
          body: (
            <>
              <b>Approved and scheduled</b> ({tzLabel()} time){"\n"}
              {on.map((p) => `${p}: ${slots[p]}\n`).join("")}
              {"\n"}Approval is locked to this exact text and these images. Any edit cancels it until you approve again.
              {"\n"}Test mode is on, so this run is a rehearsal.
            </>
          ),
          buttons: [[{ label: "Skip ahead to the report", action: "report", tone: "primary" }]],
        });
      });
      return;
    }
    if (a === "report") {
      dimAll();
      const rows = approvedOn.current.map((p) => REPORT[p]);
      later(900, () =>
        push(
          {
            from: "bot",
            body: (
              <>
                <b>Publish report</b> · test mode
              </>
            ),
            report: { rows, retried: false },
            buttons: [
              [
                ...(approvedOn.current.includes("Instagram") ? [{ label: "Retry Instagram", action: "retry" }] : []),
                { label: "Start over", action: "restart" },
              ],
            ],
          },
          150,
        ),
      );
      return;
    }
    if (a === "retry") {
      setMsgs((x) =>
        x.map((m) =>
          m.report && !m.report.retried
            ? { ...m, report: { ...m.report, retried: true }, buttons: m.buttons?.map((r) => r.filter((b) => b.action !== "retry")) }
            : m,
        ),
      );
      after(1100, () => push({ from: "bot", body: "Instagram: posted (carousel of 6). All done." }));
      return;
    }
    if (a === "restart") reset();
  };

  const onReportSettled = useCallback(() => {
    timers.current.push(
      window.setTimeout(() => {
        setStage(5);
        setMsgs((x) => [
          ...x,
          {
            id: ++idRef.current,
            from: "bot",
            time: clock(tRef.current),
            body: "Stats come in every 6 hours. You'll see them in Published and in Friday's newsletter draft.",
          },
        ]);
      }, 700),
    );
  }, []);

  const sendEdit = () => {
    if (!draft.trim() || !awaitingEdit) return;
    const target = replyTo?.target ?? "all";
    dimAll();
    push({ from: "me", body: draft, quote: replyTo ? { title: replyTo.title === "Edit" ? "Postroom" : `Postroom, ${replyTo.title}`, text: replyTo.text } : undefined });
    setDraft("");
    setAwaitingEdit(false);
    setReplyTo(null);
    setEdited(true);
    setStage(2);
    later(1300, () => {
      push({ from: "bot", body: `Rewrote the ${TARGET_LABEL[target] ?? "post"}. Your old approval is cancelled, here's the new card. I saved this edit so future drafts learn from it.` });
      reviewCard(target === "linkedin" || target === "all", true);
    });
  };

  const nowTime = clock(tRef.current);

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <style>{PHONE_STYLE}</style>
      <PageHeader
        kicker="Demo"
        title="Telegram preview"
        subtitle="Your mornings happen here. Tap the buttons, swipe a message to reply. Everything is simulated."
        actions={
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            onClick={reset}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-line-strong px-4 text-[13px] font-semibold text-ink-2 transition hover:border-ink hover:text-ink"
          >
            <RotateCcw className="size-4" /> Start over
          </motion.button>
        }
      />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)] lg:items-start">
        {/* the phone */}
        <div className="tg-phone mx-auto w-full max-w-[400px] lg:sticky lg:top-6">
          <div className="rounded-[54px] p-[11px] shadow-card" style={{ background: "var(--tg-bezel)" }}>
            <div className="relative flex h-[min(800px,82dvh)] min-h-[560px] flex-col overflow-hidden rounded-[44px] bg-bg">
              <div className="absolute inset-x-0 top-0 z-20" style={{ background: "var(--tg-glass)", backdropFilter: "blur(16px)" }}>
                <StatusBar time={nowTime} />
                <div className="flex items-center gap-2 border-b border-line px-3 pb-2.5">
                  <span className="flex items-center text-accent" aria-hidden>
                    <ChevronLeft className="size-6" />
                    <span className="-ml-1 rounded-full bg-accent px-1.5 text-[11px] font-bold leading-[18px] text-accent-ink">3</span>
                  </span>
                  <div className="min-w-0 flex-1 text-center leading-tight">
                    <div className="text-[15.5px] font-semibold text-ink">Postroom</div>
                    <div className="h-4 text-[12px] text-muted" aria-live="polite">
                      <AnimatePresence mode="wait" initial={false}>
                        <motion.span key={typing ? "t" : "b"} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} className={cx("inline-block", typing && "text-accent")}>
                          {typing ? "typing..." : "bot"}
                        </motion.span>
                      </AnimatePresence>
                    </div>
                  </div>
                  <span className="flex size-9 items-center justify-center rounded-full bg-accent font-display text-[15px] font-black text-accent-ink" aria-hidden>
                    P
                  </span>
                </div>
              </div>

              <div ref={scrollRef} className="tg-wall scrollbar-thin flex-1 space-y-2 overflow-y-auto overflow-x-hidden px-2.5 pb-4 pt-[108px]" role="log" aria-label="Chat with Postroom">
                <div className="flex justify-center py-1">
                  <span className="rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-ink-2" style={{ background: "var(--tg-glass)" }}>
                    Today
                  </span>
                </div>
                {msgs.map((m) => (
                  <Bubble key={m.id} m={m} onTap={tap} onReply={onReply} onReportSettled={m.report ? onReportSettled : undefined} />
                ))}
                <AnimatePresence>{typing && <TypingBubble key="typing" />}</AnimatePresence>
              </div>

              <div className="relative z-10 border-t border-line" style={{ background: "var(--tg-glass)", backdropFilter: "blur(16px)" }}>
                <AnimatePresence initial={false}>
                  {replyTo && (
                    <motion.div
                      key="reply"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ type: "spring", stiffness: 420, damping: 36 }}
                      className="overflow-hidden"
                    >
                      <div className="flex items-center gap-2.5 px-3 pt-2">
                        <ArrowRight className="size-4 -scale-x-100 text-accent" aria-hidden />
                        <div className="min-w-0 flex-1 border-l-2 border-accent pl-2 leading-tight">
                          <div className="text-[12.5px] font-semibold text-accent">Reply to {replyTo.title === "Edit" ? "Postroom" : replyTo.title}</div>
                          <div className="truncate text-[12.5px] text-ink-2">{replyTo.text}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setReplyTo(null);
                            setAwaitingEdit(false);
                            setDraft("");
                          }}
                          aria-label="Cancel reply"
                          className="flex size-8 items-center justify-center rounded-full text-muted hover:bg-ink/10 hover:text-ink"
                        >
                          <X className="size-4" />
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
                <form
                  className="flex items-center gap-2 px-2.5 pb-6 pt-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendEdit();
                  }}
                >
                  <span className="flex size-9 shrink-0 items-center justify-center text-muted" aria-hidden>
                    <Paperclip className="size-5" />
                  </span>
                  <input
                    ref={inputRef}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    disabled={!awaitingEdit}
                    aria-label="Message"
                    placeholder={awaitingEdit ? "Reply with your change" : "Tap a button, or swipe a card"}
                    className="h-10 min-w-0 flex-1 rounded-full border border-line bg-panel px-4 text-[16px] text-ink transition placeholder:text-faint focus:border-accent focus:outline-none disabled:opacity-70"
                  />
                  <AnimatePresence mode="popLayout" initial={false}>
                    {awaitingEdit && draft.trim() ? (
                      <motion.button
                        key="send"
                        type="submit"
                        aria-label="Send"
                        initial={reduce ? { opacity: 0 } : { scale: 0, rotate: -60 }}
                        animate={reduce ? { opacity: 1 } : { scale: 1, rotate: 0 }}
                        exit={reduce ? { opacity: 0 } : { scale: 0 }}
                        whileTap={{ scale: 0.9 }}
                        transition={{ type: "spring", stiffness: 520, damping: 28 }}
                        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink"
                      >
                        <Send className="size-4" />
                      </motion.button>
                    ) : (
                      <motion.span
                        key="mic"
                        aria-hidden
                        initial={reduce ? { opacity: 0 } : { scale: 0 }}
                        animate={reduce ? { opacity: 1 } : { scale: 1 }}
                        exit={reduce ? { opacity: 0 } : { scale: 0 }}
                        className="flex size-10 shrink-0 items-center justify-center text-muted"
                      >
                        <Mic className="size-5" />
                      </motion.span>
                    )}
                  </AnimatePresence>
                </form>
                <span aria-hidden className="absolute bottom-1.5 left-1/2 h-1 w-32 -translate-x-1/2 rounded-full bg-ink/70" />
              </div>
            </div>
          </div>
        </div>

        {/* side panel */}
        <div className="space-y-5 text-[14.5px] leading-relaxed text-ink-2">
          <Timeline stage={stage} />
          <section className="rounded-[28px] border border-line bg-panel p-5 sm:p-6">
            <div className="mb-3 flex items-center gap-3">
              <h2 className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">Try these</h2>
              <span className="h-px flex-1 bg-line" aria-hidden />
            </div>
            <ul className="space-y-2">
              {[
                "Pick 2, then swipe the LinkedIn message left (or press its Reply button) and send the suggested change.",
                "Platforms to turn Instagram off before approving.",
                "Approve all, then skip ahead to the publish report and retry Instagram.",
              ].map((t, i) => (
                <li key={t} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-1">
                  <span className="font-display text-[20px] font-black leading-none text-accent" style={{ fontVariationSettings: '"wdth" 70' }}>
                    {i + 1}
                  </span>
                  <span>{t}</span>
                </li>
              ))}
            </ul>
            <AnimatePresence>
              {edited && (
                <motion.p initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="mt-3 overflow-hidden">
                  <span className="bg-hi px-1 font-semibold text-hi-ink">That edit is now part of what the writer learns from.</span>
                </motion.p>
              )}
            </AnimatePresence>
          </section>
          <Link
            to="/posts/42"
            className="group flex items-center justify-between gap-4 rounded-[28px] bg-accent p-5 text-accent-ink transition hover:bg-accent-deep sm:p-6"
          >
            <span>
              <span className="block text-[11px] font-semibold uppercase tracking-[0.14em] opacity-75">Same post, full screen</span>
              <span className="mt-1 block font-display text-[26px] font-black uppercase leading-[0.9]" style={{ fontVariationSettings: '"wdth" 72' }}>
                Open the post workspace
              </span>
            </span>
            <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-panel text-ink transition-transform group-hover:translate-x-1">
              <ArrowRight className="size-5" />
            </span>
          </Link>
        </div>
      </div>
    </div>
  );
}
