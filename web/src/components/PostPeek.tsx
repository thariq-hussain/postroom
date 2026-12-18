/** A post in the detail pane (Fold inner screen): status, title and the platform previews, with a way into the workspace. */
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, MessageSquare } from "lucide-react";
import { api } from "../api/client";
import { ErrorBox, Spinner, StatusChip, condensed } from "./ui";
import { CAPS } from "./motion/IKit";
import { PlatformCarousel } from "./motion/PlatformCarousel";
import { buildPreviewItems } from "./motion/HPlatformPreviews";
import { usePreviewIdentity } from "../lib/preview-identity";
import { fmtRelative } from "../lib/format";

export function PostPeek({ postId, footer }: { postId: number; footer?: React.ReactNode }) {
  const reduce = useReducedMotion();
  const post = useQuery({ queryKey: ["post", postId], queryFn: () => api.post(postId) });
  const { who, settings } = usePreviewIdentity();
  const [slide, setSlide] = useState(0);
  const items = useMemo(
    () => (post.data ? buildPreviewItems(post.data, who, { newsletter: settings?.newsletter.enabled !== false }) : []),
    [post.data, who, settings?.newsletter.enabled],
  );

  if (post.isPending) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (post.isError) return <ErrorBox error={post.error} onRetry={() => post.refetch()} />;
  const p = post.data;
  return (
    <motion.article
      key={postId}
      initial={reduce ? { opacity: 0 } : { opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 26 }}
      aria-label={p.title || `Post ${p.id}`}
    >
      <div className="flex flex-wrap items-center gap-2 border-t-2 border-ink pt-2.5">
        <StatusChip status={p.status} />
        <span className={CAPS}>
          Post {p.id} · {fmtRelative(p.updatedAt)}
        </span>
      </div>
      <h2 className="mt-2 font-display text-[30px] font-black leading-[0.92] tracking-[-0.03em] text-ink" style={condensed}>
        {p.title || p.seed || `Post ${p.id}`}
      </h2>
      {p.angle && <p className="mt-2 text-[13.5px] leading-snug text-ink-2">{p.angle}</p>}
      <div className="mt-4">
        {items.length > 0 ? (
          <div className="rounded-[28px] bg-bg-2 px-2 pb-3 pt-3">
            <PlatformCarousel items={items} index={Math.min(slide, items.length - 1)} onIndexChange={setSlide} />
          </div>
        ) : (
          <p className="flex items-center gap-2 rounded-[28px] border border-dashed border-line-strong px-5 py-8 text-[13.5px] text-muted">
            <MessageSquare className="size-4" /> Previews appear here after the article is drafted.
          </p>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {footer}
        <Link
          to={`/posts/${p.id}`}
          className="inline-flex h-10 items-center gap-1.5 rounded-full bg-accent px-4 text-[13.5px] font-semibold text-accent-ink transition-colors hover:bg-accent-deep"
        >
          {p.status === "in_review" ? "Review and approve" : "Open the post"} <ArrowRight className="size-4" />
        </Link>
      </div>
    </motion.article>
  );
}
