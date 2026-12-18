import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Wallet } from "lucide-react";
import { api } from "../api/client";
import { Empty, ErrorBox, Loading, PageHeader, Tabs, cx } from "../components/ui";
import { BarChart } from "../components/Charts";
import { CountUp } from "../components/motion/CountUp";
import { CAPS, DISPLAY, FillBar, Rise, SectionHead, wdth } from "../components/motion/IKit";
import { fmtUsd, humanize } from "../lib/format";

function shortDay(d: string): string {
  const x = new Date(`${d.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(x.getTime()) ? d : x.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** One budget: big spend figure, the cap, and a thick meter that fills on mount. */
function Budget({ label, spent, cap, i }: { label: string; spent: number; cap: number; i: number }) {
  const pct = cap > 0 ? Math.round((spent / cap) * 100) : 0;
  const hot = pct >= 80;
  return (
    <Rise i={i} className={cx("rounded-[28px] border p-5 sm:p-6", pct >= 100 ? "border-danger bg-danger/5" : hot ? "border-warn" : "border-line bg-panel")}>
      <div className="flex items-center justify-between gap-3">
        <span className={CAPS}>{label}</span>
        <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums", pct >= 100 ? "bg-danger text-accent-ink" : hot ? "bg-hi text-hi-ink" : "bg-panel-3 text-ink-2")}>{pct}%</span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <CountUp value={spent} format={(v) => fmtUsd(v)} className={cx(DISPLAY, "text-5xl text-ink sm:text-6xl")} />
        <span className="text-[14px] text-muted">of {fmtUsd(cap, 0)}</span>
      </div>
      <FillBar value={spent} max={cap} thick className="mt-4" />
      <div className="mt-2 text-[12px] text-muted">{cap - spent > 0 ? `${fmtUsd(cap - spent)} left` : "At the cap. Scoring pauses until it resets."}</div>
    </Rise>
  );
}

export function UsagePage() {
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const q = useQuery({ queryKey: ["usage", days], queryFn: () => api.usage(Number(days)) });
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard, staleTime: 30_000 });
  const byDay = (q.data?.byDay ?? []).map((d) => ({ label: shortDay(d.day), value: d.costUsd }));
  const byPurpose = (q.data?.byPurpose ?? []).slice().sort((a, b) => b.costUsd - a.costUsd);
  const spend = dash.data?.spend;
  const avg = byDay.length ? byDay.reduce((s, d) => s + d.value, 0) / byDay.length : 0;
  const topCost = byPurpose[0]?.costUsd ?? 0;
  const totalPurpose = byPurpose.reduce((s, p) => s + p.costUsd, 0);

  return (
    <>
      <PageHeader
        title="Usage"
        subtitle={
          <>
            What the AI calls cost, by day and by job.{" "}
            <Link to="/settings#settings-budgets" className="font-semibold text-accent hover:underline">
              Change the budgets
            </Link>
          </>
        }
        actions={
          <Tabs
            value={days}
            onChange={setDays}
            tabs={[
              { value: "7", label: "7 days" },
              { value: "30", label: "30 days" },
              { value: "90", label: "90 days" },
            ]}
          />
        }
      />
      {q.isPending && <Loading />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      {q.data && (
        <div className="space-y-10">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <Rise className="relative overflow-hidden rounded-[28px] bg-accent p-5 text-accent-ink sm:p-6">
              <div aria-hidden className="pointer-events-none absolute -bottom-10 -right-2 font-display text-[10rem] font-black leading-none opacity-10" style={wdth(62)}>
                $
              </div>
              <div className="relative">
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">Total, last {days} days</div>
                <CountUp key={days} value={q.data.total.costUsd} format={(v) => fmtUsd(v)} className={cx(DISPLAY, "mt-2 block text-6xl sm:text-7xl")} />
                <div className="mt-2 text-[13px] opacity-90">
                  about <span className="font-semibold">{fmtUsd(avg)}</span> a day
                </div>
              </div>
            </Rise>
            {spend && (
              <>
                <Budget label="Today" spent={spend.day} cap={spend.dailyBudget} i={1} />
                <Budget label="This month" spent={spend.month} cap={spend.monthlyBudget} i={2} />
              </>
            )}
          </div>

          <Rise i={3} className="rounded-[28px] border border-line bg-panel p-4 sm:p-5">
            <SectionHead right={spend ? <span className="text-[12px] text-faint">dashed line: daily budget ({fmtUsd(spend.dailyBudget, 0)})</span> : undefined}>Spend by day</SectionHead>
            <div className="mt-4">
              {byDay.length === 0 ? (
                <Empty icon={<Wallet className="size-5" />} title="No paid calls yet">
                  Every AI call and every X API call is logged with its cost. Days with calls show up here.
                </Empty>
              ) : (
                <BarChart data={byDay} format={(v) => fmtUsd(v)} limit={spend?.dailyBudget} limitLabel="daily budget" />
              )}
            </div>
          </Rise>

          <section>
            <SectionHead right={<span className="text-[12px] text-faint">where the money goes</span>}>Spend by job</SectionHead>
            {byPurpose.length === 0 ? (
              <Empty title="Nothing yet">Drafting, research, scoring, images and X posts and reads each get a line here.</Empty>
            ) : (
              <ol className="mt-3 divide-y divide-line border-b border-line">
                {byPurpose.map((p, i) => (
                  <Rise key={p.purpose} as="li" i={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4 gap-y-2 py-3.5 sm:grid-cols-[10rem_minmax(0,1fr)_7rem]">
                    <div className="min-w-0">
                      <div className={cx(DISPLAY, "text-[1.5rem] uppercase text-ink")} style={wdth(75)}>
                        {humanize(p.purpose)}
                      </div>
                      {p.calls ? <div className="text-[12px] tabular-nums text-muted">{p.calls.toLocaleString("en-GB")} calls</div> : null}
                    </div>
                    <div className="order-last col-span-2 sm:order-none sm:col-span-1 sm:pb-2">
                      <FillBar value={p.costUsd} max={topCost} tone={i === 0 ? "accent" : "ink"} thresholds={false} />
                    </div>
                    <div className="text-right">
                      <CountUp value={p.costUsd} format={(v) => fmtUsd(v)} className="text-[17px] font-semibold text-ink" />
                      <div className="text-[11px] tabular-nums text-faint">{totalPurpose > 0 ? Math.round((p.costUsd / totalPurpose) * 100) : 0}%</div>
                    </div>
                  </Rise>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </>
  );
}
