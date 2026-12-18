import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Settings2, ShieldCheck } from "lucide-react";
import { api, isDemo } from "../api/client";
import type { OAuthInfo, OAuthPlatform } from "../api/types";
import { Button, Input, Label, cx } from "../components/ui";
import { BottomSheet } from "../components/motion/BottomSheet";
import { BrandIcon } from "../components/platform";
import { useToast } from "../components/toast";
import { useAction } from "../lib/hooks";
import { buzz } from "../lib/haptics";

type SetupGuide = {
  /** Where the user creates the developer app. */
  console: { label: string; url: string };
  steps: string[];
  idLabel: string;
  secretLabel: string;
  /** X can run without a secret (public client). */
  secretOptional?: boolean;
  /** One line on what to know before relying on it. */
  note: string;
};

const NAME: Record<OAuthPlatform, string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", threads: "Threads", google_analytics: "Google" };

export const SETUP: Record<OAuthPlatform, SetupGuide> = {
  linkedin: {
    console: { label: "LinkedIn Developers", url: "https://www.linkedin.com/developers/apps" },
    steps: [
      "Tap Create app. LinkedIn asks for a company Page; any Page you manage works, and nothing is posted there.",
      "Open Products and add Sign In with LinkedIn using OpenID Connect and Share on LinkedIn. Both are instant.",
      "Open Auth and add the redirect URL below under Authorized redirect URLs for your app.",
      "Copy the Client ID and the Primary Client Secret from Auth into the fields below.",
    ],
    idLabel: "Client ID",
    secretLabel: "Client secret",
    note: "LinkedIn asks personal apps to sign in again every 60 days. Postroom reminds you a week before, and it is one tap.",
  },
  x: {
    console: { label: "X Developer Console", url: "https://console.x.com" },
    steps: [
      "Create an app (a project is made with it if you have none).",
      "In User authentication settings, turn on OAuth 2.0. Pick Web App, and Read and write permissions.",
      "Add the redirect URL below as the Callback URI. Your site works as the Website URL.",
      "Copy the OAuth 2.0 Client ID and Client Secret into the fields below.",
    ],
    idLabel: "OAuth 2.0 Client ID",
    secretLabel: "Client secret",
    secretOptional: true,
    note: "X charges every post to prepaid credits: $0.015 a post, or $0.20 when it has a link. You can set a spending limit in the console.",
  },
  instagram: {
    console: { label: "Meta for Developers", url: "https://developers.facebook.com/apps" },
    steps: [
      "Make sure your Instagram is a Business or Creator account (Instagram app, Settings, Account type and tools).",
      "Create an app and pick the use case for managing messages and content on Instagram.",
      "Under API setup with Instagram login, open Business login settings and add the redirect URL below.",
      "Add your Instagram account as an Instagram tester under App roles, then accept the invite in Instagram under Settings, Apps and websites.",
      "Copy the Instagram app ID and Instagram app secret (not the Meta app ID) into the fields below.",
    ],
    idLabel: "Instagram app ID",
    secretLabel: "Instagram app secret",
    note: "The app can stay in development mode: testers can sign in, and you are the only one who needs to. The sign-in renews itself every 50 days.",
  },
  threads: {
    console: { label: "Meta for Developers", url: "https://developers.facebook.com/apps" },
    steps: [
      "Create an app with the Access the Threads API use case, or add that use case to your Instagram app if Meta offers it.",
      "In the use case's settings, add the redirect URL below as the Redirect callback URL.",
      "Add your Threads account as a Threads tester under App roles, then accept the invite in Threads under Settings, Account, Website permissions.",
      "Copy the Threads app ID and Threads app secret into the fields below.",
    ],
    idLabel: "Threads app ID",
    secretLabel: "Threads app secret",
    note: "Like Instagram, development mode is enough for your own account. The sign-in renews itself every 50 days.",
  },
  google_analytics: {
    console: { label: "Google Cloud console", url: "https://console.cloud.google.com/apis/credentials" },
    steps: [
      "Pick or create a project (the one with your Search Console key works). Under APIs and services, Library, turn on the Google Analytics Data API and the Google Analytics Admin API.",
      "Open the OAuth consent screen (Google Auth Platform). Choose External, add your own Google account as a test user, then set the publishing status to In production so the sign-in doesn't lapse after 7 days.",
      "Under Credentials, Create credentials, OAuth client ID, pick Web application and add the redirect URL below under Authorized redirect URIs.",
      "Copy the Client ID and Client secret into the fields below.",
    ],
    idLabel: "Client ID",
    secretLabel: "Client secret",
    note: "Read only: Postroom can see your Analytics numbers and can't change anything. Google warns that the app isn't verified; that's expected for your own app, so tap Advanced and continue.",
  },
};

/** The brand colours for each sign-in button. */
const BUTTON: Record<OAuthPlatform, string> = {
  linkedin: "bg-[#0A66C2] text-white hover:brightness-110",
  x: "bg-black text-white hover:bg-black/85 dark:bg-white dark:text-black dark:hover:bg-white/85",
  threads: "bg-black text-white hover:bg-black/85 dark:bg-white dark:text-black dark:hover:bg-white/85",
  instagram: "text-white hover:brightness-110 bg-[linear-gradient(100deg,#feda75_0%,#fa7e1e_22%,#d62976_50%,#962fbf_75%,#4f5bd5_100%)]",
  google_analytics: "border border-line-strong bg-white text-[#1f1f1f] hover:bg-[#f2f2f2]",
};

export function useOAuthInfo() {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return useQuery<OAuthInfo>({ queryKey: ["oauth-info", origin], queryFn: () => api.oauthInfo(origin), staleTime: 60_000 });
}

/** The one big button. It is a plain link: the platform's page needs a full visit, and it brings you back here. */
export function SignInButton({ platform, again }: { platform: OAuthPlatform; again?: boolean }) {
  const [going, setGoing] = useState(false);
  const toast = useToast();
  return (
    <a
      href={api.oauthStartUrl(platform)}
      onClick={(e) => {
        buzz(10);
        if (isDemo()) {
          e.preventDefault();
          toast.info(`The demo can't sign in. On your server this opens ${NAME[platform]}'s own sign-in page.`);
          return;
        }
        setGoing(true);
      }}
      className={cx(
        "flex h-12 w-full select-none items-center justify-center gap-2.5 rounded-full px-5 text-[14.5px] font-semibold transition active:scale-[0.98]",
        again ? "border border-line-strong bg-panel text-ink hover:border-ink" : BUTTON[platform],
        going && "pointer-events-none opacity-70",
      )}
    >
      <BrandIcon id={platform} className="size-[18px]" />
      {going ? `Opening ${NAME[platform]}...` : again ? `Sign in to ${NAME[platform]} again` : `Sign in with ${NAME[platform]}`}
    </a>
  );
}

function CopyLine({ value }: { value: string }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-2xl border border-line-strong bg-panel py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 break-all font-mono text-[12px] leading-snug text-ink">{value}</code>
      <Button
        size="sm"
        variant={copied ? "ink" : "subtle"}
        icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            buzz(8);
            setTimeout(() => setCopied(false), 1800);
          } catch {
            toast.info("Copy did not work here. Press and hold the address to copy it.");
          }
        }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

/** The one-time developer app setup for a platform: steps, the redirect URL to register, and its id and secret. */
export function SetupSheet({ platform, info, open, onClose }: { platform: OAuthPlatform; info?: OAuthInfo; open: boolean; onClose: () => void }) {
  const g = SETUP[platform];
  const row = info?.platforms.find((p) => p.platform === platform);
  const ready = row?.ready ?? false;
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  useEffect(() => {
    if (!open) {
      setClientId("");
      setClientSecret("");
    }
  }, [open]);
  const save = useAction(() => api.saveOAuthApp(platform, { clientId, clientSecret, origin: window.location.origin }), {
    success: `${NAME[platform]} app saved. Now tap Sign in with ${NAME[platform]}.`,
    invalidate: [["oauth-info"]],
    onSuccess: () => {
      buzz([8, 30, 12]);
      onClose();
    },
  });
  const remove = useAction(() => api.deleteOAuthApp(platform), {
    success: `${NAME[platform]} app removed from Postroom. Your sign-in stays until you disconnect it.`,
    invalidate: [["oauth-info"]],
    onSuccess: onClose,
  });
  const needsSecret = !ready && !g.secretOptional;
  const canSave = ready ? Boolean(clientId.trim() || clientSecret.trim()) : Boolean(clientId.trim()) && (!needsSecret || Boolean(clientSecret.trim()));
  const blocked = Boolean(info?.baseProblem) && !row?.redirectUri;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={ready ? `${NAME[platform]} developer app` : `Set up ${NAME[platform]} once`}
      footer={
        <>
          {ready && (
            <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)} className="mr-auto">
              Remove app
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" disabled={!canSave || blocked} loading={save.isPending} icon={<ShieldCheck className="size-3.5" />} onClick={() => save.mutate(undefined)}>
            {ready ? "Save changes" : "Save app"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-[13.5px] leading-relaxed text-ink-2">
        <p>
          {NAME[platform]} only lets apps post for you through a developer app you own. You make it once, in about five minutes, and after that connecting is a single{" "}
          <span className="font-semibold text-ink">Sign in with {NAME[platform]}</span> tap.
        </p>
        <a
          href={g.console.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
        >
          Open {g.console.label} <ExternalLink className="size-3.5" />
        </a>
        <ol className="space-y-2.5">
          {g.steps.map((s, i) => (
            <li key={i} className="flex gap-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-[12px] font-bold text-bg">{i + 1}</span>
              <span className="pt-0.5">{s}</span>
            </li>
          ))}
        </ol>
        <div>
          <Label>Redirect URL</Label>
          {row?.redirectUri ? (
            <CopyLine value={row.redirectUri} />
          ) : (
            <p className="rounded-2xl bg-warn/10 px-3 py-2 text-[12.5px] font-medium text-warn">{info?.baseProblem || "Loading..."}</p>
          )}
        </div>
        <form
          className="space-y-3"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave && !blocked) save.mutate(undefined);
          }}
        >
          {ready && <p className="text-[12px] text-muted">Saved and hidden. Fill in only what you want to replace.</p>}
          <div>
            <Label htmlFor={`${platform}-app-id`}>{g.idLabel}</Label>
            <Input
              id={`${platform}-app-id`}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              placeholder={ready ? "Saved (hidden)" : ""}
              className="font-mono text-[13px]"
            />
          </div>
          <div>
            <Label htmlFor={`${platform}-app-secret`} hint={g.secretOptional ? "optional, write-only" : "write-only"}>
              {g.secretLabel}
            </Label>
            <Input
              id={`${platform}-app-secret`}
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              spellCheck={false}
              autoComplete="new-password"
              placeholder={ready ? "Saved (hidden)" : g.secretOptional ? "Leave blank for a public client" : ""}
              className="font-mono text-[13px]"
            />
          </div>
          <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
        </form>
        <p className="rounded-2xl bg-panel-2 px-3 py-2.5 text-[12.5px]">{g.note}</p>
      </div>
    </BottomSheet>
  );
}

/** The sign-in area of a platform card: the button when the app is saved, a setup prompt when it is not. */
export function SignInPanel({ platform, info, connected }: { platform: OAuthPlatform; info?: OAuthInfo; connected: boolean }) {
  const [setupOpen, setSetupOpen] = useState(false);
  const row = info?.platforms.find((p) => p.platform === platform);
  const ready = row?.ready ?? false;
  return (
    <div className="space-y-2">
      {ready ? (
        <>
          <SignInButton platform={platform} again={connected} />
          <button
            type="button"
            onClick={() => setSetupOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 text-[12px] font-medium text-muted hover:text-ink"
          >
            <Settings2 className="size-3.5" /> Developer app settings
          </button>
        </>
      ) : (
        <div className="rounded-2xl border border-dashed border-line-strong bg-panel-2 p-3.5">
          <div className="text-[13px] font-semibold text-ink">One-time setup, then one tap</div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
            Create your own {NAME[platform]} developer app ({SETUP[platform].steps.length} short steps). After that this card shows a Sign in with {NAME[platform]} button.
          </p>
          <Button size="sm" variant="ink" className="mt-2.5" icon={<Settings2 className="size-3.5" />} onClick={() => setSetupOpen(true)}>
            Set up {NAME[platform]}
          </Button>
        </div>
      )}
      <SetupSheet platform={platform} info={info} open={setupOpen} onClose={() => setSetupOpen(false)} />
    </div>
  );
}

/** Reads ?connected= or ?oauth_error= after a platform sends the browser back, once, then tidies the address. */
export function useOAuthReturn(): { kind: "ok" | "error"; platform: string; text: string } | null {
  const [result] = useState(() => {
    if (typeof window === "undefined") return null;
    const q = new URLSearchParams(window.location.search);
    const connected = q.get("connected");
    const failed = q.get("oauth_error");
    if (connected && connected in NAME) {
      const who = q.get("who");
      return { kind: "ok" as const, platform: connected, text: `${NAME[connected as OAuthPlatform]} is connected${who ? ` as ${who}` : ""}. Test it any time.` };
    }
    if (failed && failed in NAME) {
      return { kind: "error" as const, platform: failed, text: q.get("reason") || `${NAME[failed as OAuthPlatform]} did not finish signing in.` };
    }
    return null;
  });
  useEffect(() => {
    if (!result) return;
    const url = new URL(window.location.href);
    for (const k of ["connected", "who", "oauth_error", "reason"]) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [result]);
  return result;
}
