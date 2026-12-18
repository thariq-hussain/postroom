import { Suspense, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, LayoutGroup, motion, useMotionValueEvent, useReducedMotion, useScroll } from "motion/react";
import {
  Activity,
  CalendarClock,
  ChartColumn,
  Globe,
  Ellipsis,
  Files,
  Inbox,
  KeyRound,
  LogOut,
  Mail,
  MessageCircle,
  Rss,
  Settings,
  Sun,
  Wallet,
} from "lucide-react";
import { api, isDemo } from "../api/client";
import { HiTag, Loading, compressed, condensed, cx } from "./ui";
import { BottomSheet } from "./motion/BottomSheet";
import { PageTransition } from "./motion/PageTransition";
import { appTz } from "../lib/format";
import { clearOfflineData, syncPush } from "../lib/pwa";
import { useScrollAnchorOnResize } from "../lib/layout";
import { AppUpdateBanner, BadgeSync, ServerBanner, InstallHint, UpdateBanner, WorkerBridge, useKeyboardOpen } from "./AppChrome";

type NavItem = { to: string; label: string; icon: typeof Sun };

const PRIMARY: NavItem[] = [
  ...(isDemo() ? [{ to: "/telegram", label: "Telegram", icon: MessageCircle }] : []),
  { to: "/", label: "Today", icon: Sun },
  { to: "/posts", label: "Posts", icon: Files },
  { to: "/inbox", label: "Inbox", icon: Inbox },
  { to: "/queue", label: "Queue", icon: CalendarClock },
  { to: "/published", label: "Published", icon: ChartColumn },
  { to: "/website", label: "Website", icon: Globe },
  { to: "/newsletter", label: "Newsletter", icon: Mail },
];
const SECONDARY: NavItem[] = [
  { to: "/sources", label: "Sources", icon: Rss },
  { to: "/accounts", label: "Accounts", icon: KeyRound },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/activity", label: "Activity", icon: Activity },
  { to: "/usage", label: "Usage", icon: Wallet },
];

const RAIL_SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

function dateline(d = new Date()) {
  const long = new Intl.DateTimeFormat("en-GB", { timeZone: appTz(), weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
  const short = new Intl.DateTimeFormat("en-GB", { timeZone: appTz(), weekday: "short", day: "numeric", month: "short" }).format(d);
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: appTz(), year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const [y, m, day] = ymd.split("-").map(Number) as [number, number, number];
  const issue = Math.round((Date.UTC(y, m - 1, day) - Date.UTC(y, 0, 0)) / 86_400_000);
  return { long, short, issue };
}

function useHealth() {
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard, staleTime: 30_000 });
  return dash.data?.health;
}

function ModeTags({ className }: { className?: string }) {
  const h = useHealth();
  const demo = isDemo();
  if (!demo && !h?.dryRun && !h?.killSwitch) return null;
  return (
    <div className={cx("flex flex-wrap items-center gap-1.5", className)}>
      {demo && <HiTag>Demo</HiTag>}
      {h?.dryRun && <HiTag tone="ink">Dry run</HiTag>}
      {h?.killSwitch && <HiTag tone="danger">Kill switch on</HiTag>}
    </div>
  );
}

function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx("font-display font-black uppercase leading-[0.8] tracking-[-0.045em] text-ink", className)} style={compressed}>
      Post<span className="text-accent">room</span>
    </span>
  );
}

function RailLink({ item, n }: { item: NavItem; n: number }) {
  const Icon = item.icon;
  const reduce = useReducedMotion();
  return (
    <NavLink
      to={item.to}
      end={item.to === "/"}
      className={({ isActive }) =>
        cx("group relative flex h-10 items-center gap-3 rounded-full px-3.5 text-[14px] font-semibold transition-colors", isActive ? "text-accent-ink" : "text-ink-2 hover:text-ink")
      }
    >
      {({ isActive }) => (
        <>
          {isActive && <motion.span layoutId={reduce ? undefined : "rail-pill"} transition={RAIL_SPRING} className="absolute inset-0 rounded-full bg-accent" />}
          {!isActive && <span aria-hidden className="absolute inset-0 rounded-full bg-ink/0 transition-colors group-hover:bg-ink/5" />}
          <Icon className="relative size-[17px]" strokeWidth={2.2} />
          <span className="relative flex-1">{item.label}</span>
          <span aria-hidden className={cx("relative text-[10.5px] font-semibold tabular-nums tracking-[0.08em]", isActive ? "text-accent-ink/70" : "text-faint")}>
            {String(n).padStart(2, "0")}
          </span>
        </>
      )}
    </NavLink>
  );
}

function Rail({ onLogout }: { onLogout: () => void }) {
  const d = dateline();
  return (
    <aside className="chrome sticky top-0 hidden h-dvh w-[252px] shrink-0 flex-col border-r border-line bg-bg px-4 pb-5 pt-[calc(env(safe-area-inset-top)+1.5rem)] lg:flex">
      <div className="px-1.5">
        <Wordmark className="block text-[50px]" />
        <div className="mt-3 h-[3px] bg-ink" />
        <div className="mt-[3px] h-px bg-ink" />
        <div className="mt-2 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">
          <span>{d.short}</span>
          <span className="tabular-nums">No. {d.issue}</span>
        </div>
      </div>
      <LayoutGroup id="rail">
        <div className="scrollbar-thin -mx-1 mt-6 flex-1 overflow-y-auto px-1">
          <div className="mb-2 px-1.5 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-faint">Sections</div>
          <nav aria-label="Main" className="flex flex-col gap-0.5">
            {PRIMARY.map((i, n) => (
              <RailLink key={i.to} item={i} n={n + 1} />
            ))}
          </nav>
          <div className="mb-2 mt-6 px-1.5 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-faint">Back office</div>
          <nav aria-label="Setup" className="flex flex-col gap-0.5">
            {SECONDARY.map((i, n) => (
              <RailLink key={i.to} item={i} n={PRIMARY.length + n + 1} />
            ))}
          </nav>
        </div>
      </LayoutGroup>
      <div className="mt-4 space-y-3 border-t border-line px-1.5 pt-4">
        <ModeTags />
        {isDemo() && <p className="text-[12px] leading-snug text-muted">Demo data. Nothing here is real.</p>}
        <button type="button" onClick={onLogout} className="flex items-center gap-2 text-[13px] font-medium text-muted transition hover:text-ink">
          <LogOut className="size-4" /> Sign out
        </button>
      </div>
    </aside>
  );
}

/** Slim navigation rail for the Fold inner screen and other medium windows (600 to 1023px). */
function SlimRail({ onMore, moreActive }: { onMore: () => void; moreActive: boolean }) {
  const reduce = useReducedMotion();
  const h = useHealth();
  return (
    <aside className="chrome sticky top-0 hidden h-dvh w-20 shrink-0 flex-col items-center border-r border-line bg-bg pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-[calc(env(safe-area-inset-top)+1rem)] fold:flex lg:hidden">
      <span aria-hidden className="font-display text-[30px] font-black uppercase leading-none tracking-[-0.05em] text-ink" style={compressed}>
        P<span className="text-accent">r</span>
      </span>
      <div className="mt-2 h-[3px] w-9 bg-ink" />
      <div className="mt-[2px] h-px w-9 bg-ink" />
      <LayoutGroup id="slim">
        <nav aria-label="Main" className="scrollbar-thin mt-5 flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto">
          {PRIMARY.map((i) => {
            const Icon = i.icon;
            return (
              <NavLink key={i.to} to={i.to} end={i.to === "/"} className="group flex w-full flex-col items-center gap-1 py-1.5">
                {({ isActive }) => (
                  <>
                    <span className="relative flex h-8 w-14 items-center justify-center">
                      {isActive && <motion.span layoutId={reduce ? undefined : "slim-pill"} transition={RAIL_SPRING} className="absolute inset-0 rounded-full bg-accent" />}
                      {!isActive && <span aria-hidden className="absolute inset-0 rounded-full transition-colors group-hover:bg-ink/5" />}
                      <Icon className={cx("relative size-[19px]", isActive ? "text-accent-ink" : "text-ink-2")} strokeWidth={2.3} />
                    </span>
                    <span className={cx("text-[10px] font-bold uppercase tracking-[0.1em]", isActive ? "text-ink" : "text-muted")}>{i.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}
          <button type="button" onClick={onMore} aria-haspopup="dialog" className="group flex w-full flex-col items-center gap-1 py-1.5">
            <span className="relative flex h-8 w-14 items-center justify-center">
              {moreActive && <motion.span layoutId={reduce ? undefined : "slim-pill"} transition={RAIL_SPRING} className="absolute inset-0 rounded-full bg-accent" />}
              {!moreActive && <span aria-hidden className="absolute inset-0 rounded-full transition-colors group-hover:bg-ink/5" />}
              <Ellipsis className={cx("relative size-[19px]", moreActive ? "text-accent-ink" : "text-ink-2")} strokeWidth={2.3} />
            </span>
            <span className={cx("text-[10px] font-bold uppercase tracking-[0.1em]", moreActive ? "text-ink" : "text-muted")}>More</span>
          </button>
        </nav>
      </LayoutGroup>
      <div className="mt-3 flex flex-col items-center gap-1.5">
        {isDemo() && <span className="rounded-[6px] bg-hi px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.08em] text-hi-ink">Demo</span>}
        {h?.dryRun && <span className="rounded-[6px] bg-ink px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.08em] text-bg">Dry</span>}
        {h?.killSwitch && <span className="rounded-[6px] bg-danger px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.08em] text-accent-ink">Kill</span>}
      </div>
    </aside>
  );
}

/** Newspaper style dateline across the top of the page. */
function Masthead() {
  const d = dateline();
  return (
    <div className="mb-6 md:mb-8">
      {/* phone wordmark */}
      <div className="flex items-end justify-between gap-3 lg:hidden">
        <Wordmark className="text-[46px] fold:text-[54px]" />
        <ModeTags className="mb-1 justify-end fold:hidden" />
      </div>
      <div className="mt-2.5 h-[3px] bg-ink lg:hidden" />
      <div className="mt-[3px] h-px bg-ink lg:hidden" />
      <div className="flex items-center justify-between gap-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted lg:border-b lg:border-line lg:pb-2.5 lg:pt-0">
        <span className="truncate">
          <span className="text-ink">{d.long}</span>
        </span>
        <span className="flex shrink-0 items-center gap-3">
          <span className="tabular-nums">No. {d.issue}</span>
        </span>
      </div>
      {isDemo() && <p className="border-b border-line pb-2 text-[12px] text-muted lg:hidden">Demo data. Nothing here is real.</p>}
    </div>
  );
}

/** Slim bar that slides in on phones once the masthead has scrolled away. */
function CompactBar() {
  const { scrollY } = useScroll();
  const [show, setShow] = useState(false);
  useMotionValueEvent(scrollY, "change", (v) => setShow(v > 110));
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          initial={{ y: "-100%" }}
          animate={{ y: 0 }}
          exit={{ y: "-100%" }}
          transition={RAIL_SPRING}
          className="chrome fixed inset-x-0 top-0 z-30 flex h-[calc(3rem+env(safe-area-inset-top))] items-center justify-between border-b border-line bg-bg/90 pl-[calc(env(safe-area-inset-left)+1rem)] pr-[calc(env(safe-area-inset-right)+1rem)] pt-[env(safe-area-inset-top)] backdrop-blur fold:hidden"
        >
          <Wordmark className="text-[26px]" />
          <ModeTags />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function TabBar({ onMore, moreActive }: { onMore: () => void; moreActive: boolean }) {
  const reduce = useReducedMotion();
  const keyboard = useKeyboardOpen();
  const tabs = PRIMARY.slice(0, 4);
  return (
    <motion.nav
      aria-label="Main"
      aria-hidden={keyboard || undefined}
      initial={false}
      animate={keyboard ? { y: 120, opacity: 0 } : { y: 0, opacity: 1 }}
      transition={RAIL_SPRING}
      className="chrome fixed bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] left-[calc(env(safe-area-inset-left)+0.75rem)] right-[calc(env(safe-area-inset-right)+0.75rem)] smoked-glass z-40 mx-auto grid max-w-md grid-cols-5 rounded-full p-1.5 fold:hidden"
    >
      <LayoutGroup id="tabbar">
        {tabs.map((i) => {
          const Icon = i.icon;
          return (
            <NavLink key={i.to} to={i.to} end={i.to === "/"} className="relative flex flex-col items-center justify-center gap-0.5 rounded-full py-2">
              {({ isActive }) => (
                <>
                  {isActive && <motion.span layoutId={reduce ? undefined : "tab-pill"} transition={RAIL_SPRING} className="absolute inset-0 rounded-full bg-accent" />}
                  <motion.span className="relative" animate={reduce ? undefined : { y: isActive ? -1 : 0, scale: isActive ? 1.08 : 1 }} transition={RAIL_SPRING}>
                    <Icon className={cx("size-[19px]", isActive ? "text-accent-ink" : "opacity-75")} strokeWidth={2.3} />
                  </motion.span>
                  <span className={cx("relative text-[9px] font-bold uppercase tracking-[0.12em]", isActive ? "text-accent-ink" : "opacity-60")}>{i.label}</span>
                </>
              )}
            </NavLink>
          );
        })}
        <button type="button" onClick={onMore} aria-haspopup="dialog" className="relative flex flex-col items-center justify-center gap-0.5 rounded-full py-2">
          {moreActive && <motion.span layoutId={reduce ? undefined : "tab-pill"} transition={RAIL_SPRING} className="absolute inset-0 rounded-full bg-accent" />}
          <Ellipsis className={cx("relative size-[19px]", moreActive ? "text-accent-ink" : "opacity-75")} strokeWidth={2.3} />
          <span className={cx("relative text-[9px] font-bold uppercase tracking-[0.12em]", moreActive ? "text-accent-ink" : "opacity-60")}>More</span>
        </button>
      </LayoutGroup>
    </motion.nav>
  );
}

export function Layout() {
  const [moreOpen, setMoreOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const qc = useQueryClient();

  useScrollAnchorOnResize();

  // Keep this phone registered for notifications when Android already allows them.
  useEffect(() => {
    void syncPush().then((r) => {
      if (r === "synced") void qc.invalidateQueries({ queryKey: ["push-devices"] });
    });
  }, [qc]);

  async function logout() {
    try {
      await api.logout();
    } catch {
      /* ignore */
    }
    clearOfflineData();
    qc.clear();
    nav("/login");
  }

  const moreItems = [...PRIMARY.slice(4), ...SECONDARY];
  const moreActive = moreItems.some((i) => loc.pathname.startsWith(i.to));

  return (
    <div className="min-h-dvh pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] fold:flex">
      <Rail onLogout={logout} />
      <SlimRail onMore={() => setMoreOpen(true)} moreActive={moreActive} />
      <CompactBar />
      <WorkerBridge />
      <BadgeSync />

      <main className="min-w-0 flex-1 overflow-x-clip px-4 pb-[calc(env(safe-area-inset-bottom)+8rem)] pt-[calc(env(safe-area-inset-top)+1rem)] sm:px-6 fold:pb-[calc(env(safe-area-inset-bottom)+3.5rem)] md:px-8 md:pt-[calc(env(safe-area-inset-top)+1.5rem)] lg:px-12">
        <div className="mx-auto w-full max-w-6xl">
          <Masthead />
          <Suspense fallback={<Loading />}>
            <PageTransition key={loc.pathname}>
              <Outlet />
            </PageTransition>
          </Suspense>
        </div>
      </main>

      <TabBar onMore={() => setMoreOpen(true)} moreActive={moreActive} />
      <UpdateBanner />
      <AppUpdateBanner />
      <ServerBanner />
      <InstallHint />

      <BottomSheet open={moreOpen} onClose={() => setMoreOpen(false)} title="More sections">
        <ul className="-mx-1 divide-y divide-line">
          {moreItems.map((i) => {
            const Icon = i.icon;
            return (
              <li key={i.to}>
                <NavLink
                  to={i.to}
                  onClick={() => setMoreOpen(false)}
                  className={({ isActive }) => cx("flex items-center gap-4 px-1 py-3 transition-colors", isActive ? "text-accent" : "text-ink hover:text-accent")}
                >
                  <Icon className="size-5 shrink-0" />
                  <span className="flex-1 font-display text-[26px] font-extrabold uppercase leading-none tracking-[-0.02em]" style={condensed}>
                    {i.label}
                  </span>
                </NavLink>
              </li>
            );
          })}
          <li>
            <button type="button" onClick={logout} className="flex w-full items-center gap-4 px-1 py-3 text-muted transition-colors hover:text-ink">
              <LogOut className="size-5 shrink-0" />
              <span className="font-display text-[26px] font-extrabold uppercase leading-none tracking-[-0.02em]" style={condensed}>
                Sign out
              </span>
            </button>
          </li>
        </ul>
      </BottomSheet>
    </div>
  );
}
