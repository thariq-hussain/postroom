import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CalendarClock, Check, FlaskConical, Send, ShieldCheck, TriangleExclamationPoint } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { Newsletter, NewsletterDetail, Settings } from "../../api/types";
import { Button, Callout, Input, Label, Tabs, Textarea, cx } from "../../components/ui";
import { BottomSheet } from "../../components/motion/BottomSheet";
import { CAPS, DISPLAY, Rise, SOFT, SPRING, SectionHead, Stamp, wdth } from "../../components/motion/IKit";
import { useToast } from "../../components/toast";
import { useAction, useAutosave } from "../../lib/hooks";
import { buzz } from "../../lib/haptics";
import { countChars } from "../../lib/text-rules";
import { fmtDate, fmtDateTime, fmtNum, fmtTime, fromLocalInput, toLocalInput, tzLabel } from "../../lib/format";
import { RuleWarnings, SaveIndicator } from "../post/bits";
import { notConnected, useNlLists } from "./bits";

type Draft = { subject: string; preheader: string; bodyMd: string };

export function issueLabel(n: Pick<Newsletter, "subject" | "id">): string {
  const m = /#(\d+)/.exec(n.subject);
  return m?.[1] ?? String(n.id);
}

const STAMP_TONE: Record<Newsletter["status"], "accent" | "danger" | "ok" | "muted"> = {
  drafting: "muted",
  draft: "muted",
  approved: "accent",
  sent: "ok",
  failed: "danger",
  skipped: "muted",
};

const SOON_MS = 60_000;
const isLater = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() > Date.now() + SOON_MS;

/** Names a set of lists for a sentence: "The Weekly Digest and Build notes". */
function listNames(ids: number[], names: Map<number, string>): string {
  const n = ids.map((id) => names.get(id) ?? `list ${id}`);
  if (n.length <= 1) return n[0] ?? "no lists";
  return `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

/** Who gets it, when, a test to yourself, then the approval. */
function SendPanel({ n, settings, dryRun, flush }: { n: NewsletterDetail; settings: Settings; dryRun: boolean; flush: () => Promise<void> }) {
  const qc = useQueryClient();
  const toast = useToast();
  const lists = useNlLists();
  const effective = n.listIds ?? settings.newsletter.listIds;
  const names = new Map((lists.data ?? []).map((l) => [l.id, l.name] as const));
  const reach = (lists.data ?? []).filter((l) => effective.includes(l.id)).reduce((sum, l) => sum + l.confirmed, 0);
  const approved = n.status === "approved";
  const scheduled = approved && isLater(n.sendAt);
  const [confirm, setConfirm] = useState(false);
  const [when, setWhen] = useState<"now" | "later">(n.sendAt ? "later" : "now");
  const [askTestEmail, setAskTestEmail] = useState(false);
  const [testEmail, setTestEmail] = useState(settings.newsletter.testEmail);
  const [lastTest, setLastTest] = useState<string | null>(null);
  const passed = when === "later" && !!n.sendAt && !isLater(n.sendAt);

  const refresh = [["newsletters"], ["newsletter", n.id]];
  const patch = useAction((body: { listIds?: number[] | null; sendAt?: string | null }) => api.patchNewsletter(n.id, body), { invalidate: refresh });

  function toggleList(id: number) {
    const next = effective.includes(id) ? effective.filter((x) => x !== id) : [...effective, id];
    patch.mutate({ listIds: next.sort((a, b) => a - b) });
  }

  const test = useAction(
    async () => {
      await flush();
      return api.testNewsletter(n.id);
    },
    {
      silentError: true,
      success: (r) => r.message,
      onSuccess: (r) => {
        setLastTest(r.sentAt);
        setAskTestEmail(false);
      },
      onError: (err) => {
        if (err instanceof ApiError && typeof err.body === "object" && err.body && (err.body as { needsTestEmail?: unknown }).needsTestEmail) setAskTestEmail(true);
        else toast.error(err);
      },
    },
  );
  const saveTestEmail = useAction(
    async () => {
      await api.putSetting("newsletter", { ...settings.newsletter, testEmail: testEmail.trim() });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      return api.testNewsletter(n.id);
    },
    { success: (r) => `Saved. ${r.message}`, onSuccess: (r) => (setLastTest(r.sentAt), setAskTestEmail(false)) },
  );

  const approve = useAction(
    async () => {
      await flush();
      return api.approveNewsletter(n.id);
    },
    {
      success: dryRun ? "Approved. Test mode: nothing was sent." : isLater(n.sendAt) ? "Approved. It sends at the time you picked." : "Approved. Listmonk sends it now.",
      invalidate: refresh,
      onSuccess: () => {
        buzz([10, 40, 14]);
        setConfirm(false);
      },
    },
  );
  const cancel = useAction(() => api.cancelNewsletter(n.id), { success: "Cancelled. The issue is a draft again.", invalidate: refresh });

  const whoLine = effective.length ? listNames(effective, names) : "no lists";
  const timeLine = isLater(n.sendAt) ? `on ${fmtDateTime(n.sendAt)}` : "right away";
  const canApprove = !approved && n.status !== "drafting" && effective.length > 0 && !(when === "later" && !n.sendAt);

  return (
    <Rise i={2} className="relative overflow-hidden rounded-[28px] bg-accent p-5 text-accent-ink sm:p-7">
      <div aria-hidden className="pointer-events-none absolute -bottom-8 -right-4 font-display text-[9rem] font-black uppercase leading-none opacity-10" style={wdth(62)}>
        Send
      </div>
      <div className="relative space-y-6">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">Gate 4</div>
          <div className={cx(DISPLAY, "mt-1.5 text-4xl uppercase sm:text-5xl")} style={wdth(72)}>
            {scheduled ? "Scheduled" : approved ? "Approved" : "Send this issue"}
          </div>
          <p className="mt-2 max-w-xl text-[14px] leading-relaxed opacity-90">
            {scheduled
              ? `It goes to ${whoLine} on ${fmtDateTime(n.sendAt)}. You can cancel it until then.`
              : approved
                ? "Listmonk is sending it."
                : "Pick who gets it and when, send yourself a test, then approve. Nothing sends without your approval."}
          </p>
        </div>

        <fieldset disabled={approved} className="space-y-2 disabled:opacity-70">
          <legend className="text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">Who gets it</legend>
          {lists.isError && notConnected(lists.error) ? (
            <p className="text-[13.5px] opacity-90">
              Listmonk isn't connected, so this uses the list ids in Settings ({settings.newsletter.listIds.join(", ") || "none yet"}).
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {(lists.data ?? []).map((l) => {
                const on = effective.includes(l.id);
                return (
                  <button
                    key={l.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleList(l.id)}
                    className={cx(
                      "inline-flex h-10 items-center gap-2 rounded-full px-4 text-[13.5px] font-semibold transition",
                      on ? "bg-hi text-hi-ink" : "bg-accent-ink/12 text-accent-ink hover:bg-accent-ink/20",
                    )}
                  >
                    {on && <Check className="size-4" />}
                    {l.name}
                    <span className="tabular-nums opacity-70">{fmtNum(l.confirmed)}</span>
                  </button>
                );
              })}
              {lists.isPending && <span className="text-[13px] opacity-80">Loading lists</span>}
            </div>
          )}
          {lists.data && (
            <p className="text-[13px] opacity-90">
              {effective.length ? (
                <>
                  Up to <strong className="font-semibold tabular-nums">{fmtNum(reach)}</strong> confirmed people. Anyone on two lists gets one copy.
                </>
              ) : (
                "Pick at least one list."
              )}
              {n.listIds === null && effective.length > 0 && " These are your default lists from Settings."}
            </p>
          )}
        </fieldset>

        <fieldset disabled={approved} className="space-y-2 disabled:opacity-70">
          <legend className="text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">When</legend>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["now", "When I approve"],
                ["later", "At a time I pick"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                aria-pressed={when === v}
                onClick={() => {
                  setWhen(v);
                  if (v === "now" && n.sendAt) patch.mutate({ sendAt: null });
                }}
                className={cx("h-10 rounded-full px-4 text-[13.5px] font-semibold transition", when === v ? "bg-hi text-hi-ink" : "bg-accent-ink/12 hover:bg-accent-ink/20")}
              >
                {label}
              </button>
            ))}
          </div>
          {when === "later" && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="sr-only" htmlFor="nl-send-at">
                Send time, {tzLabel()} time
              </label>
              <input
                id="nl-send-at"
                type="datetime-local"
                defaultValue={toLocalInput(n.sendAt)}
                onBlur={(e) => {
                  const iso = fromLocalInput(e.target.value);
                  if (iso !== n.sendAt) patch.mutate({ sendAt: iso });
                }}
                className="h-10 rounded-full bg-panel px-4 text-[14px] text-ink"
              />
              <span className="text-[12.5px] opacity-80">{tzLabel()} time</span>
            </div>
          )}
          {passed && <p className="text-[13px] font-semibold">That time has passed, so it would send right away.</p>}
        </fieldset>

        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">Test</div>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="onAccent" icon={<Send className="size-4" />} loading={test.isPending} onClick={() => test.mutate(undefined)}>
              {lastTest ? "Send another test" : "Send a test to me"}
            </Button>
            <span className="text-[13px] opacity-90">
              {lastTest ? `Test sent at ${fmtTime(lastTest)}.` : settings.newsletter.testEmail ? `Goes only to ${settings.newsletter.testEmail}.` : "Add your address once and tests go only there."}
            </span>
          </div>
          {askTestEmail && (
            <form
              className="flex max-w-md flex-wrap items-end gap-2 rounded-2xl bg-accent-ink/12 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                saveTestEmail.mutate(undefined);
              }}
            >
              <div className="min-w-0 flex-1">
                <label htmlFor="nl-test-email" className="mb-1 block text-[12px] font-semibold">
                  Your address for tests
                </label>
                <Input id="nl-test-email" type="email" required value={testEmail} onChange={(e) => setTestEmail(e.target.value)} className="h-10 text-ink" />
              </div>
              <Button type="submit" variant="hi" loading={saveTestEmail.isPending}>
                Save and send
              </Button>
              <p className="w-full text-[12px] opacity-85">Listmonk only sends tests to its own subscribers, so this address needs to be on one of your lists, a private Test list works.</p>
            </form>
          )}
        </div>

        <div className="flex max-w-xl items-start gap-2.5 rounded-2xl bg-accent-ink/12 p-3 text-[13.5px] leading-relaxed">
          {dryRun ? <FlaskConical className="mt-0.5 size-4 shrink-0" /> : <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" />}
          <span>
            <strong className="font-semibold">{dryRun ? "Test mode: nothing will be sent." : "This sends a real email."}</strong>{" "}
            {dryRun ? "Approving records your approval and logs what Listmonk would get. No email goes out." : `Approving sends it to ${whoLine} ${timeLine}.`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {scheduled ? (
            <Button variant="hi" icon={<CalendarClock className="size-4" />} loading={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
              Cancel the scheduled send
            </Button>
          ) : (
            <motion.div whileTap={{ scale: 0.97 }}>
              <button
                type="button"
                disabled={!canApprove}
                onClick={() => setConfirm(true)}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-hi px-6 text-[15px] font-bold text-hi-ink transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                <ShieldCheck className="size-5" />
                {approved ? "Approved" : dryRun ? "Approve test send" : isLater(n.sendAt) ? "Approve and schedule" : "Approve and send"}
              </button>
            </motion.div>
          )}
        </div>
      </div>

      <BottomSheet
        open={confirm}
        onClose={() => setConfirm(false)}
        title={dryRun ? "Approve in test mode?" : isLater(n.sendAt) ? "Schedule this newsletter?" : "Send this newsletter?"}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Not yet
            </Button>
            <Button variant="primary" loading={approve.isPending} onClick={() => approve.mutate(undefined)}>
              {dryRun ? "Approve (nothing is sent)" : isLater(n.sendAt) ? "Approve and schedule" : "Approve and send"}
            </Button>
          </>
        }
      >
        <p className="mb-2">
          Subject: <span className="text-ink">{n.subject || "(empty)"}</span>
        </p>
        <p className="mb-2">
          To: <span className="text-ink">{whoLine}</span>
          {lists.data && <span className="text-muted"> (up to {fmtNum(reach)} people)</span>}
        </p>
        <p>
          {dryRun
            ? "Test mode is on, so nothing will be sent."
            : isLater(n.sendAt)
              ? `It sends on ${fmtDateTime(n.sendAt)}. You can cancel it until then.`
              : "It goes out right away and can't be unsent."}
        </p>
      </BottomSheet>
    </Rise>
  );
}

export function IssueEditor({ n, settings, dryRun }: { n: NewsletterDetail; settings: Settings; dryRun: boolean }) {
  const qc = useQueryClient();
  const banned = settings.profile.bannedPhrases ?? [];
  const [draft, setDraft] = useState<Draft>({ subject: n.subject, preheader: n.preheader, bodyMd: n.bodyMd });
  const [view, setView] = useState<"edit" | "email">("edit");
  const saver = useAutosave<Draft>(async (d) => {
    await api.patchNewsletter(n.id, d);
    await qc.invalidateQueries({ queryKey: ["newsletter", n.id] });
    await qc.invalidateQueries({ queryKey: ["newsletters"] });
  });
  const seen = useRef(n.createdAt + n.status);
  useEffect(() => {
    const k = n.createdAt + n.status;
    if (k !== seen.current && !saver.hasPending()) {
      seen.current = k;
      setDraft({ subject: n.subject, preheader: n.preheader, bodyMd: n.bodyMd });
    }
  }, [n, saver]);

  function update(patch: Partial<Draft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    saver.change(next);
  }

  const locked = n.status === "sent";
  const editedAfterApproval = n.status === "draft" && n.approvedAt;

  return (
    <div className="space-y-6">
      <Rise className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className={CAPS}>Week of {fmtDate(n.weekStart)}</div>
          <div className="mt-1 flex items-center gap-3">
            <span className={cx(DISPLAY, "text-4xl text-ink")} style={wdth(72)}>
              Issue {n.issueNo}
            </span>
            <Stamp key={n.status} tone={STAMP_TONE[n.status]}>
              {n.status === "approved" && isLater(n.sendAt) ? "scheduled" : n.status}
            </Stamp>
          </div>
          <div className="mt-1 text-[12.5px] text-muted">
            {n.sentAt
              ? `Sent ${fmtDateTime(n.sentAt)}`
              : n.status === "approved" && isLater(n.sendAt)
                ? `Sends ${fmtDateTime(n.sendAt)}`
                : n.approvedAt
                  ? `Approved ${fmtDateTime(n.approvedAt)}`
                  : "Not approved yet"}
          </div>
        </div>
        <SaveIndicator state={saver.state} />
      </Rise>

      {n.error && (
        <Callout tone="danger" icon={<TriangleExclamationPoint className="size-4" />}>
          {n.error}
        </Callout>
      )}
      {editedAfterApproval && <Callout tone="warn">This issue changed after approval, so it needs approving again.</Callout>}
      {locked && (
        <Callout tone="info">
          This issue was sent and is shown read-only. Its numbers are on the{" "}
          <Link to="/newsletter?tab=analytics" className="font-semibold underline underline-offset-2">
            Analytics
          </Link>{" "}
          tab.
        </Callout>
      )}

      <Tabs
        className="w-fit xl:hidden"
        value={view}
        onChange={setView}
        tabs={[
          { value: "edit", label: "Write" },
          { value: "email", label: "Email" },
        ]}
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        <fieldset disabled={locked} className={cx("min-w-0 space-y-5", view !== "edit" && "hidden xl:block")}>
          <div>
            <Label htmlFor="nl-subject" right={<span className={cx("font-mono text-[12px] tabular-nums", countChars(draft.subject) > 60 ? "text-danger" : "text-muted")}>{countChars(draft.subject)} / 60</span>}>
              Subject
            </Label>
            <Input id="nl-subject" value={draft.subject} onChange={(e) => update({ subject: e.target.value })} className="h-12 text-[16px] font-semibold" />
            <RuleWarnings text={draft.subject} bannedPhrases={banned} onFix={(t) => update({ subject: t })} />
          </div>
          <div>
            <Label htmlFor="nl-pre" hint="the grey line after the subject in most inboxes" right={<span className="font-mono text-[12px] tabular-nums text-muted">{countChars(draft.preheader)} / 100</span>}>
              Preheader
            </Label>
            <Input id="nl-pre" value={draft.preheader} onChange={(e) => update({ preheader: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="nl-body" hint="Markdown. Each ## heading is a story; ## Worth your time takes a list of links; ## Build notes gets its own card.">
              Body
            </Label>
            <Textarea id="nl-body" aria-label="Newsletter body (Markdown)" value={draft.bodyMd} onChange={(e) => update({ bodyMd: e.target.value })} className="min-h-[520px] font-mono text-[13px] leading-[1.7]" />
            <RuleWarnings text={draft.bodyMd} bannedPhrases={banned} onFix={(t) => update({ bodyMd: t })} />
          </div>
        </fieldset>

        <div className={cx("min-w-0", view === "edit" && "hidden xl:block")}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={n.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={SPRING}>
              <div className="overflow-hidden rounded-[28px] border border-line bg-white">
                <iframe title="Email preview" sandbox="" srcDoc={n.html} className="block h-[760px] w-full" />
              </div>
              <p className="mt-1.5 text-[12px] text-muted">This is the email as subscribers get it. It refreshes after each save.</p>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {!locked && <SendPanel n={n} settings={settings} dryRun={dryRun} flush={() => saver.flush()} />}
    </div>
  );
}

export function BackIssues({ list, selectedId }: { list: Newsletter[]; selectedId?: number }) {
  const reduce = useReducedMotion();
  return (
    <nav aria-label="Issues">
      <SectionHead>Issues</SectionHead>
      <ul className="mt-3 space-y-1">
        {list.map((n, i) => {
          const sel = n.id === selectedId;
          const state = n.status === "approved" && isLater(n.sendAt) ? "scheduled" : n.status;
          return (
            <Rise key={n.id} as="li" i={i}>
              <Link to={`/newsletter/${n.id}`} aria-current={sel ? "page" : undefined} className="group relative block rounded-2xl px-3 py-3">
                {sel && <motion.span layoutId="nl-selected" transition={reduce ? { duration: 0 } : SOFT} className="absolute inset-0 rounded-2xl bg-hi" />}
                <span className="relative flex items-baseline gap-3">
                  <span className={cx(DISPLAY, "w-10 shrink-0 text-right text-[1.9rem] tabular-nums", sel ? "text-hi-ink" : "text-faint group-hover:text-ink")} style={wdth(68)}>
                    {issueLabel(n)}
                  </span>
                  <span className="min-w-0">
                    <span className={cx("line-clamp-2 text-[13.5px] font-medium leading-snug", sel ? "text-hi-ink" : "text-ink")}>{n.subject || "Untitled issue"}</span>
                    <span className={cx("mt-0.5 flex items-center gap-2 text-[11.5px]", sel ? "text-hi-ink/70" : "text-muted")}>
                      {fmtDate(n.weekStart)}
                      <span className="uppercase tracking-[0.1em]">{state}</span>
                    </span>
                  </span>
                </span>
              </Link>
            </Rise>
          );
        })}
      </ul>
    </nav>
  );
}
