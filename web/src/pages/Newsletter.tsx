import { useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { FilePlus, Mail } from "lucide-react";
import { api } from "../api/client";
import { Button, Empty, ErrorBox, Loading, PageHeader, Spinner, Tabs } from "../components/ui";
import { useAction } from "../lib/hooks";
import { BackIssues, IssueEditor } from "./newsletter/Issues";
import { AudienceTab } from "./newsletter/Audience";
import { AnalyticsTab } from "./newsletter/Analytics";

type Tab = "issues" | "audience" | "analytics";
const TABS: Tab[] = ["issues", "audience", "analytics"];

function IssuesTab() {
  const { id } = useParams();
  const nav = useNavigate();
  const list = useQuery({ queryKey: ["newsletters"], queryFn: api.newsletters });
  const selectedId = id ? Number(id) : (list.data?.find((n) => n.status !== "sent")?.id ?? list.data?.[0]?.id);
  const detail = useQuery({ queryKey: ["newsletter", selectedId], queryFn: () => api.newsletter(selectedId!), enabled: selectedId !== undefined });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard, staleTime: 30_000 });
  const draftNow = useAction(() => api.draftNewsletter(), {
    success: (r) => (r.id === null ? "Nothing was published this week, so there is nothing to draft yet." : "Draft ready."),
    invalidate: [["newsletters"]],
    onSuccess: (r) => r.id !== null && nav(`/newsletter/${r.id}`),
  });

  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorBox error={list.error} onRetry={() => list.refetch()} />;
  const draftButton = (
    <Button variant="subtle" icon={<FilePlus className="size-4" />} loading={draftNow.isPending} onClick={() => draftNow.mutate(undefined)}>
      Draft now
    </Button>
  );
  if (list.data.length === 0) {
    return (
      <div className="rounded-[28px] border border-dashed border-line-strong">
        <Empty icon={<Mail className="size-5" />} title="No issues yet" action={draftButton}>
          The first issue is drafted on Friday at 9:00 AM from what you published that week. Use Draft now to make one today.
        </Empty>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[240px_minmax(0,1fr)]">
      <div className="space-y-4 lg:sticky lg:top-6 lg:h-fit">
        <BackIssues list={list.data} selectedId={selectedId} />
        {draftButton}
      </div>
      <div className="min-w-0">
        {(detail.isPending || settings.isPending) && <Spinner />}
        {detail.isError && <ErrorBox error={detail.error} />}
        {settings.isError && <ErrorBox error={settings.error} onRetry={() => settings.refetch()} />}
        {detail.data && settings.data && <IssueEditor key={detail.data.id} n={detail.data} settings={settings.data} dryRun={dash.data?.health.dryRun ?? true} />}
      </div>
    </div>
  );
}

export function NewsletterPage() {
  const [params, setParams] = useSearchParams();
  const { id } = useParams();
  const raw = params.get("tab");
  const tab: Tab = TABS.includes(raw as Tab) ? (raw as Tab) : "issues";
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  const nav = useNavigate();

  return (
    <>
      <PageHeader
        title="Newsletter"
        subtitle={`${settings.data?.newsletter.name || "The weekly issue"}: drafted every Friday from the week's posts. Pick who gets it, send yourself a test, then approve.`}
      />
      <Tabs
        className="mb-8"
        value={tab}
        onChange={(t) => {
          if (t === "issues") {
            if (id) setParams({});
            else nav("/newsletter");
          } else nav(`/newsletter?tab=${t}`);
        }}
        tabs={[
          { value: "issues", label: "Issues" },
          { value: "audience", label: "Audience" },
          { value: "analytics", label: "Analytics" },
        ]}
      />
      {tab === "issues" && <IssuesTab />}
      {tab === "audience" && <AudienceTab />}
      {tab === "analytics" && <AnalyticsTab />}
    </>
  );
}
