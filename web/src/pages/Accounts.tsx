import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CircleCheck, FileKey, KeyRound, PlugZap, RefreshCw, ShieldCheck, Unplug } from "lucide-react";
import { api } from "../api/client";
import { OAUTH_PLATFORMS, type AccountKind, type OAuthInfo, type OAuthPlatform, type Platform, type PublicAccount, type Settings } from "../api/types";
import { SignInPanel, useOAuthInfo, useOAuthReturn } from "./AccountsSignIn";
import { Button, Callout, ErrorBox, Input, Label, Loading, PageHeader, cx } from "../components/ui";
import { BottomSheet } from "../components/motion/BottomSheet";
import { CountUp } from "../components/motion/CountUp";
import { CAPS, DISPLAY, ISwitch, SOFT, SectionHead, Stamp, wdth } from "../components/motion/IKit";
import { useAction, useHashScroll } from "../lib/hooks";
import { buzz } from "../lib/haptics";
import { fmtDate, fmtRelative, platformLabel } from "../lib/format";
import { PlatformMark } from "../components/platform";

type FieldSpec = {
  key: string;
  label: string;
  /** secret: encrypted, write-only. meta: plain setting (ids, urls). both: sent in both. */
  target: "secret" | "meta" | "both";
  placeholder?: string;
  optional?: boolean;
  /** Picked from a file (a key file), never shown on screen. */
  file?: boolean;
};

type AccountGroup = "AI and research" | "Sources" | "Publishing" | "Website";
type AccountSpec = { kind: AccountKind; name: string; group: AccountGroup; purpose: string; where: string; fields: FieldSpec[] };

export const ACCOUNT_SPECS: AccountSpec[] = [
  {
    kind: "anthropic",
    name: "Anthropic",
    group: "AI and research",
    purpose: "Claude writes the drafts, runs the critic and scores stories.",
    where: "console.anthropic.com, then Settings and API keys.",
    fields: [{ key: "apiKey", label: "API key", target: "secret", placeholder: "sk-ant-..." }],
  },
  {
    kind: "openai",
    name: "OpenAI",
    group: "AI and research",
    purpose: "Optional. Can do embeddings if Ollama is off, or images if you pick it in Settings.",
    where: "platform.openai.com, then API keys.",
    fields: [{ key: "apiKey", label: "API key", target: "secret", placeholder: "sk-..." }],
  },
  {
    kind: "gemini",
    name: "Google Gemini",
    group: "AI and research",
    purpose: "Makes the background images with Nano Banana 3.",
    where: "aistudio.google.com, then Get API key.",
    fields: [{ key: "apiKey", label: "API key", target: "secret" }],
  },
  {
    kind: "perplexity",
    name: "Perplexity",
    group: "AI and research",
    purpose: "Optional web research for picked stories.",
    where: "perplexity.ai, then Settings and API.",
    fields: [{ key: "apiKey", label: "API key", target: "secret", placeholder: "pplx-..." }],
  },
  {
    kind: "newsapi",
    name: "NewsAPI",
    group: "Sources",
    purpose: "Powers NewsAPI search sources.",
    where: "newsapi.org, then Account. Use a key made just for Postroom.",
    fields: [{ key: "apiKey", label: "API key", target: "secret" }],
  },
  {
    kind: "reddit",
    name: "Reddit",
    group: "Sources",
    purpose: "Optional. Higher rate limits for subreddit sources.",
    where: "reddit.com/prefs/apps, create a script app.",
    fields: [
      { key: "clientId", label: "Client id", target: "secret" },
      { key: "clientSecret", label: "Client secret", target: "secret" },
    ],
  },
  {
    kind: "github",
    name: "GitHub (blog)",
    group: "Publishing",
    purpose: "Commits each article and its images to your blog repo.",
    where: "GitHub, Settings, Developer settings, fine-grained token with Contents read and write on the blog repo only.",
    fields: [{ key: "token", label: "Token", target: "secret", placeholder: "github_pat_..." }],
  },
  {
    kind: "linkedin",
    name: "LinkedIn",
    group: "Publishing",
    purpose: "Posts to your profile and adds the first comment with the link. Tokens last about 60 days.",
    where: "Your LinkedIn developer app with the w_member_social scope.",
    fields: [
      { key: "accessToken", label: "Access token", target: "secret" },
      { key: "personUrn", label: "Person URN", target: "meta", placeholder: "urn:li:person:..." },
    ],
  },
  {
    kind: "x",
    name: "X",
    group: "Publishing",
    purpose: "Posts and threads. The token refreshes itself with the refresh token.",
    where: "Your X developer app, OAuth 2.0 user tokens with tweet.write and offline.access.",
    fields: [
      { key: "accessToken", label: "Access token", target: "secret" },
      { key: "refreshToken", label: "Refresh token", target: "secret" },
      { key: "clientId", label: "Client id", target: "secret" },
      { key: "clientSecret", label: "Client secret", target: "secret", optional: true, placeholder: "Only for confidential apps" },
    ],
  },
  {
    kind: "threads",
    name: "Threads",
    group: "Publishing",
    purpose: "Posts to Threads. The long-lived token is refreshed before day 50.",
    where: "Your Meta app, Threads API, long-lived user token.",
    fields: [
      { key: "accessToken", label: "Long-lived token", target: "secret" },
      { key: "userId", label: "Threads user id", target: "meta" },
    ],
  },
  {
    kind: "instagram",
    name: "Instagram",
    group: "Publishing",
    purpose: "Posts the caption and carousel. Needs a Business or Creator account.",
    where: "Your Meta app, Instagram Graph API token for the linked account. Use a token made just for Postroom.",
    fields: [
      { key: "accessToken", label: "Access token", target: "secret" },
      { key: "igUserId", label: "Instagram user id", target: "meta" },
      { key: "apiHost", label: "API host", target: "meta", optional: true, placeholder: "graph.instagram.com" },
    ],
  },
  {
    kind: "listmonk",
    name: "Listmonk",
    group: "Publishing",
    purpose: "Sends the weekly newsletter as a Listmonk campaign.",
    where: "Your Listmonk server, Admin, Users, an API user and its token.",
    fields: [
      { key: "url", label: "Server URL", target: "both", placeholder: "https://lists.example.com" },
      { key: "username", label: "API user", target: "both" },
      { key: "token", label: "API token", target: "secret" },
    ],
  },
  {
    kind: "brevo",
    name: "Brevo",
    group: "Publishing",
    purpose: "Delivery, opens, clicks and bounces for newsletters that Listmonk sends through Brevo. Read only.",
    where: "Brevo, Settings, SMTP & API, API keys, Generate a new API key. If Authorized IPs is on, add your server's address.",
    fields: [{ key: "apiKey", label: "API key", target: "secret", placeholder: "xkeysib-..." }],
  },
  {
    kind: "search_console",
    name: "Search Console",
    group: "Website",
    purpose: "What people search to find your site, how often you show up, and what they click. Read only.",
    where:
      "Google Cloud console: create a service account, then Keys, Add key, JSON. Then in Search Console, Settings, Users and permissions, add that service account's email with Restricted access.",
    fields: [
      { key: "serviceAccountJson", label: "Key file (.json)", target: "secret", file: true },
      { key: "siteUrl", label: "Site", target: "meta", optional: true, placeholder: "sc-domain:example.com (Test fills it in)" },
    ],
  },
  {
    kind: "google_analytics",
    name: "Google Analytics",
    group: "Website",
    purpose: "Views, visitors and reading time for each article, from your site's GA4. Read only.",
    where:
      "Tap Sign in with Google. If your Google account can see more than one Analytics property, enter your site's property id (GA4 Admin, Property details).",
    fields: [{ key: "propertyId", label: "Property id", target: "meta", optional: true, placeholder: "Filled in after you sign in" }],
  },
  {
    kind: "cloudflare",
    name: "Cloudflare",
    group: "Website",
    purpose: "Visitors and page views for your site each day, straight from Cloudflare. Read only.",
    where: "Cloudflare dashboard, My Profile, API Tokens, Create Token, Custom token with Zone, Analytics, Read (add Zone, Zone, Read to use the domain name), for your site's zone only.",
    fields: [
      { key: "apiToken", label: "API token", target: "secret" },
      { key: "zoneId", label: "Zone id or domain", target: "meta", placeholder: "example.com" },
    ],
  },
  {
    kind: "vercel",
    name: "Vercel",
    group: "Website",
    purpose: "Page views from Vercel Web Analytics for your Vercel projects. Read only. Analytics must be on in each project's Analytics tab.",
    where: "vercel.com, Account Settings, Tokens, scoped to your team. The team id is in Team Settings.",
    fields: [
      { key: "token", label: "Token", target: "secret" },
      { key: "teamId", label: "Team id", target: "meta", optional: true, placeholder: "team_..." },
      { key: "projectIds", label: "Projects", target: "meta", optional: true, placeholder: "Leave blank for all, or names with commas" },
    ],
  },
];

/** Picks a JSON key file. The key goes into the form only; the screen shows the account email, never the key. */
function KeyFileField({ id, label, connected, loaded, onLoad }: { id: string; label: string; connected: boolean; loaded: boolean; onLoad: (text: string) => void }) {
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div>
      <Label htmlFor={id} hint="write-only">
        {label}
      </Label>
      <label
        htmlFor={id}
        className={cx(
          "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-[13px] font-medium transition-colors",
          loaded ? "border-ink bg-panel text-ink" : "border-dashed border-line-strong bg-panel text-ink-2 hover:border-ink",
        )}
      >
        <FileKey className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{loaded && note?.ok ? note.text : connected ? "Saved (hidden). Pick a new file to replace it." : "Choose the key file"}</span>
      </label>
      <input
        id={id}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          if (file.size > 20_000) {
            setNote({ ok: false, text: "That file is too big to be a key file." });
            return;
          }
          const text = await file.text();
          try {
            const j = JSON.parse(text) as { client_email?: unknown; private_key?: unknown };
            if (typeof j.client_email !== "string" || typeof j.private_key !== "string") throw new Error("no key");
            setNote({ ok: true, text: `Key for ${j.client_email}` });
            onLoad(text);
          } catch {
            setNote({ ok: false, text: "This is not a service account key file. Download the JSON key again." });
          }
        }}
      />
      {note && !note.ok && <p className="mt-1.5 text-[12px] font-medium text-danger">{note.text}</p>}
    </div>
  );
}

function daysUntil(d: string | null): number | null {
  if (!d) return null;
  return Math.round((new Date(d).getTime() - Date.now()) / 86_400_000);
}

/** "in 3 days", "in 5 hours", "in 20 minutes", or "now": never "in 0 days". */
export function timeLeft(d: string | null, now = Date.now()): string | null {
  if (!d) return null;
  const ms = new Date(d).getTime() - now;
  if (ms <= 0) return null;
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) return `in ${days} ${days === 1 ? "day" : "days"}`;
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const mins = Math.max(1, Math.floor(ms / 60_000));
  return `in ${mins} ${mins === 1 ? "minute" : "minutes"}`;
}

/** The publishing platform an account feeds, if any. */
const PLATFORM_OF: Partial<Record<AccountKind, Platform>> = { github: "blog", linkedin: "linkedin", x: "x", threads: "threads", instagram: "instagram" };

type StateLook = { band: string; card: string; label: string };

function lookFor(status: PublicAccount["status"], left: string | null): StateLook {
  switch (status) {
    case "ok":
      return { band: "bg-ink text-bg", card: "border-ink", label: "Connected" };
    case "expiring":
      return { band: "bg-hi text-hi-ink", card: "border-ink", label: left ? `Expires ${left}` : "Expiring soon" };
    case "expired":
      return { band: "bg-danger text-accent-ink", card: "border-danger", label: "Expired" };
    case "error":
      return { band: "bg-danger text-accent-ink", card: "border-danger", label: "Needs a new key" };
    default:
      return { band: "bg-panel-3 text-muted", card: "border-dashed border-line-strong", label: "Not connected" };
  }
}

/** On or off for drafting, and whether it posts for real. Live is changed in Settings, behind its typed confirmation. */
function PlatformSwitches({ platform, settings, killSwitch }: { platform: Platform; settings: Settings["platforms"]; killSwitch: boolean }) {
  const on = settings.enabled[platform] ?? false;
  const live = settings.live[platform] ?? false;
  const save = useAction((v: boolean) => api.putSetting("platforms", { ...settings, enabled: { ...settings.enabled, [platform]: v }, killSwitch }), {
    success: (_r, v) => (v ? `${platformLabel(platform)} is on. New posts get a ${platformLabel(platform)} version.` : `${platformLabel(platform)} is off. Nothing is drafted or posted there.`),
    invalidate: [["settings"], ["dashboard"]],
    onSuccess: () => buzz(8),
  });
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl bg-panel-2 px-3 py-2.5">
      <div className="min-w-0">
        <div className="text-[13px] font-semibold text-ink">Use for {platformLabel(platform)}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[12px]">
          <span className={cx("size-1.5 rounded-full", !on ? "bg-line-strong" : live ? "bg-danger" : "bg-warn")} aria-hidden />
          <span className={cx(!on ? "text-muted" : live ? "font-semibold text-danger" : "text-ink-2")}>{!on ? "Off" : live ? "Live: posts for real" : "Dry run"}</span>
          {on && (
            <Link to="/settings" className="text-muted underline decoration-line-strong underline-offset-2 hover:text-ink">
              {live ? "change" : "go live"}
            </Link>
          )}
        </div>
      </div>
      <ISwitch checked={on} disabled={save.isPending} onChange={(v) => save.mutate(v)} ariaLabel={`${platformLabel(platform)} on`} />
    </div>
  );
}

const isOAuth = (k: AccountKind): k is OAuthPlatform => (OAUTH_PLATFORMS as readonly string[]).includes(k);

function AccountCard({
  spec,
  account,
  platforms,
  killSwitch,
  oauth,
  i,
}: {
  spec: AccountSpec;
  account?: PublicAccount;
  platforms?: Settings["platforms"];
  killSwitch: boolean;
  oauth?: OAuthInfo;
  i: number;
}) {
  const connected = account?.connected ?? false;
  const signIn = isOAuth(spec.kind) ? spec.kind : null;
  const reduce = useReducedMotion();
  // Platforms with a sign-in button keep the paste form folded away as the advanced route.
  const [open, setOpen] = useState(!connected && !signIn);
  const [values, setValues] = useState<Record<string, string>>({});
  const [checkResult, setCheckResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const save = useAction(
    () => {
      const secret: Record<string, string> = {};
      const meta: Record<string, unknown> = {};
      for (const f of spec.fields) {
        const v = (values[f.key] ?? "").trim();
        if (!v) continue;
        if (f.target !== "meta") secret[f.key] = v;
        if (f.target !== "secret") meta[f.key] = v;
      }
      return api.saveAccount(spec.kind, secret, Object.keys(meta).length ? meta : undefined);
    },
    {
      success: `${spec.name} saved. Keys are stored encrypted and never shown again.`,
      invalidate: [["accounts"]],
      onSuccess: () => {
        buzz([8, 30, 12]);
        setValues({});
        setOpen(false);
        setCheckResult(null);
      },
    },
  );
  const check = useAction(() => api.testAccount(spec.kind), {
    onSuccess: (r) => {
      setCheckResult(r);
      buzz(r.ok ? 8 : [10, 40, 10]);
    },
    invalidate: [["accounts"]],
  });
  const disconnect = useAction(() => api.deleteAccount(spec.kind), {
    success: `${spec.name} disconnected. Its keys were deleted.`,
    invalidate: [["accounts"]],
    onSuccess: () => {
      buzz(14);
      setConfirmDisconnect(false);
      setOpen(true);
      setCheckResult(null);
    },
  });

  // Secret fields must all be filled on first connect; when replacing, any filled field is enough.
  const requiredMissing = spec.fields.filter((f) => !f.optional && f.target !== "meta" && !(values[f.key] ?? "").trim());
  const anyFilled = spec.fields.some((f) => (values[f.key] ?? "").trim());
  const canSave = connected ? anyFilled : requiredMissing.length === 0;
  const days = daysUntil(account?.expiresAt ?? null);
  const status = account?.status ?? "unset";
  const renews = Boolean(account?.renews);
  const left = timeLeft(account?.expiresAt ?? null);
  // A token that renews itself (X) is connected whatever its short expiry says.
  const look = lookFor(renews && status === "expiring" ? "ok" : status, left);
  const metaShown = spec.fields.filter((f) => f.target !== "secret" && account?.meta?.[f.key]);
  const platform = PLATFORM_OF[spec.kind];

  return (
    <motion.article
      layout={!reduce}
      initial={{ opacity: 0, y: reduce ? 0 : 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...SOFT, delay: Math.min(i, 10) * 0.03 }}
      id={`account-${spec.kind}`}
      className={cx("flex scroll-mt-28 flex-col overflow-hidden rounded-[28px] border-2 bg-panel md:scroll-mt-6", look.card)}
    >
      <div className={cx("flex items-center justify-between gap-2 px-5 py-2 text-[11px] font-bold uppercase tracking-[0.14em]", look.band)}>
        <span className="flex items-center gap-1.5">
          {status === "ok" && <CircleCheck className="size-3.5" />}
          {look.label}
        </span>
        {connected && <span className="font-medium normal-case tracking-normal opacity-75">checked {fmtRelative(account?.lastCheckedAt)}</span>}
      </div>

      <div className="px-5 pb-1 pt-4">
        <h3 className={cx(DISPLAY, "flex items-center gap-2.5 text-[2.1rem] font-black uppercase", connected ? "text-ink" : "text-muted")} style={wdth(70)}>
          {platform && platform !== "blog" && <PlatformMark platform={platform} className="size-8 rounded-[9px]" />}
          {spec.name}
        </h3>
        {account?.displayName && <div className="mt-1 text-[13px] font-medium text-ink-2">{account.displayName}</div>}
      </div>

      <div className="flex-1 space-y-3 px-5 py-3 text-[13px]">
        <p className="leading-relaxed text-ink-2">{spec.purpose}</p>
        {!signIn && <p className="text-[12.5px] leading-relaxed text-muted">Where to get it: {spec.where}</p>}
        {signIn && <SignInPanel platform={signIn} info={oauth} connected={connected && (status === "ok" || (renews && status === "expiring"))} />}
        {spec.kind === "x" && connected && !renews && (
          <p className="rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-[12.5px] leading-relaxed text-ink-2">
            This X login can't renew itself, so it stops working when it expires. Sign in with X once and it stays signed in.
          </p>
        )}
        {connected && (account?.expiresAt || metaShown.length > 0) && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-3 text-[12.5px]">
            {account?.expiresAt && renews && (
              <>
                <dt className="text-muted">Stays signed in</dt>
                <dd className="text-ink-2">Renews itself every 2 hours, nothing to do</dd>
              </>
            )}
            {account?.expiresAt && !renews && (
              <>
                <dt className="text-muted">Expires</dt>
                <dd className={cx(days !== null && days <= 7 ? "font-semibold text-warn" : "text-ink-2")}>
                  {fmtDate(account.expiresAt)} {left ? `(${left})` : "(expired)"}
                </dd>
              </>
            )}
            {metaShown.map((f) => (
              <span key={f.key} className="contents">
                <dt className="text-muted">{f.label}</dt>
                <dd className="truncate font-mono text-ink-2">{String(account?.meta[f.key])}</dd>
              </span>
            ))}
          </dl>
        )}
        {account?.lastError && <p className="rounded-xl bg-danger/10 px-3 py-2 text-[12.5px] text-danger">{account.lastError}</p>}
        <AnimatePresence initial={false}>
          {checkResult && (
            <motion.p
              key={checkResult.detail}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              className={cx("flex items-start gap-1.5 text-[12.5px] font-medium", checkResult.ok ? "text-ok" : "text-danger")}
            >
              {checkResult.ok && <CircleCheck className="mt-0.5 size-3.5 shrink-0" />}
              {checkResult.detail}
            </motion.p>
          )}
        </AnimatePresence>
        {platform && platforms && connected && <PlatformSwitches platform={platform} settings={platforms} killSwitch={killSwitch} />}
      </div>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={SOFT} className="overflow-hidden">
            <form
              className="space-y-3 border-t border-line bg-panel-2 px-5 py-4"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                if (canSave) save.mutate(undefined);
              }}
            >
              {signIn && <p className="text-[12px] leading-relaxed text-muted">Advanced: paste a token you already have. Where to get it: {spec.where}</p>}
              {connected && <p className="text-[12px] text-muted">Saved keys are never shown. Fill in only what you want to replace.</p>}
              {spec.fields.map((f) => {
                const id = `${spec.kind}-${f.key}`;
                if (f.file) return <KeyFileField key={f.key} id={id} label={f.label} connected={connected} loaded={Boolean(values[f.key])} onLoad={(text) => setValues((v) => ({ ...v, [f.key]: text }))} />;
                return (
                  <div key={f.key}>
                    <Label htmlFor={id} hint={f.target === "secret" ? "write-only" : undefined}>
                      {f.label}
                    </Label>
                    <Input
                      id={id}
                      type={f.target === "secret" ? "password" : "text"}
                      autoComplete={f.target === "secret" ? "new-password" : "off"}
                      spellCheck={false}
                      value={values[f.key] ?? ""}
                      onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                      placeholder={f.placeholder ?? (connected && f.target !== "meta" ? "Saved (hidden)" : "")}
                      className="font-mono text-[13px]"
                    />
                  </div>
                );
              })}
              <div className="flex gap-2 pt-1">
                <Button type="submit" variant="primary" size="sm" disabled={!canSave} loading={save.isPending} icon={<ShieldCheck className="size-3.5" />}>
                  {connected ? "Save changes" : "Save and connect"}
                </Button>
                {(connected || signIn) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setOpen(false);
                      setValues({});
                    }}
                  >
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex flex-wrap gap-1.5 border-t border-line px-5 py-3">
        {!open && (
          <Button size="sm" variant={connected || signIn ? "subtle" : "primary"} icon={<KeyRound className="size-3.5" />} onClick={() => setOpen(true)}>
            {signIn ? "Paste a token" : connected ? "Replace keys" : "Connect"}
          </Button>
        )}
        <Button size="sm" variant="subtle" icon={<RefreshCw className="size-3.5" />} disabled={!connected} loading={check.isPending} onClick={() => check.mutate(undefined)}>
          Test
        </Button>
        {connected && (
          <Button size="sm" variant="ghost" className="ml-auto" icon={<Unplug className="size-3.5" />} onClick={() => setConfirmDisconnect(true)}>
            Disconnect
          </Button>
        )}
      </div>

      <BottomSheet
        open={confirmDisconnect}
        onClose={() => setConfirmDisconnect(false)}
        title={`Disconnect ${spec.name}?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDisconnect(false)}>
              Keep it
            </Button>
            <Button variant="danger" loading={disconnect.isPending} onClick={() => disconnect.mutate(undefined)}>
              Disconnect
            </Button>
          </>
        }
      >
        The saved keys for {spec.name} are deleted from Postroom. Anything that needs them stops until you connect again. This does not revoke the key at {spec.name} itself.
      </BottomSheet>
    </motion.article>
  );
}

export function AccountsPage() {
  const q = useQuery({ queryKey: ["accounts"], queryFn: api.accounts });
  // The setup checklist links to /accounts#account-<kind>: scroll there once the cards exist.
  useHashScroll(Boolean(q.data), "account-");
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard, staleTime: 30_000 });
  const byKind = new Map((q.data ?? []).map((a) => [a.kind, a]));
  const groups: AccountGroup[] = ["AI and research", "Sources", "Publishing", "Website"];
  // A token that renews itself (X) is fine however close its short expiry is, so it never needs attention for that.
  const attention = (q.data ?? []).filter((a) => (a.status === "expiring" && !a.renews) || a.status === "expired" || a.status === "error");
  const connected = ACCOUNT_SPECS.filter((s) => byKind.get(s.kind)?.connected).length;
  const platforms = settings.data?.platforms;
  const killSwitch = dash.data?.health.killSwitch ?? platforms?.killSwitch ?? false;
  const oauth = useOAuthInfo();
  const returned = useOAuthReturn();

  return (
    <>
      <PageHeader
        title="Accounts"
        subtitle="Connect the AI providers and platforms Postroom uses. Keys are encrypted on your server and can only be replaced, never read back. Test sends one harmless read-only call."
        actions={
          <Link to="/?setup=1" className="text-[12.5px] font-semibold text-muted underline decoration-line-strong underline-offset-4 hover:text-ink">
            Setup guide
          </Link>
        }
      />
      {q.isPending && <Loading />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
      {q.data && (
        <div className="space-y-10">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b-2 border-ink pb-4">
            <div className="flex items-baseline gap-3">
              <span className={cx(DISPLAY, "text-7xl text-ink sm:text-8xl")} style={wdth(70)}>
                <CountUp value={connected} />
              </span>
              <span className={CAPS}>of {ACCOUNT_SPECS.length} connected</span>
            </div>
            {attention.length > 0 && <Stamp tone="danger">{attention.length} need attention</Stamp>}
          </div>
          {returned && (
            <Callout tone={returned.kind === "ok" ? "accent" : "danger"} icon={returned.kind === "ok" ? <CircleCheck className="size-4" /> : <PlugZap className="size-4" />} title={returned.kind === "ok" ? "Signed in" : "Sign-in did not finish"}>
              {returned.text}
            </Callout>
          )}
          {attention.length > 0 && (
            <Callout tone="warn" icon={<PlugZap className="size-4" />} title="Some accounts need attention">
              {attention.map((a) => `${ACCOUNT_SPECS.find((s) => s.kind === a.kind)?.name ?? a.kind} (${a.status})`).join(", ")}
            </Callout>
          )}
          {groups.map((g) => {
            const specs = ACCOUNT_SPECS.filter((s) => s.group === g);
            const on = specs.filter((s) => byKind.get(s.kind)?.connected).length;
            return (
              <section key={g}>
                <SectionHead right={<span className="text-[12px] tabular-nums text-faint">{on} of {specs.length}</span>}>{g}</SectionHead>
                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {specs.map((s, i) => (
                    <AccountCard key={s.kind} spec={s} account={byKind.get(s.kind)} platforms={platforms} killSwitch={killSwitch} oauth={oauth.data} i={i} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
