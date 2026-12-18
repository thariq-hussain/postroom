import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { api } from "../../api/client";
import type { CampaignAnalytics, NlCampaign } from "../../api/types";
import { Callout, Empty, Select, Spinner, cx } from "../../components/ui";
import { CAPS, DISPLAY, Rise, SectionHead, wdth } from "../../components/motion/IKit";
import { fmtDate, fmtDateTime, fmtNum } from "../../lib/format";
import { Bars, ListmonkError, hostOf, notConnected, pathOf, pct } from "./bits";

function Funnel({ c }: { c: NlCampaign }) {
  const sent = c.sent || c.toSend;
  const steps = [
    { label: "Sent", value: sent, note: c.lists.map((l) => l.name).join(", ") || "" },
    { label: "Opened", value: c.views, note: `${pct(c.views, sent)}% of sent` },
    { label: "Clicked", value: c.clicks, note: `${pct(c.clicks, sent)}% of sent` },
    { label: "Bounced", value: c.bounces, note: `${pct(c.bounces, sent)}% of sent` },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {steps.map((s, i) => (
        <Rise key={s.label} i={i} className={cx("rounded-[22px] p-4", i === 0 ? "bg-accent text-accent-ink" : i === 2 ? "bg-hi text-hi-ink" : "border border-line bg-panel")}>
          <div className={cx("text-[11px] font-semibold uppercase tracking-[0.14em]", i === 0 || i === 2 ? "opacity-80" : "text-muted")}>{s.label}</div>
          <div className={cx(DISPLAY, "mt-2 text-[2.6rem] tabular-nums")} style={wdth(72)}>
            {fmtNum(s.value)}
          </div>
          <div className={cx("mt-1 truncate text-[12.5px]", i === 0 || i === 2 ? "opacity-80" : "text-muted")}>{s.note}</div>
          {i > 0 && (
            <div className={cx("mt-3 h-1.5 overflow-hidden rounded-full", i === 2 ? "bg-hi-ink/15" : "bg-bg-2")}>
              <div className={cx("h-full rounded-full", i === 2 ? "bg-hi-ink" : i === 3 ? "bg-danger" : "bg-accent")} style={{ width: `${pct(s.value, sent)}%` }} />
            </div>
          )}
        </Rise>
      ))}
    </div>
  );
}

function headline(c: NlCampaign): string {
  const sent = c.sent || c.toSend;
  if (!sent) return "Nothing has gone out on this one yet";
  const open = pct(c.views, sent);
  const click = pct(c.clicks, sent);
  const openWords = open >= 50 ? "Over half opened it" : open >= 25 ? `About ${open}% opened it` : `${open}% opened it`;
  const clickWords = click > 0 ? `${Math.max(1, Math.round(100 / click))}` : "";
  return clickWords ? `${openWords}, and about 1 in ${clickWords} clicked a link` : `${openWords}, and nobody clicked a link yet`;
}

function CampaignDetail({ a }: { a: CampaignAnalytics }) {
  const totalViews = a.views.reduce((s, v) => s + v.count, 0);
  const first = a.views.slice(0, 1).reduce((s, v) => s + v.count, 0);
  return (
    <div className="space-y-8">
      <div>
        <div className={CAPS}>{a.campaign.startedAt ? `Sent ${fmtDateTime(a.campaign.startedAt)}` : a.campaign.status}</div>
        <h2 className={cx(DISPLAY, "mt-1 text-[2rem] text-ink sm:text-[2.6rem]")} style={wdth(78)}>
          {headline(a.campaign)}
        </h2>
      </div>
      <Funnel c={a.campaign} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <section className="rounded-[22px] border border-line bg-panel p-5">
          <div className={CAPS}>Opens per day</div>
          {a.views.length === 0 ? (
            <p className="mt-3 text-[13.5px] text-muted">No opens recorded yet.</p>
          ) : (
            <>
              <Bars
                className="mt-4"
                label={`Opens over time for ${a.campaign.subject}`}
                values={a.views.map((v) => ({ key: v.at, value: v.count, label: `${fmtDate(v.at)}: ${v.count} opens` }))}
              />
              <div className="mt-2 flex justify-between text-[11.5px] tabular-nums text-muted">
                <span>{fmtDate(a.views[0]!.at)}</span>
                <span>{fmtDate(a.views[a.views.length - 1]!.at)}</span>
              </div>
              {totalViews > 0 && <p className="mt-3 text-[13px] text-ink-2">{pct(first, totalViews)}% of opens came on the first day.</p>}
            </>
          )}
        </section>
        <section className="rounded-[22px] border border-line bg-panel p-5">
          <div className={CAPS}>Most clicked links</div>
          {a.links.length === 0 ? (
            <p className="mt-3 text-[13.5px] text-muted">No clicks yet.</p>
          ) : (
            <ol className="mt-3 space-y-3">
              {a.links.map((l, i) => {
                const max = a.links[0]!.count || 1;
                return (
                  <li key={l.url} className="text-[13.5px]">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate">
                        <span className="mr-2 tabular-nums text-muted">{i + 1}</span>
                        <span className="font-medium text-ink">{hostOf(l.url)}</span>
                        <span className="text-muted">{pathOf(l.url)}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-ink-2">{fmtNum(l.count)}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-2">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${(l.count / max) * 100}%` }} />
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}

function AudienceTrends() {
  const o = useQuery({ queryKey: ["nl", "overview"], queryFn: api.nlOverview, staleTime: 60_000 });
  if (o.isPending) return <Spinner />;
  if (o.isError) return notConnected(o.error) ? null : <ListmonkError error={o.error} onRetry={() => o.refetch()} />;
  const joined = o.data.growth.reduce((s, g) => s + g.joined, 0);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <section className="rounded-[22px] border border-line bg-panel p-5">
        <div className="flex items-baseline justify-between gap-3">
          <div className={CAPS}>New subscribers, last 12 weeks</div>
          <div className="text-[12.5px] tabular-nums text-muted">{fmtNum(o.data.subscribers)} in total</div>
        </div>
        <Bars className="mt-4" label={`${joined} new subscribers over 12 weeks`} values={o.data.growth.map((g) => ({ key: g.weekStart, value: g.joined, label: `Week of ${fmtDate(g.weekStart)}: ${g.joined} joined` }))} />
        <p className="mt-3 text-[13px] text-ink-2">
          {fmtNum(joined)} joined in 12 weeks{o.data.blocklisted ? `, and ${fmtNum(o.data.blocklisted)} addresses are blocked` : ""}.
        </p>
      </section>
      <section className="rounded-[22px] border border-line bg-panel p-5">
        <div className={CAPS}>Opens per day, last 30 days</div>
        {o.data.daily.length === 0 ? (
          <p className="mt-3 text-[13.5px] text-muted">Listmonk has no daily numbers yet.</p>
        ) : (
          <>
            <Bars className="mt-4" tone="ink" label="Opens per day over 30 days" values={o.data.daily.map((d) => ({ key: d.date, value: d.views, label: `${fmtDate(d.date)}: ${d.views} opens, ${d.clicks} clicks` }))} />
            <div className="mt-2 flex justify-between text-[11.5px] tabular-nums text-muted">
              <span>{fmtDate(o.data.daily[0]!.date)}</span>
              <span>{fmtDate(o.data.daily[o.data.daily.length - 1]!.date)}</span>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

export function AnalyticsTab() {
  const campaigns = useQuery({ queryKey: ["nl", "campaigns"], queryFn: api.nlCampaigns, staleTime: 60_000 });
  const finished = (campaigns.data ?? []).filter((c) => c.status === "finished" || c.status === "running" || c.sent > 0);
  const [picked, setPicked] = useState<number | null>(null);
  const id = picked ?? finished[0]?.id ?? null;
  const detail = useQuery({ queryKey: ["nl", "campaign", id], queryFn: () => api.nlCampaign(id!), enabled: id !== null });

  if (campaigns.isPending) return <Spinner />;
  if (campaigns.isError) return <ListmonkError error={campaigns.error} onRetry={() => campaigns.refetch()} />;

  return (
    <div className="space-y-10">
      {finished.length === 0 ? (
        <div className="rounded-[28px] border border-dashed border-line-strong">
          <Empty title="No sent issues yet">Once an issue goes out, its opens, clicks and top links show up here.</Empty>
        </div>
      ) : (
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <SectionHead>One issue</SectionHead>
            <Select aria-label="Issue" value={id ?? ""} onChange={(e) => setPicked(Number(e.target.value))} className="w-full sm:w-auto sm:min-w-[320px]">
              {finished.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.subject}
                  {c.startedAt ? `, ${fmtDate(c.startedAt)}` : ""}
                </option>
              ))}
            </Select>
          </div>
          {detail.isPending && <Spinner />}
          {detail.isError && <ListmonkError error={detail.error} onRetry={() => detail.refetch()} />}
          {detail.data && <CampaignDetail a={detail.data} />}
          <Callout tone="info" icon={<Info className="size-4" />}>
            Apple Mail opens emails on its own to protect privacy, so open counts run high. Clicks are the surer sign that people read it.
          </Callout>
        </section>
      )}

      <section className="space-y-5">
        <SectionHead>Audience</SectionHead>
        <AudienceTrends />
      </section>

      {finished.length > 1 && (
        <section className="space-y-4">
          <SectionHead>Every issue</SectionHead>
          <div className="overflow-x-auto rounded-[22px] border border-line bg-panel">
            <table className="w-full min-w-[560px] text-[13.5px]">
              <thead>
                <tr className="border-b border-line text-left text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                  <th className="px-4 py-2 font-semibold">Issue</th>
                  <th className="px-3 py-2 text-right font-semibold">Sent</th>
                  <th className="px-3 py-2 text-right font-semibold">Opened</th>
                  <th className="px-3 py-2 text-right font-semibold">Clicked</th>
                  <th className="px-4 py-2 text-right font-semibold">Bounced</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {finished.map((c) => {
                  const sent = c.sent || c.toSend;
                  return (
                    <tr key={c.id} className={cx(c.id === id && "bg-hi/40")}>
                      <td className="max-w-[320px] px-4 py-2.5">
                        <button type="button" onClick={() => setPicked(c.id)} className="block w-full truncate text-left font-medium text-ink hover:text-accent">
                          {c.subject}
                        </button>
                        <span className="text-[12px] text-muted">{c.startedAt ? fmtDate(c.startedAt) : ""}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(sent)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{pct(c.views, sent)}%</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{pct(c.clicks, sent)}%</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{pct(c.bounces, sent)}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
