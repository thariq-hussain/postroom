import { Link } from "react-router";
import { RotateCcw, Wallet } from "lucide-react";
import { api } from "../api/client";
import { useAction } from "../lib/hooks";
import { Button } from "./ui";

/** The error without its "research:" style step prefix, in plain words. */
export function stopReason(error: string | null | undefined): string {
  const text = (error ?? "").replace(/^(research|draft|images|review)\s*:\s*/i, "").trim();
  if (!text) return "It stopped before it finished.";
  if (/^(daily|monthly) AI budget reached$/i.test(text)) return `The ${text.split(" ")[0]!.toLowerCase()} AI budget ran out. Raise it in Settings, then try again.`;
  return text;
}

export function isBudgetStop(error: string | null | undefined): boolean {
  return /budget/i.test(error ?? "");
}

/** Try again plus, for a budget stop, a way to the budget. Used on Today, Posts and the post page. */
export function StoppedActions({ postId, error, size = "sm" }: { postId: number; error: string | null | undefined; size?: "sm" | "md" }) {
  const retry = useAction(() => api.retryPost(postId), {
    success: (r) => r.message || "Starting it again.",
    invalidate: [["dashboard"], ["post", postId], ["posts"]],
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="primary" size={size} icon={<RotateCcw className="size-3.5" />} loading={retry.isPending} onClick={() => retry.mutate(undefined)}>
        Try again
      </Button>
      {isBudgetStop(error) && (
        <Link
          to="/settings#settings-budgets"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-[13px] font-semibold text-ink transition hover:border-ink"
        >
          <Wallet className="size-3.5" /> Budget
        </Link>
      )}
    </div>
  );
}
