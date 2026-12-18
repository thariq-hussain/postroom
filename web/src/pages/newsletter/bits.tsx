import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { PlugZap } from "lucide-react";
import { api, ApiError } from "../../api/client";
import { Callout, ErrorBox, cx } from "../../components/ui";

/** True when the server says Listmonk isn't connected (409 with notConnected). */
export function notConnected(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && typeof err.body === "object" && err.body !== null && (err.body as { notConnected?: unknown }).notConnected === true;
}

export function ListmonkError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (notConnected(error)) {
    return (
      <Callout tone="warn" icon={<PlugZap className="size-4" />} title="Listmonk isn't connected">
        Lists, subscribers and stats come from Listmonk. Connect it on{" "}
        <Link to="/accounts#account-listmonk" className="font-semibold text-accent underline underline-offset-2">
          Accounts
        </Link>{" "}
        and they show up here.
      </Callout>
    );
  }
  return <ErrorBox error={error} onRetry={onRetry} />;
}

export function useNlLists() {
  return useQuery({ queryKey: ["nl", "lists"], queryFn: api.nlLists, staleTime: 60_000, retry: (n, e) => !notConnected(e) && n < 1 });
}

export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "" : u.pathname;
  } catch {
    return "";
  }
}

/**
 * Plain bars drawn with divs so they follow the theme. Each value gets a bar; `label` is read by screen readers
 * and shown on hover.
 */
export function Bars({
  values,
  label,
  className,
  tone = "accent",
  height = 120,
}: {
  values: { key: string; value: number; label: string }[];
  label: string;
  className?: string;
  tone?: "accent" | "hi" | "ink";
  height?: number;
}) {
  const max = Math.max(1, ...values.map((v) => v.value));
  return (
    <figure className={cx("w-full", className)}>
      <div role="img" aria-label={label} className="flex items-end gap-[3px]" style={{ height }}>
        {values.map((v) => (
          <div key={v.key} title={v.label} className="flex h-full min-w-0 flex-1 items-end">
            <div
              className={cx("w-full rounded-t-[4px]", tone === "accent" ? "bg-accent" : tone === "hi" ? "bg-hi" : "bg-ink", v.value === 0 && "opacity-25")}
              style={{ height: `${Math.max(v.value === 0 ? 2 : 4, (v.value / max) * 100)}%` }}
            />
          </div>
        ))}
      </div>
    </figure>
  );
}
