/** Shown where posts get approved or scheduled while Postroom is paused, so a waiting post isn't a mystery. */
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CirclePause } from "lucide-react";
import { api } from "../api/client";
import { Callout } from "./ui";

export function PausedNote({ className }: { className?: string }) {
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard, staleTime: 30_000 });
  if (!dash.data?.health.paused) return null;
  return (
    <Callout tone="warn" icon={<CirclePause className="size-4" />} title="Postroom is paused" className={className}>
      Scheduled posts wait, moving back an hour at a time, until you resume.{" "}
      <Link to="/settings" className="font-semibold text-accent hover:underline">
        Resume in Settings
      </Link>
    </Callout>
  );
}
