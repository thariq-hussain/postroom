import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { Pencil, Trash } from "lucide-react";
import { api } from "../api/client";
import type { PubSummary } from "../api/types";
import { useAction } from "../lib/hooks";
import { countChars } from "../lib/text-rules";
import { fmtDateTime, platformLabel } from "../lib/format";
import { BottomSheet } from "./motion/BottomSheet";
import { PlatformMark } from "./platform";
import { Button, Callout, ErrorBox, Spinner, Textarea, cx } from "./ui";

const REFRESH = [["post"], ["posts"], ["queue"], ["analytics"], ["dashboard"]];

/**
 * Edit or delete one post that already went out. Loads what the platform allows, shows the live text ready to
 * change where editing works, and asks for a second press before a delete.
 */
export function LivePostSheet({ pub, open, onClose }: { pub: PubSummary; open: boolean; onClose: () => void }) {
  const info = useQuery({ queryKey: ["manage", pub.id], queryFn: () => api.manageInfo(pub.id), enabled: open, staleTime: 0 });
  const [text, setText] = useState("");
  const [arm, setArm] = useState(false);
  const name = platformLabel(pub.platform);

  useEffect(() => {
    if (info.data) setText(info.data.text);
  }, [info.data]);
  useEffect(() => {
    if (!open) setArm(false);
  }, [open]);

  const save = useAction((t: string) => api.editLive(pub.id, t), {
    success: (r) => r.message,
    invalidate: [...REFRESH, ["manage", pub.id]],
    onSuccess: onClose,
  });
  const del = useAction(() => api.deleteLive(pub.id), {
    success: (r) => r.message,
    invalidate: [...REFRESH, ["manage", pub.id]],
    onSuccess: onClose,
    onError: () => setArm(false),
  });

  const d = info.data;
  const blocked = d?.blockedReason ?? null;
  const n = countChars(text);
  const over = d ? n > d.maxChars : false;
  const changed = d ? text.trim() !== d.text.trim() : false;
  const test = d?.dryRun ?? pub.dryRun;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <PlatformMark platform={pub.platform} className="size-6 text-[10px]" />
          {name} post
        </span>
      }
      footer={
        d && (
          <div className="flex flex-wrap items-center gap-2">
            {d.caps.delete && (
              <Button
                variant={arm ? "danger" : "ghost"}
                icon={<Trash className="size-4" />}
                loading={del.isPending}
                disabled={Boolean(blocked) || save.isPending}
                onClick={() => (arm ? del.mutate(undefined) : setArm(true))}
                aria-live="polite"
              >
                {arm ? `Yes, delete from ${name}` : `Delete from ${name}`}
              </Button>
            )}
            {arm && (
              <Button variant="ghost" onClick={() => setArm(false)}>
                Keep it
              </Button>
            )}
            {d.caps.edit && !arm && (
              <Button
                variant="primary"
                className="ml-auto"
                icon={<Pencil className="size-4" />}
                loading={save.isPending}
                disabled={!changed || over || !text.trim() || Boolean(blocked)}
                onClick={() => save.mutate(text)}
              >
                Save on {name}
              </Button>
            )}
          </div>
        )
      }
    >
      {info.isPending && <Spinner />}
      {info.isError && <ErrorBox error={info.error} onRetry={() => info.refetch()} />}
      {d && (
        <div className="space-y-4">
          {test && <Callout tone="info">This was a test post, so nothing is live. Changes here only update the record.</Callout>}
          {blocked && <Callout tone="warn">{blocked}</Callout>}
          {arm && (
            <Callout tone="danger" title={`Delete from ${name}?`}>
              {test
                ? "It's marked as deleted here."
                : pub.platform === "blog"
                  ? "The article and its images come out of the blog repo, so the page stops loading once the site rebuilds. Links to it will break."
                  : pub.platform === "x"
                    ? "The post and the rest of its thread go for everyone, with their likes and replies. This can't be undone."
                    : `It goes for everyone, with its likes and comments. This can't be undone.`}
            </Callout>
          )}
          {d.caps.edit ? (
            <div>
              <Textarea value={text} onChange={(e) => setText(e.target.value)} aria-label={`${name} text`} className={cx("text-[14.5px] leading-relaxed", pub.platform === "blog" && "font-mono text-[13px]")} />
              <div className="mt-1.5 flex items-center justify-between text-[12px]">
                <span className="text-muted">{d.editedAt ? `Last edited ${fmtDateTime(d.editedAt)}` : pub.platform === "blog" ? "Article body in Markdown. The title, date and image stay." : "Changes show on the post itself."}</span>
                <span className={cx("tabular-nums", over ? "font-semibold text-danger" : "text-faint")}>
                  {n.toLocaleString()} / {d.maxChars.toLocaleString()}
                </span>
              </div>
            </div>
          ) : (
            <div>
              <p className="whitespace-pre-wrap rounded-2xl border border-line bg-bg-2 p-3.5 text-[14px] leading-relaxed text-ink-2">{d.text}</p>
              {d.caps.editNote && <p className="mt-2 text-[12.5px] text-muted">{d.caps.editNote}</p>}
            </div>
          )}
          {!d.caps.delete && d.caps.deleteNote && <p className="text-[12.5px] text-muted">{d.caps.deleteNote}</p>}
          {pub.url && (
            <a href={pub.url} target="_blank" rel="noreferrer noopener" className="inline-block text-[13px] font-medium text-accent hover:underline">
              Open on {name}
            </a>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

/** A small button that opens the sheet. Shown only for posts that went out. */
export function ManageLiveButton({ pub, className }: { pub: PubSummary; className?: string }) {
  const [open, setOpen] = useState(false);
  if (pub.status !== "published") return null;
  return (
    <>
      <motion.button
        type="button"
        whileTap={{ scale: 0.94 }}
        onClick={() => setOpen(true)}
        className={cx("inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-panel-2 px-3 text-[12.5px] font-medium text-ink-2 hover:border-line-strong hover:text-ink", className)}
        aria-label={`Edit or delete the ${platformLabel(pub.platform)} post`}
      >
        <Pencil className="size-3.5" />
        Manage
      </motion.button>
      <LivePostSheet pub={pub} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
