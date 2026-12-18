import { useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, ChevronLeft, ChevronRight, ListPlus, Pencil, Search, UserPlus, Users } from "lucide-react";
import { api } from "../../api/client";
import type { NlList, NlListInput, NlSubscriber, NlSubscriberDetail, NlSubscriberStatus } from "../../api/types";
import { Badge, Button, Callout, Empty, Input, Label, Select, Spinner, Textarea, TagInput, cx } from "../../components/ui";
import { BottomSheet } from "../../components/motion/BottomSheet";
import { CAPS, DISPLAY, Rise, SectionHead, wdth } from "../../components/motion/IKit";
import { useAction, useDebounced } from "../../lib/hooks";
import { fmtDate, fmtDateTime, fmtNum } from "../../lib/format";
import { ListmonkError, hostOf, pathOf, useNlLists } from "./bits";

const MEMBER_TONE = { confirmed: "ok", unconfirmed: "warn", unsubscribed: "muted" } as const;
const MEMBER_LABEL = { confirmed: "Confirmed", unconfirmed: "Not confirmed", unsubscribed: "Unsubscribed" } as const;

// ---------- lists ----------

function ListSheet({ open, onClose, list }: { open: boolean; onClose: () => void; list: NlList | null }) {
  const blank: NlListInput = { name: "", description: "", type: "public", optin: "double", tags: [] };
  const [v, setV] = useState<NlListInput>(list ? { name: list.name, description: list.description, type: list.type, optin: list.optin, tags: list.tags } : blank);
  const save = useAction(() => (list ? api.updateNlList(list.id, v) : api.createNlList(v)), {
    success: list ? "List saved." : "List made.",
    invalidate: [["nl"]],
    onSuccess: onClose,
  });
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={list ? `Edit ${list.name}` : "New list"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" disabled={!v.name.trim()} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            {list ? "Save list" : "Make list"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <Label htmlFor="nl-list-name">Name</Label>
          <Input id="nl-list-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Build notes" />
        </div>
        <div>
          <Label htmlFor="nl-list-desc" hint="only you see this">
            What it's for
          </Label>
          <Textarea id="nl-list-desc" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="nl-list-type">Who can join</Label>
            <Select id="nl-list-type" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value as NlListInput["type"] })}>
              <option value="public">Anyone, from your sign-up form</option>
              <option value="private">Only people you add</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="nl-list-optin">Joining</Label>
            <Select id="nl-list-optin" value={v.optin} onChange={(e) => setV({ ...v, optin: e.target.value as NlListInput["optin"] })}>
              <option value="double">They confirm by email first</option>
              <option value="single">They're in straight away</option>
            </Select>
          </div>
        </div>
        <div>
          <Label htmlFor="nl-list-tags" hint="comma separated">
            Tags
          </Label>
          <TagInput id="nl-list-tags" value={v.tags} onChange={(tags) => setV({ ...v, tags })} />
        </div>
        <p className="text-[12.5px] text-muted">Deleting a list, and importing a CSV, stay in Listmonk's own admin, so nothing gets removed by a stray tap here.</p>
      </div>
    </BottomSheet>
  );
}

function ListCards({ lists, onEdit, onPick, picked }: { lists: NlList[]; onEdit: (l: NlList) => void; onPick: (id: number | undefined) => void; picked?: number }) {
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {lists.map((l, i) => (
        <Rise key={l.id} as="li" i={i} className={cx("rounded-[22px] border bg-panel p-4", picked === l.id ? "border-accent" : "border-line")}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold text-ink">{l.name}</div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <Badge tone={l.type === "public" ? "accent" : "neutral"}>{l.type === "public" ? "Public" : "Private"}</Badge>
                <Badge tone="muted">{l.optin === "double" ? "Confirm by email" : "Straight in"}</Badge>
              </div>
            </div>
            <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} aria-label={`Edit ${l.name}`} onClick={() => onEdit(l)} />
          </div>
          <div className={cx(DISPLAY, "mt-3 text-[2.4rem] tabular-nums text-ink")} style={wdth(72)}>
            {fmtNum(l.confirmed)}
          </div>
          <div className="text-[12.5px] text-muted">
            confirmed{l.unconfirmed ? `, ${fmtNum(l.unconfirmed)} waiting to confirm` : ""}
            {l.unsubscribed ? `, ${fmtNum(l.unsubscribed)} left` : ""}
          </div>
          {l.description && <p className="mt-2 line-clamp-2 text-[13px] text-ink-2">{l.description}</p>}
          <button type="button" onClick={() => onPick(picked === l.id ? undefined : l.id)} className="mt-3 text-[12.5px] font-semibold text-accent underline-offset-2 hover:underline">
            {picked === l.id ? "Show everyone" : "Show its subscribers"}
          </button>
        </Rise>
      ))}
    </ul>
  );
}

// ---------- one subscriber ----------

function SubscriberSheet({ id, lists, onClose }: { id: number | null; lists: NlList[]; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["nl", "subscriber", id], queryFn: () => api.nlSubscriber(id!), enabled: id !== null });
  const [confirm, setConfirm] = useState<null | "unsubscribe" | "block">(null);
  const [addTo, setAddTo] = useState("");
  const after = (s: NlSubscriberDetail) => {
    qc.setQueryData(["nl", "subscriber", id], s);
    setConfirm(null);
  };
  const member = useAction((b: { action: "add" | "remove" | "unsubscribe"; listIds: number[] }) => api.setNlMembership(id!, b), {
    success: (_r, b) => (b.action === "add" ? "Added to the list." : b.action === "remove" ? "Taken off the list." : "Unsubscribed."),
    invalidate: [["nl", "subscribers"], ["nl", "lists"], ["nl", "overview"]],
    onSuccess: after,
  });
  const block = useAction(() => api.blocklistNlSubscriber(id!), {
    success: "Blocked. They get nothing from any list.",
    invalidate: [["nl", "subscribers"], ["nl", "lists"], ["nl", "overview"]],
    onSuccess: after,
  });
  const s = q.data;
  const notOn = lists.filter((l) => !s?.lists.some((x) => x.id === l.id));

  return (
    <BottomSheet
      open={id !== null}
      onClose={() => {
        setConfirm(null);
        onClose();
      }}
      title={s?.name || s?.email || "Subscriber"}
    >
      {q.isPending && <Spinner />}
      {q.isError && <ListmonkError error={q.error} onRetry={() => q.refetch()} />}
      {s && (
        <div className="space-y-6">
          <div>
            <div className="text-[14px] text-ink">{s.email}</div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
              {s.status === "blocklisted" ? <Badge tone="danger">Blocked</Badge> : <Badge tone="ok">Active</Badge>}
              {s.createdAt && <span>Joined {fmtDate(s.createdAt)}</span>}
            </div>
          </div>

          <section>
            <div className={CAPS}>On these lists</div>
            <ul className="mt-2 divide-y divide-line rounded-[18px] border border-line">
              {s.lists.length === 0 && <li className="px-4 py-3 text-[13.5px] text-muted">None.</li>}
              {s.lists.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span className="min-w-0">
                    <span className="block truncate text-[14px] font-medium text-ink">{l.name}</span>
                    <Badge tone={MEMBER_TONE[l.status]} className="mt-1">
                      {MEMBER_LABEL[l.status]}
                    </Badge>
                  </span>
                  {s.status !== "blocklisted" && (
                    <span className="flex gap-1.5">
                      {l.status !== "unsubscribed" && (
                        <Button size="sm" variant="ghost" loading={member.isPending} onClick={() => member.mutate({ action: "unsubscribe", listIds: [l.id] })}>
                          Unsubscribe
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" loading={member.isPending} onClick={() => member.mutate({ action: "remove", listIds: [l.id] })}>
                        Take off
                      </Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {s.status !== "blocklisted" && notOn.length > 0 && (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div className="min-w-[200px] flex-1">
                  <Label htmlFor="nl-add-to">Add to a list</Label>
                  <Select id="nl-add-to" value={addTo} onChange={(e) => setAddTo(e.target.value)}>
                    <option value="">Pick a list</option>
                    {notOn.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <Button disabled={!addTo} loading={member.isPending} onClick={() => member.mutate({ action: "add", listIds: [Number(addTo)] }, { onSuccess: () => setAddTo("") })}>
                  Add
                </Button>
              </div>
            )}
          </section>

          <section>
            <div className={CAPS}>Activity</div>
            {!s.tracked ? (
              <p className="mt-2 text-[13.5px] text-muted">Listmonk keeps opens and clicks without names, so there's no activity per person. You can switch on individual tracking in Listmonk's privacy settings.</p>
            ) : s.views.length === 0 && s.clicks.length === 0 ? (
              <p className="mt-2 text-[13.5px] text-muted">No opens or clicks recorded yet.</p>
            ) : (
              <ul className="mt-2 space-y-2 text-[13.5px]">
                {[...s.clicks.map((c) => ({ at: c.at, text: `Clicked ${hostOf(c.url)}${pathOf(c.url)}` })), ...s.views.map((v) => ({ at: v.at, text: `Opened ${v.subject}` }))]
                  .sort((a, b) => b.at.localeCompare(a.at))
                  .slice(0, 12)
                  .map((a, i) => (
                    <li key={i} className="flex gap-3">
                      <span className="w-32 shrink-0 tabular-nums text-muted">{fmtDateTime(a.at)}</span>
                      <span className="min-w-0 break-words text-ink-2">{a.text}</span>
                    </li>
                  ))}
              </ul>
            )}
            {s.tracked && s.views.length > 0 && <p className="mt-2 text-[12px] text-muted">Apple Mail can open emails on its own, so an open doesn't always mean they read it.</p>}
          </section>

          {s.status !== "blocklisted" && (
            <section className="space-y-3 border-t border-line pt-4">
              {confirm === null && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setConfirm("unsubscribe")}>
                    Unsubscribe from all
                  </Button>
                  <Button variant="danger" icon={<Ban className="size-4" />} onClick={() => setConfirm("block")}>
                    Block
                  </Button>
                </div>
              )}
              {confirm === "unsubscribe" && (
                <Callout tone="warn" title="Unsubscribe from every list?">
                  <p>{s.email} stops getting the newsletter. They can join again from your form.</p>
                  <div className="mt-3 flex gap-2">
                    <Button variant="ghost" onClick={() => setConfirm(null)}>
                      Keep them
                    </Button>
                    <Button
                      variant="primary"
                      loading={member.isPending}
                      onClick={() =>
                        member.mutate({
                          action: "unsubscribe",
                          listIds: s.lists.map((l) => l.id),
                        })
                      }
                    >
                      Unsubscribe
                    </Button>
                  </div>
                </Callout>
              )}
              {confirm === "block" && (
                <Callout tone="danger" title="Block this address?">
                  <p>{s.email} is unsubscribed from everything and can't join again until you unblock them in Listmonk.</p>
                  <div className="mt-3 flex gap-2">
                    <Button variant="ghost" onClick={() => setConfirm(null)}>
                      Don't block
                    </Button>
                    <Button variant="danger" loading={block.isPending} onClick={() => block.mutate(undefined)}>
                      Block
                    </Button>
                  </div>
                </Callout>
              )}
            </section>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

function AddSubscriberSheet({ open, onClose, lists }: { open: boolean; onClose: () => void; lists: NlList[] }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [pick, setPick] = useState<number[]>([]);
  const doubleOptin = lists.some((l) => pick.includes(l.id) && l.optin === "double");
  const add = useAction(() => api.addNlSubscriber({ email: email.trim(), name: name.trim(), listIds: pick }), {
    success: "Subscriber added.",
    invalidate: [["nl"]],
    onSuccess: () => {
      setEmail("");
      setName("");
      setPick([]);
      onClose();
    },
  });
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Add a subscriber"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" disabled={!email.includes("@") || pick.length === 0} loading={add.isPending} onClick={() => add.mutate(undefined)}>
            Add
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="nl-new-email">Email</Label>
            <Input id="nl-new-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="nl-new-name" hint="optional">
              Name
            </Label>
            <Input id="nl-new-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
        <fieldset>
          <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-2">Lists</legend>
          <div className="flex flex-wrap gap-2">
            {lists.map((l) => {
              const on = pick.includes(l.id);
              return (
                <button
                  key={l.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPick(on ? pick.filter((x) => x !== l.id) : [...pick, l.id])}
                  className={cx("h-9 rounded-full border px-3.5 text-[13px] font-semibold transition", on ? "border-transparent bg-hi text-hi-ink" : "border-line text-ink-2 hover:border-line-strong")}
                >
                  {l.name}
                </button>
              );
            })}
          </div>
        </fieldset>
        {doubleOptin && <Callout tone="info">Listmonk emails them a link to confirm, because one of these lists asks people to confirm first. They only get issues after they click it.</Callout>}
      </div>
    </BottomSheet>
  );
}

// ---------- subscribers table ----------

const STATUS_FILTERS: { value: NlSubscriberStatus | ""; label: string }[] = [
  { value: "", label: "Everyone" },
  { value: "confirmed", label: "Confirmed" },
  { value: "unconfirmed", label: "Not confirmed" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "blocklisted", label: "Blocked" },
];

function SubscriberRow({ s, onOpen }: { s: NlSubscriber; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left transition hover:bg-bg-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_110px]">
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-medium text-ink">{s.name || s.email}</span>
          <span className="block truncate text-[12.5px] text-muted">{s.email}</span>
        </span>
        <span className="hidden min-w-0 flex-wrap gap-1 sm:flex">
          {s.status === "blocklisted" ? (
            <Badge tone="danger">Blocked</Badge>
          ) : (
            s.lists.map((l) => (
              <Badge key={l.id} tone={MEMBER_TONE[l.status]}>
                {l.name}
              </Badge>
            ))
          )}
        </span>
        <span className="text-right text-[12.5px] tabular-nums text-muted">{s.createdAt ? fmtDate(s.createdAt) : ""}</span>
      </button>
    </li>
  );
}

export function AudienceTab() {
  const lists = useNlLists();
  const [editing, setEditing] = useState<NlList | null | "new">(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [listId, setListId] = useState<number | undefined>(undefined);
  const [status, setStatus] = useState<NlSubscriberStatus | "">("");
  const [page, setPage] = useState(1);
  const term = useDebounced(q, 300);
  const perPage = 25;
  const subs = useQuery({
    queryKey: ["nl", "subscribers", { term, listId, status, page }],
    queryFn: () => api.nlSubscribers({ q: term || undefined, listId, status: status || undefined, page, perPage }),
    placeholderData: keepPreviousData,
    enabled: lists.isSuccess,
  });

  if (lists.isPending) return <Spinner />;
  if (lists.isError) return <ListmonkError error={lists.error} onRetry={() => lists.refetch()} />;
  const all = lists.data;
  const pages = subs.data ? Math.max(1, Math.ceil(subs.data.total / perPage)) : 1;

  return (
    <div className="space-y-10">
      <section>
        <SectionHead
          right={
            <Button size="sm" variant="subtle" icon={<ListPlus className="size-4" />} onClick={() => setEditing("new")}>
              New list
            </Button>
          }
        >
          Lists
        </SectionHead>
        <div className="mt-4">
          {all.length === 0 ? (
            <div className="rounded-[28px] border border-dashed border-line-strong">
              <Empty icon={<Users className="size-5" />} title="No lists yet">
                Make one for the weekly issue, and a private one with just you for tests.
              </Empty>
            </div>
          ) : (
            <ListCards
              lists={all}
              picked={listId}
              onEdit={setEditing}
              onPick={(id) => {
                setListId(id);
                setPage(1);
              }}
            />
          )}
        </div>
      </section>

      <section>
        <SectionHead
          right={
            <Button size="sm" variant="subtle" icon={<UserPlus className="size-4" />} onClick={() => setAdding(true)} disabled={all.length === 0}>
              Add subscriber
            </Button>
          }
        >
          Subscribers
        </SectionHead>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input
              aria-label="Search by name or email"
              placeholder="Search by name or email"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              className="pl-10"
            />
          </div>
          <Select
            aria-label="List"
            value={listId ?? ""}
            onChange={(e) => {
              setListId(e.target.value ? Number(e.target.value) : undefined);
              setPage(1);
            }}
            className="w-auto"
          >
            <option value="">All lists</option>
            {all.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </div>
        <div role="group" aria-label="Status" className="mt-3 flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.value || "all"}
              type="button"
              aria-pressed={status === f.value}
              onClick={() => {
                setStatus(f.value);
                setPage(1);
              }}
              className={cx("h-8 rounded-full px-3 text-[12.5px] font-semibold transition", status === f.value ? "bg-ink text-bg" : "text-ink-2 hover:bg-bg-2")}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="mt-4 overflow-hidden rounded-[22px] border border-line bg-panel">
          <div className="hidden grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_110px] gap-3 border-b border-line px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted sm:grid">
            <span>Subscriber</span>
            <span>Lists</span>
            <span className="text-right">Joined</span>
          </div>
          {subs.isPending && <Spinner className="m-6" />}
          {subs.isError && (
            <div className="p-4">
              <ListmonkError error={subs.error} onRetry={() => subs.refetch()} />
            </div>
          )}
          {subs.data && subs.data.results.length === 0 && <p className="px-4 py-8 text-center text-[13.5px] text-muted">Nobody matches.</p>}
          {subs.data && subs.data.results.length > 0 && (
            <ul className={cx("divide-y divide-line", subs.isFetching && "opacity-70")}>
              {subs.data.results.map((s) => (
                <SubscriberRow key={s.id} s={s} onOpen={() => setOpen(s.id)} />
              ))}
            </ul>
          )}
        </div>
        {subs.data && (
          <div className="mt-3 flex items-center justify-between text-[12.5px] text-muted">
            <span className="tabular-nums">
              {fmtNum(subs.data.total)} {subs.data.total === 1 ? "person" : "people"}
            </span>
            {pages > 1 && (
              <span className="flex items-center gap-2">
                <Button size="sm" variant="ghost" icon={<ChevronLeft className="size-4" />} aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)} />
                <span className="tabular-nums">
                  {page} of {pages}
                </span>
                <Button size="sm" variant="ghost" icon={<ChevronRight className="size-4" />} aria-label="Next page" disabled={page >= pages} onClick={() => setPage(page + 1)} />
              </span>
            )}
          </div>
        )}
      </section>

      {editing !== null && <ListSheet open onClose={() => setEditing(null)} list={editing === "new" ? null : editing} />}
      <AddSubscriberSheet open={adding} onClose={() => setAdding(false)} lists={all} />
      <SubscriberSheet id={open} lists={all} onClose={() => setOpen(null)} />
    </div>
  );
}
