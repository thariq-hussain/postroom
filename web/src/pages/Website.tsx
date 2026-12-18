import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Globe, RefreshCw } from "lucide-react";
import { api } from "../api/client";
import type { SearchQueryRow, SiteTotals, WebsiteReport, WebsiteSource } from "../api/types";
import { Button, ErrorBox, Loading, PageHeader, Tabs, cx } from "../components/ui";
import { LineChart } from "../components/Charts";
import { CountUp } from "../components/motion/CountUp";
import { CAPS, DISPLAY, Rise, SectionHead, wdth } from "../components/motion/IKit";
import { fmtNum, fmtRelative } from "../lib/format";
import { fmtChange, fmtRate } from "../lib/metrics";

/** Grid columns for the tile row, by how many tiles show; the first, larger tile gets more room. */
const COLS: Record<number, string> = {
  1: "md:grid-cols-1",
  2: "md:grid-cols-[1.6fr_1fr]",
  3: "md:grid-cols-[1.6fr_1fr_1fr]",
  4: "md:grid-cols-[1.6fr_1fr_1fr_1fr]",
  5: "md:grid-cols-[1.5fr_1fr_1fr_1fr_1fr]",
};

const fmtInt = (v: number) => fmtNum(Math.round(v));

function shortDay(d: string): string {
  const x = new Date(`${d.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(x.getTime()) ? d : x.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function change(now: number, before: number): number | null {
  return before > 0 ? (now - before) / before : null;
}

const SOURCE_NAMES = { search_console: "Search Console", cloudflare: "Cloudflare", vercel: "Vercel" } as const;
type SourceKey = keyof typeof SOURCE_NAMES;

/** Which numbers to lead with: Cloudflare sees every visit to the site, Vercel only its own projects. */
export function headline(t: SiteTotals, cf: boolean): { visitors: number; views: number } {
  return cf ? { visitors: t.visitors, views: t.pageViews } : { visitors: t.vercelVisitors, views: t.vercelViews };
}

/** A post idea prefilled on Today for a search term. */
export function writeLink(q: SearchQueryRow): string {
  return `/?write=${encodeURIComponent(`A post for people searching "${q.query}": `)}`;
}

function Tile({ label, value, text, note, tone, big }: { label: string; value?: number; text?: string; note: string; tone?: "up" | "down"; big?: boolean }) {
  return (
    <div className={cx("min-w-0 px-1 md:px-5", big && "col-span-2 md:col-span-1 md:pl-0")}>
      <div className={CAPS}>{label}</div>
      {value != null ? (
        <CountUp value={value} format={fmtInt} className={cx(DISPLAY, "mt-1 block tabular-nums text-ink", big ? "text-7xl sm:text-8xl" : "text-4xl sm:text-5xl")} />
      ) : (
        <span className={cx(DISPLAY, "mt-1 block tabular-nums text-ink text-4xl sm:text-5xl")}>{text}</span>
      )}
      {note && <div className={cx("mt-1 text-[12px] font-semibold", tone === "up" ? "text-ok" : tone === "down" ? "text-danger" : "text-muted")}>{note}</div>}
    </div>
  );
}

function toneOf(note: string): "up" | "down" | undefined {
  return note.startsWith("up") ? "up" : note.startsWith("down") ? "down" : undefined;
}

/** The plain-words read of the numbers, and the one step that follows from it. */
function NextSteps({ r, days }: { r: WebsiteReport; days: number }) {
  const cf = r.sources.cloudflare.ok;
  const lines: string[] = [];
  const h = headline(r.current, cf);
  const hp = headline(r.previous, cf);
  const visitorsNote = fmtChange(change(h.visitors, hp.visitors));
  if (h.visitors > 0 && visitorsNote) lines.push(visitorsNote === "about the same" ? `Visitors are about the same as the ${days} days before.` : `Visitors are ${visitorsNote} on the ${days} days before.`);
  const clicksNote = fmtChange(change(r.current.searchClicks, r.previous.searchClicks));
  if (r.current.searchClicks > 0 && clicksNote) lines.push(clicksNote === "about the same" ? "Clicks from Google are steady." : `Clicks from Google are ${clicksNote}.`);
  const top = r.topQueries[0];
  if (top && top.clicks > 0) lines.push(`"${top.query}" brings the most people from search, ${fmtNum(top.clicks)} clicks.`);
  const idea = r.opportunities[0];
  if (idea) lines.push(`People searched "${idea.query}" ${fmtNum(idea.impressions)} times and you showed up around position ${Math.round(idea.position)}, but few clicked. A post on it could win those readers.`);
  const page = r.topPages.find((p) => p.postId);
  if (lines.length === 0) return null;
  return (
    <Rise i={1} className="rounded-[28px] border border-line bg-panel p-4 sm:p-5">
      <SectionHead>What it means</SectionHead>
      <ul className="mt-2 space-y-1.5 text-[14px] leading-snug text-ink">
        {lines.map((l) => (
          <li key={l} className="flex gap-2">
            <span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent" />
            {l}
          </li>
        ))}
      </ul>
      {(idea || page) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {idea && (
            <Link to={writeLink(idea)} className="inline-flex h-9 items-center rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink transition hover:brightness-110">
              Write about it
            </Link>
          )}
          {page?.postId && (
            <Link to={`/posts/${page.postId}`} className="inline-flex h-9 items-center rounded-full border border-line-strong px-4 text-[13px] font-semibold text-ink hover:border-ink">
              Open your top article
            </Link>
          )}
        </div>
      )}
    </Rise>
  );
}

function QueryRows({ rows, write }: { rows: SearchQueryRow[]; write?: boolean }) {
  return (
    <ol className="divide-y divide-line">
      {rows.map((q) => (
        <li key={q.query} className="flex items-center gap-3 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium text-ink">{q.query}</div>
            <div className="text-[12px] text-muted">
              {fmtNum(q.impressions)} views in search, position {q.position.toFixed(1)}, {fmtRate(q.ctr) || "0%"} clicked
            </div>
          </div>
          {write ? (
            <Link to={writeLink(q)} className="inline-flex h-8 shrink-0 items-center rounded-full border border-line-strong px-3 text-[12.5px] font-semibold text-ink hover:border-ink">
              Write
            </Link>
          ) : (
            <div className="shrink-0 text-right">
              <div className="text-[16px] font-semibold tabular-nums text-ink">{fmtNum(q.clicks)}</div>
              <div className="text-[10.5px] uppercase tracking-[0.12em] text-faint">clicks</div>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

function SourceLine({ k, s, extra }: { k: SourceKey; s: WebsiteSource; extra?: string }) {
  return (
    <li className="flex items-start gap-2.5 py-2.5">
      <span aria-hidden className={cx("mt-1.5 size-2 shrink-0 rounded-full", !s.connected ? "bg-line-strong" : s.ok ? "bg-ok" : "bg-danger")} />
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-semibold text-ink">
          {SOURCE_NAMES[k]}
          {extra && <span className="font-normal text-muted"> · {extra}</span>}
        </div>
        <div className={cx("text-[12.5px] leading-snug", s.connected && !s.ok ? "text-danger" : "text-muted")}>{s.detail}</div>
      </div>
      <Link to={`/accounts#account-${k}`} className="shrink-0 text-[12.5px] font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:text-accent">
        {s.connected ? "Account" : "Connect"}
      </Link>
    </li>
  );
}

function NothingConnected() {
  return (
    <Rise className="rounded-[28px] border-2 border-dashed border-line-strong p-5 sm:p-7">
      <Globe className="size-7 text-ink" />
      <h2 className={cx(DISPLAY, "mt-3 text-[2rem] uppercase text-ink")} style={wdth(72)}>
        Connect your site
      </h2>
      <p className="mt-2 max-w-prose text-[14px] leading-relaxed text-ink-2">
        Connect one or more of these in Accounts to see who visits, what they search to find you, and which searches are worth a post. Every key is read only.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {(Object.keys(SOURCE_NAMES) as SourceKey[]).map((k, i) => (
          <Link
            key={k}
            to={`/accounts#account-${k}`}
            className={cx(
              "inline-flex h-9 items-center rounded-full px-4 text-[13px] font-semibold",
              i === 0 ? "bg-accent text-accent-ink hover:brightness-110" : "border border-line-strong text-ink hover:border-ink",
            )}
          >
            {SOURCE_NAMES[k]}
          </Link>
        ))}
      </div>
    </Rise>
  );
}

export function WebsitePage() {
  const [days, setDays] = useState<"7" | "28" | "90">("28");
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const q = useQuery({ queryKey: ["website", days], queryFn: () => api.website(Number(days)), staleTime: 5 * 60_000 });
  const r = q.data;
  const n = Number(days);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await api.website(n, true);
      qc.setQueryData(["website", days], fresh);
    } finally {
      setRefreshing(false);
    }
  };

  const any = r ? Object.values(r.sources).some((s) => s.connected) : false;
  const cf = r?.sources.cloudflare.ok ?? false;
  const traffic = r ? cf || (r.sources.vercel.projects ?? []).some((p) => p.on) : false;
  const search = r?.sources.search_console.ok ?? false;
  const h = r ? headline(r.current, cf) : { visitors: 0, views: 0 };
  const hp = r ? headline(r.previous, cf) : { visitors: 0, views: 0 };
  const visitorsNote = r ? fmtChange(change(h.visitors, hp.visitors)) : "";
  const clicksNote = r ? fmtChange(change(r.current.searchClicks, r.previous.searchClicks)) : "";
  const posNow = r?.current.searchPosition ?? 0;
  const posBefore = r?.previous.searchPosition ?? 0;
  const tiles = (traffic ? 2 : 1) + (traffic && search ? 1 : 0) + (search ? 2 : 0);
  const vercelOn = (r?.sources.vercel.projects ?? []).filter((p) => p.on);

  return (
    <>
      <PageHeader
        title="Website"
        subtitle="Who visits your site and what they search to find it. Search Console, Cloudflare and Vercel in one place, read only."
        actions={
          <div className="flex items-center gap-2">
            <Tabs
              value={days}
              onChange={setDays}
              tabs={[
                { value: "7", label: "7 days" },
                { value: "28", label: "28 days" },
                { value: "90", label: "90 days" },
              ]}
            />
            {any && (
              <Button size="sm" variant="ghost" icon={<RefreshCw className={cx("size-3.5", refreshing && "animate-spin")} />} disabled={refreshing} onClick={refresh} aria-label="Refresh numbers">
                <span className="hidden sm:inline">Refresh</span>
              </Button>
            )}
          </div>
        }
      />
      {q.isPending && <Loading label="Loading website numbers" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      {r && !any && <NothingConnected />}
      {r && any && (
        <div className="space-y-10">
          {(traffic || search) && (
            <Rise className={cx("grid grid-cols-2 gap-y-6 border-y-2 border-ink py-5 md:[&>*+*]:border-l md:[&>*+*]:border-line", COLS[tiles])}>
              {traffic ? (
                <Tile big label="Visitors" value={h.visitors} note={visitorsNote ? `${visitorsNote} on the ${n} days before` : ""} tone={toneOf(visitorsNote)} />
              ) : (
                <Tile big label="Search clicks" value={r.current.searchClicks} note={clicksNote ? `${clicksNote} on the ${n} days before` : ""} tone={toneOf(clicksNote)} />
              )}
              {traffic && <Tile label="Page views" value={h.views} note={h.visitors > 0 ? `${(h.views / h.visitors).toFixed(1)} per visitor` : ""} />}
              {traffic && search && <Tile label="From Google" value={r.current.searchClicks} note={clicksNote} tone={toneOf(clicksNote)} />}
              {search && <Tile label="Seen in search" value={r.current.searchImpressions} note={`${fmtRate(r.current.searchCtr) || "0%"} clicked`} />}
              {search && (
                <Tile
                  label="Search rank"
                  text={posNow ? posNow.toFixed(1) : "-"}
                  note={posBefore ? `was ${posBefore.toFixed(1)}, lower is better` : "lower is better"}
                  tone={posNow && posBefore ? (posNow < posBefore - 0.2 ? "up" : posNow > posBefore + 0.2 ? "down" : undefined) : undefined}
                />
              )}
            </Rise>
          )}

          <NextSteps r={r} days={n} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {traffic && (
              <Rise i={1} className="rounded-[28px] border border-line bg-panel p-4 sm:p-5">
                <SectionHead>Visitors each day</SectionHead>
                <div className="mt-4">
                  <LineChart
                    labels={r.series.map((d) => shortDay(d.date))}
                    series={[
                      { name: "Page views", values: r.series.map((d) => (cf ? d.pageViews : d.vercelViews)), color: "var(--color-accent)" },
                      { name: "Visitors", values: r.series.map((d) => (cf ? d.visitors : d.vercelVisitors)), color: "var(--color-ink)" },
                    ]}
                    format={fmtNum}
                  />
                </div>
              </Rise>
            )}
            {search && (
              <Rise i={2} className="rounded-[28px] border border-line bg-panel p-4 sm:p-5">
                <SectionHead>Clicks from Google each day</SectionHead>
                <div className="mt-4">
                  <LineChart labels={r.series.map((d) => shortDay(d.date))} series={[{ name: "Clicks", values: r.series.map((d) => d.searchClicks), color: "var(--color-accent)" }]} format={fmtNum} />
                </div>
              </Rise>
            )}
          </div>

          {(r.opportunities.length > 0 || r.topQueries.length > 0) && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {r.opportunities.length > 0 && (
                <Rise i={1} className="rounded-[28px] border border-line bg-panel p-4 sm:p-5">
                  <SectionHead right={<span className="text-[12px] text-faint">seen often, clicked rarely</span>}>Searches worth a post</SectionHead>
                  <div className="mt-2">
                    <QueryRows rows={r.opportunities} write />
                  </div>
                </Rise>
              )}
              {r.topQueries.length > 0 && (
                <Rise i={2} className="rounded-[28px] border border-line bg-panel p-4 sm:p-5">
                  <SectionHead>What people search</SectionHead>
                  <div className="mt-2">
                    <QueryRows rows={r.topQueries.slice(0, 6)} />
                  </div>
                </Rise>
              )}
            </div>
          )}

          {r.topPages.length > 0 && (
            <section>
              <SectionHead right={<span className="text-[12px] text-faint">by clicks from Google</span>}>Top pages</SectionHead>
              <ol className="mt-3 divide-y divide-line border-y border-line">
                {r.topPages.slice(0, 6).map((p, i) => (
                  <Rise key={p.page} as="li" i={i} className="flex items-center gap-3 py-3">
                    <span className={cx(DISPLAY, "w-10 shrink-0 text-[2rem] tabular-nums", i === 0 ? "text-accent" : "text-faint")} style={wdth(70)}>
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <div className="min-w-0 flex-1">
                      <a href={p.page} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 text-[14.5px] font-medium text-ink hover:text-accent">
                        <span className="truncate">{p.path}</span>
                        <ExternalLink className="size-3 shrink-0" />
                      </a>
                      <div className="text-[12px] text-muted">
                        {fmtNum(p.impressions)} views in search, position {p.position.toFixed(1)}
                        {p.postId && (
                          <>
                            {" · "}
                            <Link to={`/posts/${p.postId}`} className="font-semibold text-ink underline decoration-line-strong underline-offset-2 hover:text-accent">
                              its post
                            </Link>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-[17px] font-semibold tabular-nums text-ink">{fmtNum(p.clicks)}</div>
                      <div className="text-[10.5px] uppercase tracking-[0.12em] text-faint">clicks</div>
                    </div>
                  </Rise>
                ))}
              </ol>
            </section>
          )}

          <section>
            <SectionHead right={<span className="text-[12px] text-faint">updated {fmtRelative(r.generatedAt)}</span>}>Sources</SectionHead>
            <ul className="mt-2 divide-y divide-line border-y border-line">
              <SourceLine k="search_console" s={r.sources.search_console} extra={r.sources.search_console.site?.replace(/^sc-domain:/, "")} />
              <SourceLine k="cloudflare" s={r.sources.cloudflare} extra={r.sources.cloudflare.zone} />
              <SourceLine k="vercel" s={r.sources.vercel} extra={vercelOn.length ? vercelOn.map((p) => p.name).join(", ") : undefined} />
            </ul>
          </section>
        </div>
      )}
    </>
  );
}
