/** Who the post previews are drawn as: the profile from Settings, and each social account as signed in. */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { PublicAccount, Settings } from "../api/types";
import type { AccountIdentity, PreviewIdentity, SocialPlatform } from "../components/motion/HPlatformPreviews";

const SOCIAL: SocialPlatform[] = ["x", "linkedin", "threads", "instagram"];

function firstSentence(s: string): string {
  const m = s.match(/^.*?[.!?](\s|$)/);
  return (m ? m[0] : s).trim();
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** The saved profile picture, served by this app under /media (needs the session), with its refresh time to bust the cache. */
function avatarUrl(a: PublicAccount): string | undefined {
  const p = text(a.meta.avatar);
  if (!/^avatars\/[a-z_]+\.(png|jpe?g|webp|gif)$/.test(p)) return undefined;
  const v = text(a.meta.profileAt);
  return `/media/${p}${v ? `?v=${encodeURIComponent(v)}` : ""}`;
}

export function accountIdentity(a: PublicAccount | undefined): AccountIdentity {
  if (!a?.connected) return { connected: false, name: "", handle: "" };
  const handle = text(a.meta.username) || (a.displayName.startsWith("@") ? a.displayName.slice(1) : "");
  // LinkedIn has no handle; its display name is the person's name.
  const name = text(a.meta.profileName) || (a.kind === "linkedin" ? a.displayName : "");
  return { connected: true, name, handle, avatar: avatarUrl(a) };
}

export function previewIdentity(s: Settings | undefined, accounts?: PublicAccount[]): PreviewIdentity {
  const name = s?.profile.name || "You";
  return {
    name,
    headline: firstSentence(s?.profile.oneLiner || "Writes about what they build."),
    handle: name.toLowerCase().replace(/[^a-z0-9]+/g, ""),
    siteUrl: s?.blog.siteUrl || "https://example.com",
    newsletterName: s?.newsletter.name || "The newsletter",
    newsletterFrom: s?.newsletter.fromEmail || "newsletter@example.com",
    ...(accounts ? { accounts: Object.fromEntries(SOCIAL.map((k) => [k, accountIdentity(accounts.find((a) => a.kind === k))])) } : {}),
  };
}

/** Settings plus the accounts list, shared by every screen that draws previews. */
export function usePreviewIdentity(): { who: PreviewIdentity; settings: Settings | undefined } {
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: api.accounts, staleTime: 60_000 });
  const who = useMemo(() => previewIdentity(settings.data, accounts.data), [settings.data, accounts.data]);
  return { who, settings: settings.data };
}
