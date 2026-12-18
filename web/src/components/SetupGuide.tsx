import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Check, FlaskConical, KeyRound, LoaderCircle, Play, RefreshCw, X } from "lucide-react";
import { api, isDemo } from "../api/client";
import type { AccountKind, Dashboard, PublicAccount, PubSummary, Settings } from "../api/types";
import { Button, cx } from "./ui";
import { CAPS, DISPLAY, FillBar, SOFT, SPRING, Stamp, wdth } from "./motion/IKit";
import { useAction } from "../lib/hooks";
import { buzz } from "../lib/haptics";
import { fmtRelative } from "../lib/format";

// ---------------------------------------------------------------- what the guide walks through

type GuideAccount = { kind: AccountKind; name: string; job: string; needed?: boolean; publishes?: boolean };

/** The accounts a first run needs, in the order worth connecting them. */
export const GUIDE_ACCOUNTS: GuideAccount[] = [
  { kind: "anthropic", name: "Anthropic", job: "Writes and checks every draft", needed: true },
  { kind: "gemini", name: "Google Gemini", job: "Makes the background images" },
  { kind: "github", name: "GitHub", job: "Commits articles to your blog", publishes: true },
  { kind: "linkedin", name: "LinkedIn", job: "Posts to your profile", publishes: true },
  { kind: "x", name: "X", job: "Posts and threads", publishes: true },
  { kind: "threads", name: "Threads", job: "Posts to Threads", publishes: true },
  { kind: "instagram", name: "Instagram", job: "Caption and carousel", publishes: true },
  { kind: "listmonk", name: "Listmonk", job: "Sends the weekly newsletter", publishes: true },
];

// ---------------------------------------------------------------- local memory (per browser)

const DISMISSED = "postroom-setup-dismissed";
const OPENED = "postroom-setup-open";
const TESTS = "postroom-setup-tests";

type TestMemo = Partial<Record<AccountKind, { ok: boolean; at: string; detail: string }>>;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode: the guide simply forgets */
  }
}
function readTests(): TestMemo {
  try {
    return JSON.parse(read(TESTS) ?? "{}") as TestMemo;
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------- state of each step

export type GuideState = {
  accounts: PublicAccount[];
  tests: TestMemo;
  health: Dashboard["health"] | undefined;
  live: Settings["platforms"]["live"] | undefined;
  queue: PubSummary[] | undefined;
  today: Dashboard["today"] | undefined;
};

export type StepId = "signin" | "connect" | "test" | "testmode" | "testday";

/** Tested means a passing test this browser ran, or a passing check the server recorded. */
export function accountTested(a: PublicAccount | undefined, tests: TestMemo): boolean | null {
  if (!a?.connected) return null;
  const memo = tests[a.kind];
  if (memo) return memo.ok;
  if (a.status === "error" || a.status === "expired") return false;
  return a.lastCheckedAt && (a.status === "ok" || a.status === "expiring") ? true : null;
}

export function guideSteps(s: GuideState): Record<StepId, boolean> {
  const by = new Map(s.accounts.map((a) => [a.kind, a]));
  const connected = GUIDE_ACCOUNTS.filter((g) => by.get(g.kind)?.connected);
  const anyLive = Object.values(s.live ?? {}).some(Boolean);
  return {
    signin: true,
    connect: Boolean(by.get("anthropic")?.connected) && connected.some((g) => g.publishes),
    test: connected.length > 0 && connected.every((g) => accountTested(by.get(g.kind), s.tests) === true),
    testmode: Boolean(s.health?.dryRun) || !anyLive,
    testday: (s.queue ?? []).some((p) => p.status === "published" && p.dryRun),
  };
}

/** Show the guide on a fresh install (nothing connected), or when the user opened it, until they hide it. */
export function useSetupGuide(accounts: PublicAccount[] | undefined) {
  const loc = useLocation();
  const nav = useNavigate();
  const [dismissed, setDismissed] = useState(() => read(DISMISSED) === "1");
  const [opened, setOpened] = useState(() => read(OPENED) === "1");
  const asked = new URLSearchParams(loc.search).get("setup") === "1";

  useEffect(() => {
    if (!asked) return;
    write(DISMISSED, null);
    write(OPENED, "1");
    setDismissed(false);
    setOpened(true);
    nav({ pathname: loc.pathname, search: "" }, { replace: true });
  }, [asked, loc.pathname, nav]);

  const fresh = accounts !== undefined && !accounts.some((a) => a.connected);
  useEffect(() => {
    // Once it has appeared it stays through the whole walk, even after the first account connects.
    if (fresh && !dismissed && !opened) {
      write(OPENED, "1");
      setOpened(true);
    }
  }, [fresh, dismissed, opened]);

  return {
    visible: accounts !== undefined && !dismissed && (fresh || opened || asked),
    dismiss: () => {
      write(DISMISSED, "1");
      write(OPENED, null);
      setDismissed(true);
      setOpened(false);
    },
  };
}

// ---------------------------------------------------------------- pieces

function StepMark({ n, done }: { n: number; done: boolean }) {
  const reduce = useReducedMotion();
  return (
    <span className="relative flex size-11 shrink-0 items-center justify-center sm:size-12">
      <AnimatePresence initial={false} mode="popLayout">
        {done ? (
          <motion.span
            key="done"
            className="absolute inset-0 flex items-center justify-center rounded-full bg-ink text-bg"
            initial={reduce ? { opacity: 0 } : { scale: 0.3, rotate: -40, opacity: 0 }}
            animate={{ scale: 1, rotate: 0, opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ type: "spring", stiffness: 520, damping: 24 }}
          >
            <Check className="size-5" strokeWidth={3} />
          </motion.span>
        ) : (
          <motion.span
            key="todo"
            className={cx(DISPLAY, "absolute inset-0 flex items-center justify-center rounded-full border-2 border-ink text-[22px] font-black tabular-nums text-ink")}
            style={wdth(70)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            {n}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

function Step({
  n,
  done,
  active,
  title,
  lede,
  children,
  onToggle,
}: {
  n: number;
  done: boolean;
  active: boolean;
  title: string;
  lede: ReactNode;
  children?: ReactNode;
  onToggle?: () => void;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.li
      layout={!reduce}
      transition={SOFT}
      className={cx("relative flex gap-4 py-5 sm:gap-5", active && "before:absolute before:-left-5 before:bottom-5 before:top-5 before:w-1 before:rounded-full before:bg-hi sm:before:-left-7")}
    >
      <StepMark n={n} done={done} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3
            className={cx(DISPLAY, "text-[26px] font-black uppercase sm:text-[30px]", done && !active ? "text-muted line-through decoration-2" : "text-ink")}
            style={wdth(72)}
          >
            {onToggle && children ? (
              <button type="button" onClick={onToggle} aria-expanded={active} className="text-left uppercase hover:text-accent">
                {title}
              </button>
            ) : (
              title
            )}
          </h3>
          {done && <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ok">Done</span>}
        </div>
        <div className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-ink-2">{lede}</div>
        <AnimatePresence initial={false}>
          {active && children && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={SOFT}
              className="overflow-hidden"
            >
              <div className="pt-4">{children}</div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.li>
  );
}

function AccountRow({
  g,
  account,
  tested,
  memo,
  testing,
  onTest,
  i,
}: {
  g: GuideAccount;
  account: PublicAccount | undefined;
  tested: boolean | null;
  memo: TestMemo[AccountKind];
  testing: boolean;
  onTest: () => void;
  i: number;
}) {
  const reduce = useReducedMotion();
  const connected = Boolean(account?.connected);
  const chip = !connected
    ? { t: g.needed ? "Needed" : "Not yet", c: g.needed ? "bg-hi text-hi-ink" : "border border-line-strong text-muted" }
    : tested === true
      ? { t: "Tested", c: "bg-ink text-bg" }
      : tested === false
        ? { t: "Test failed", c: "bg-danger text-accent-ink" }
        : { t: "Connected", c: "border border-ink text-ink" };
  return (
    <motion.li
      initial={{ opacity: 0, y: reduce ? 0 : 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...SOFT, delay: Math.min(i, 10) * 0.03 }}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-3"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-semibold text-ink">{g.name}</span>
          <motion.span layout={!reduce} transition={SPRING} className={cx("rounded-[8px] px-1.5 py-px text-[10.5px] font-bold uppercase tracking-[0.1em]", chip.c)}>
            {chip.t}
          </motion.span>
        </div>
        <div className="truncate text-[12.5px] text-muted">
          {tested === false && memo?.detail ? <span className="text-danger">{memo.detail}</span> : g.job}
          {tested === true && memo?.at ? <span className="text-faint"> · tested {fmtRelative(memo.at)}</span> : null}
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        {connected ? (
          <Button size="sm" variant={tested === true ? "ghost" : "secondary"} loading={testing} icon={<FlaskConical className="size-3.5" />} onClick={onTest}>
            Test
          </Button>
        ) : (
          <Link
            to={`/accounts#account-${g.kind}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink px-3.5 text-[13px] font-semibold text-bg transition-colors hover:bg-ink-2"
          >
            <KeyRound className="size-3.5" /> Connect
          </Link>
        )}
      </div>
    </motion.li>
  );
}

// ---------------------------------------------------------------- the guide

export function SetupGuide({ accounts, dash, onDismiss }: { accounts: PublicAccount[]; dash: Dashboard | undefined; onDismiss: () => void }) {
  const reduce = useReducedMotion();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  const queue = useQuery({ queryKey: ["queue"], queryFn: api.queue, refetchInterval: 30_000 });
  const [tests, setTests] = useState<TestMemo>(readTests);
  const [testingKind, setTestingKind] = useState<AccountKind | null>(null);
  const by = useMemo(() => new Map(accounts.map((a) => [a.kind, a])), [accounts]);

  const remember = (kind: AccountKind, r: { ok: boolean; detail: string }) => {
    setTests((t) => {
      const next = { ...t, [kind]: { ok: r.ok, detail: r.detail, at: new Date().toISOString() } };
      write(TESTS, JSON.stringify(next));
      return next;
    });
  };

  const testOne = useAction(
    async (kind: AccountKind) => {
      setTestingKind(kind);
      try {
        return await api.testAccount(kind);
      } finally {
        setTestingKind(null);
      }
    },
    {
      success: (r, kind) => (r.ok ? `${GUIDE_ACCOUNTS.find((g) => g.kind === kind)?.name ?? kind} works.` : null),
      invalidate: [["accounts"]],
      onSuccess: (r, kind) => {
        remember(kind, r);
        buzz(r.ok ? 8 : [10, 40, 10]);
      },
    },
  );
  const testAll = useAction(
    async () => {
      const kinds = GUIDE_ACCOUNTS.filter((g) => by.get(g.kind)?.connected).map((g) => g.kind);
      let passed = 0;
      for (const kind of kinds) {
        setTestingKind(kind);
        try {
          const r = await api.testAccount(kind);
          remember(kind, r);
          if (r.ok) passed++;
        } catch (e) {
          remember(kind, { ok: false, detail: e instanceof Error ? e.message : "The test did not run." });
        }
      }
      setTestingKind(null);
      return { passed, total: kinds.length };
    },
    {
      success: (r) => (r.passed === r.total ? `All ${r.total} accounts work.` : `${r.passed} of ${r.total} accounts work. The others show why.`),
      invalidate: [["accounts"]],
      onSuccess: (r) => buzz(r.passed === r.total ? [8, 30, 12] : 14),
      onError: () => setTestingKind(null),
    },
  );
  const run = useAction((job: "ingest" | "shortlist") => api.runJob(job), {
    success: (_r, job) => (job === "ingest" ? "Fetching sources now. Stories are scored over the next few minutes." : "Building the shortlist now."),
    invalidate: [["dashboard"]],
    onSuccess: () => buzz(10),
  });

  const state: GuideState = {
    accounts,
    tests,
    health: dash?.health,
    live: settings.data?.platforms.live,
    queue: queue.data?.items,
    today: dash?.today,
  };
  const done = guideSteps(state);
  const order: StepId[] = ["signin", "connect", "test", "testmode", "testday"];
  const doneCount = order.filter((k) => done[k]).length;
  const active = order.find((k) => !done[k]) ?? null;
  // null follows the first unfinished step; "none" means the user folded everything away.
  const [open, setOpen] = useState<StepId | "none" | null>(null);
  const shown = open ?? active;
  const allDone = active === null;

  const connected = GUIDE_ACCOUNTS.filter((g) => by.get(g.kind)?.connected);
  const testedCount = connected.filter((g) => accountTested(by.get(g.kind), tests) === true).length;
  const liveList = Object.entries(settings.data?.platforms.live ?? {})
    .filter(([, v]) => v)
    .map(([k]) => k);
  const today = dash?.today;
  const dryPublished = (queue.data?.items ?? []).find((p) => p.status === "published" && p.dryRun);

  const toggle = (id: StepId) => setOpen(shown === id ? "none" : id);

  return (
    <motion.section
      aria-label="Setup"
      initial={{ opacity: 0, y: reduce ? 0 : 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SOFT}
      className="overflow-hidden rounded-[28px] border-2 border-ink bg-panel"
    >
      {/* masthead */}
      <div className="relative grid grid-cols-1 gap-5 border-b-2 border-ink px-5 pb-5 pt-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:px-7 sm:pt-5">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <span className={CAPS}>First run</span>
            <span aria-hidden className="h-px flex-1 bg-line-strong" />
            {isDemo() && <span className="text-[11px] text-faint">Preview: nothing is saved</span>}
          </div>
          <h2 className={cx(DISPLAY, "mt-2 text-[44px] font-black uppercase sm:text-6xl")} style={wdth(66)}>
            {allDone ? (
              <>
                Ready to <span className="bg-hi px-1 text-hi-ink">print</span>
              </>
            ) : (
              <>
                Set up the <span className="bg-hi px-1 text-hi-ink">press</span>
              </>
            )}
          </h2>
          <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-ink-2">
            {allDone
              ? "Everything is connected and tested, and one full day ran in test mode. Look over the dry run in the Queue, then turn on real posting one platform at a time in Settings."
              : "Five steps from an empty install to a full day run in test mode. Nothing is posted for real while you do this."}
          </p>
        </div>
        <div className="flex items-end gap-4 sm:flex-col sm:items-end sm:justify-between">
          <button
            type="button"
            onClick={() => {
              buzz(6);
              onDismiss();
            }}
            className="order-last inline-flex items-center gap-1 rounded-full px-2 py-1 text-[12.5px] font-semibold text-muted transition-colors hover:text-ink sm:order-first"
            aria-label="Hide the setup guide"
          >
            <X className="size-3.5" /> {allDone ? "Done, hide this" : "Hide guide"}
          </button>
          <div className="flex items-baseline gap-1.5">
            <span className={cx(DISPLAY, "text-[76px] font-black tabular-nums leading-[0.8] text-ink")} style={wdth(62)}>
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={doneCount}
                  className="inline-block"
                  initial={reduce ? { opacity: 0 } : { y: 24, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={reduce ? { opacity: 0 } : { y: -24, opacity: 0 }}
                  transition={SPRING}
                >
                  {doneCount}
                </motion.span>
              </AnimatePresence>
            </span>
            <span className={CAPS}>of {order.length}</span>
          </div>
        </div>
        <FillBar value={doneCount} max={order.length} tone="ink" thresholds={false} className="sm:col-span-2" />
        {allDone && (
          <div className="pointer-events-none absolute right-6 top-16 hidden sm:block">
            <Stamp tone="ok">Tested</Stamp>
          </div>
        )}
      </div>

      <LayoutGroup id="setup-steps">
        <ol className="divide-y divide-line px-5 sm:px-7">
          <Step
            n={1}
            done={done.signin}
            active={shown === "signin"}
            title="Sign in"
            lede={
              <>
                You are in. The password is the <code className="font-mono text-[12.5px]">ADMIN_PASSWORD</code> set on the server, and the session lasts until you sign out.
              </>
            }
          />

          <Step
            n={2}
            done={done.connect}
            active={shown === "connect"}
            onToggle={() => toggle("connect")}
            title="Connect accounts"
            lede={
              <>
                Paste each key once in Accounts. Anthropic is needed for writing; connect at least one place to publish. Keys are stored encrypted and never shown again.{" "}
                {shown !== "connect" && (
                  <button type="button" onClick={() => toggle("connect")} className="font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                    {connected.length} of {GUIDE_ACCOUNTS.length} connected
                  </button>
                )}
              </>
            }
          >
            <ul className="divide-y divide-line border-y border-line">
              {GUIDE_ACCOUNTS.map((g, i) => (
                <AccountRow
                  key={g.kind}
                  g={g}
                  i={i}
                  account={by.get(g.kind)}
                  tested={accountTested(by.get(g.kind), tests)}
                  memo={tests[g.kind]}
                  testing={testingKind === g.kind}
                  onTest={() => testOne.mutate(g.kind)}
                />
              ))}
            </ul>
            <Link to="/accounts" className="mt-3 inline-flex items-center gap-1 text-[13px] font-semibold text-ink hover:text-accent">
              All accounts, including sources and research <ArrowRight className="size-3.5" />
            </Link>
          </Step>

          <Step
            n={3}
            done={done.test}
            active={shown === "test"}
            onToggle={() => toggle("test")}
            title="Press Test on each"
            lede={
              connected.length === 0
                ? "Once an account is connected, Test sends one harmless read-only call to prove the key works."
                : `${testedCount} of ${connected.length} connected ${connected.length === 1 ? "account" : "accounts"} tested. Test sends one harmless read-only call, so a typo shows up now and not on the morning of a post.`
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="ink"
                disabled={connected.length === 0}
                loading={testAll.isPending}
                icon={<RefreshCw className="size-4" />}
                onClick={() => testAll.mutate(undefined)}
              >
                Test all connected
              </Button>
              {testAll.isPending && testingKind && (
                <span className="inline-flex items-center gap-1.5 text-[13px] text-muted">
                  <LoaderCircle className="size-3.5 animate-spin" /> {GUIDE_ACCOUNTS.find((g) => g.kind === testingKind)?.name}
                </span>
              )}
            </div>
            {connected.some((g) => accountTested(by.get(g.kind), tests) === false) && (
              <p className="mt-3 text-[13px] text-danger">
                A failed test usually means a wrong or expired key, or a missing id. Fix it in{" "}
                <Link to="/accounts" className="font-semibold underline underline-offset-4">
                  Accounts
                </Link>{" "}
                and test again.
              </p>
            )}
          </Step>

          <Step
            n={4}
            done={done.testmode}
            active={shown === "testmode" || !done.testmode}
            title="Keep test mode on"
            lede={
              done.testmode
                ? dash?.health.dryRun
                  ? "Test mode is on for this server (DRY_RUN), so every publish writes down what it would send and posts nothing. Leave it on for the first week."
                  : "Every platform is set to dry run in Settings, so nothing is posted for real. Leave it that way for the first week."
                : `Real posting is on for ${liveList.join(", ")}. Turn it off in Settings until the test day looks right.`
            }
          >
            {!done.testmode && (
              <Link
                to="/settings#settings-platforms"
                className="inline-flex h-10 items-center gap-2 rounded-full bg-danger px-4.5 text-sm font-semibold text-accent-ink hover:brightness-110"
              >
                Open platform settings <ArrowRight className="size-4" />
              </Link>
            )}
          </Step>

          <Step
            n={5}
            done={done.testday}
            active={shown === "testday"}
            onToggle={() => toggle("testday")}
            title="Run one test day"
            lede={
              done.testday && dryPublished ? (
                <>
                  A dry run went out {fmtRelative(dryPublished.publishedAt ?? dryPublished.createdAt)}. See exactly what would have been sent in the{" "}
                  <Link to="/queue" className="font-semibold text-ink underline underline-offset-4">
                    Queue
                  </Link>
                  .
                </>
              ) : (
                "Do one morning by hand: fetch stories, build the shortlist, pick one, read the draft, then slide to approve. In test mode it goes out as a dry run you can inspect."
              )
            }
          >
            <ol className="mb-4 grid grid-cols-1 gap-px overflow-hidden rounded-[20px] border border-line bg-line sm:grid-cols-4">
              {[
                { k: "Stories", v: today ? `${today.shortlist.length} shortlisted` : "...", on: (today?.shortlist.length ?? 0) > 0 },
                { k: "Draft", v: today ? `${today.inReview.length} on your desk` : "...", on: (today?.inReview.length ?? 0) > 0 },
                { k: "Approved", v: today ? `${today.scheduled.length} scheduled` : "...", on: (today?.scheduled.length ?? 0) > 0 },
                { k: "Dry run", v: dryPublished ? "Out" : "Not yet", on: Boolean(dryPublished) },
              ].map((c, i) => (
                <li key={c.k} className={cx("bg-panel px-3.5 py-3", c.on && "bg-panel-2")}>
                  <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">
                    <span className="font-mono tabular-nums text-faint">{i + 1}</span> {c.k}
                    {c.on && <Check className="size-3 text-ok" strokeWidth={3} />}
                  </div>
                  <div className="mt-1 text-[14px] font-semibold tabular-nums text-ink">{c.v}</div>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" icon={<Play className="size-4" />} loading={run.isPending && run.variables === "ingest"} onClick={() => run.mutate("ingest")}>
                Fetch stories
              </Button>
              <Button variant="secondary" icon={<Play className="size-4" />} loading={run.isPending && run.variables === "shortlist"} onClick={() => run.mutate("shortlist")}>
                Build shortlist
              </Button>
              <button
                type="button"
                onClick={() => void qc.invalidateQueries({ queryKey: ["queue"] })}
                className="ml-1 text-[12.5px] font-semibold text-muted underline decoration-line-strong underline-offset-4 hover:text-ink"
              >
                Check again
              </button>
            </div>
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
              Scoring takes a few minutes after a fetch. No stories yet? Use Write about below with a link or an idea instead. To see it go out sooner, pick a time a few minutes ahead when you approve.
            </p>
          </Step>
        </ol>
      </LayoutGroup>
    </motion.section>
  );
}
