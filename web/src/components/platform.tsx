import { cx } from "./ui";
import { platformLabel } from "../lib/format";

import { ChartColumn, Mail, PenLine } from "lucide-react";
import { BRAND_PATHS, type BrandId } from "./brand-paths";

/** The real logo for each social platform; the blog and newsletter are Postroom's own, so they get plain icons. */
export function BrandIcon({ id, className }: { id: string; className?: string }) {
  if (id in BRAND_PATHS) {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className={className ?? "size-[62%]"} fill="currentColor">
        <path d={BRAND_PATHS[id as BrandId]} />
      </svg>
    );
  }
  if (id === "google_analytics") return <ChartColumn aria-hidden="true" className={className ?? "size-[62%]"} strokeWidth={2.2} />;
  if (id === "newsletter") return <Mail aria-hidden="true" className={className ?? "size-[62%]"} strokeWidth={2.2} />;
  return <PenLine aria-hidden="true" className={className ?? "size-[62%]"} strokeWidth={2.2} />;
}

/** Each platform's plate in its own brand colour, so it is recognisable at a glance. */
const PLATE: Record<string, string> = {
  blog: "bg-ink text-bg border-ink",
  linkedin: "bg-[#0A66C2] text-white border-[#0A66C2]",
  x: "bg-black text-white border-black dark:bg-white dark:text-black dark:border-white",
  threads: "bg-black text-white border-black dark:bg-white dark:text-black dark:border-white",
  instagram: "text-white border-transparent bg-[radial-gradient(circle_at_30%_107%,#fdf497_0%,#fdf497_5%,#fd5949_45%,#d6249f_60%,#285AEB_90%)]",
  newsletter: "bg-bg-2 text-ink border-line-strong",
};

/** Small square mark for a platform, with its real logo. */
export function PlatformMark({ platform, className }: { platform: string; className?: string }) {
  return (
    <span
      title={platformLabel(platform)}
      role="img"
      aria-label={platformLabel(platform)}
      className={cx(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-[7px] border leading-none",
        PLATE[platform] ?? "border-line-strong bg-bg-2 text-ink-2",
        className,
      )}
    >
      <BrandIcon id={platform} />
    </span>
  );
}

export function PlatformPill({ platform }: { platform: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-2">
      <PlatformMark platform={platform} className="size-5 text-[9.5px]" />
      {platformLabel(platform)}
    </span>
  );
}
