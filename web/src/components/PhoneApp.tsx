/**
 * Settings > Phone app: install, notifications on this device, every subscribed device with its
 * own switches, full screen mode, and quiet hours. Install and push need HTTPS and a real browser
 * tab; elsewhere (demo, preview frame, plain http) the controls explain why and stay hidden.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowDownToLine, BellOff, BellRing, Check, Maximize, Send, Smartphone, Trash, TriangleExclamationPoint } from "lucide-react";
import { api, isDemo } from "../api/client";
import { PUSH_TYPES, type PushDevice, type PushType, type Settings } from "../api/types";
import { Button, Callout, Input, Label, cx } from "./ui";
import { CAPS, ISwitch, SOFT } from "./motion/IKit";
import { useToast } from "./toast";
import { useAction } from "../lib/hooks";
import { buzz } from "../lib/haptics";
import { fmtRelative, tzLabel } from "../lib/format";
import {
  ANDROID_TAB_PUSH_TEXT,
  androidBrowserTab,
  disablePush,
  turnOnPush,
  immersiveCapable,
  immersivePreferred,
  isStandalone,
  promptInstall,
  pushCapable,
  pushHint,
  blockedText,
  pushState,
  setImmersive,
  unavailableReason,
  usePwa,
  type PushState,
} from "../lib/pwa";

export const PUSH_LABELS: Record<PushType, { label: string; hint: string }> = {
  shortlist: { label: "Morning shortlist", hint: "the day's stories are ready to pick" },
  review: { label: "Ready to review", hint: "a post waits for your approval" },
  report: { label: "Publishing results", hint: "what went out, with links" },
  failure: { label: "Failures", hint: "a step or a platform failed" },
  account: { label: "Account tokens", hint: "a login is expiring or expired" },
  newsletter: { label: "Newsletter", hint: "the weekly issue is ready" },
  general: { label: "Other updates", hint: "auto picks, new writing rules" },
};

const DEVICE_KEY = "postroom-push-device";

function thisDeviceId(): number | null {
  try {
    const v = Number(localStorage.getItem(DEVICE_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

function Row({ icon, title, children, action }: { icon: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-3 py-4 first:pt-0 last:pb-0">
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-panel-2 text-ink">{icon}</span>
      <div className="min-w-0 flex-1 basis-48">
        <div className="text-[14.5px] font-medium text-ink">{title}</div>
        {children && <div className="mt-0.5 text-[13px] leading-snug text-muted">{children}</div>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

function ThisPhone() {
  const toast = useToast();
  const qc = useQueryClient();
  const { installEvent, installed } = usePwa();
  const reason = unavailableReason();
  const [push, setPush] = useState<PushState>("unsupported");
  const [busy, setBusy] = useState(false);
  const [immersive, setImm] = useState(immersivePreferred);
  const standalone = installed || isStandalone();

  useEffect(() => {
    let live = true;
    const check = () => void pushState().then((s) => live && setPush(s));
    check();
    // Coming back from Chrome's or Android's settings: show what changed without a reload.
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
  }, []);

  async function turnOn() {
    setBusy(true);
    try {
      const id = await turnOnPush();
      try {
        localStorage.setItem(DEVICE_KEY, String(id));
      } catch {
        /* private mode */
      }
      setPush("on");
      buzz(10);
      toast.success("Notifications are on for this device. Press Send test to try one.");
      void qc.invalidateQueries({ queryKey: ["push-devices"] });
    } catch (e) {
      toast.error(e);
      setPush(await pushState());
    } finally {
      setBusy(false);
    }
  }
  async function turnOff() {
    setBusy(true);
    try {
      await disablePush();
      try {
        localStorage.removeItem(DEVICE_KEY);
      } catch {
        /* private mode */
      }
      setPush("off");
      toast.info("Notifications are off for this device.");
      void qc.invalidateQueries({ queryKey: ["push-devices"] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  const test = useAction(() => api.pushTest(thisDeviceId() ?? undefined), {
    success: (r) => (r.sent ? "Sent. It should show on this device in a few seconds." : "Nothing was sent. Turn notifications on first."),
    invalidate: [["push-devices"]],
  });

  if (reason) {
    return (
      <Callout tone="info" icon={<Smartphone className="size-4" />} title="Phone app">
        {reason}
      </Callout>
    );
  }

  return (
    <div className="divide-y divide-line">
      <Row
        icon={<ArrowDownToLine className="size-4" />}
        title={standalone ? "Installed" : "Install Postroom"}
        action={
          !standalone && installEvent ? (
            <Button
              variant="primary"
              size="sm"
              icon={<ArrowDownToLine className="size-3.5" />}
              onClick={() =>
                void promptInstall().then((r) => {
                  if (r === "accepted") toast.success("Installed. Open Postroom from your home screen.");
                })
              }
            >
              Install
            </Button>
          ) : standalone ? (
            <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-ok">
              <Check className="size-4" /> Running as an app
            </span>
          ) : undefined
        }
      >
        {standalone
          ? "Postroom runs full screen from its home screen icon."
          : installEvent
            ? "Adds an app icon to your home screen. It opens full screen, without the browser bar."
            : "In Chrome, open the menu (three dots) and choose Add to home screen, then Install."}
      </Row>

      <Row
        icon={push === "on" ? <BellRing className="size-4" /> : <BellOff className="size-4" />}
        title="Notifications on this device"
        action={
          push === "unsupported" ? undefined : (
            <>
              {push === "on" && (
                <Button size="sm" variant="secondary" icon={<Send className="size-3.5" />} loading={test.isPending} onClick={() => test.mutate(undefined)}>
                  Send test
                </Button>
              )}
              <ISwitch checked={push === "on"} disabled={busy || push === "denied"} onChange={(v) => void (v ? turnOn() : turnOff())} ariaLabel="Notifications on this device" />
            </>
          )
        }
      >
        {push === "on" && "On. Choose below which kinds this device gets."}
        {push === "off" && "Off. Turn on to get the morning shortlist, posts to review, results and failures here."}
        {push === "denied" && (pushHint(push) ? "Blocked." : blockedText())}
        {push === "unsupported" && (pushCapable() ? "Checking..." : "This browser can't show notifications from websites.")}
        {pushHint(push) && <span className="mt-1 block text-warn">{pushHint(push)}</span>}
        {androidBrowserTab() && (
          <span className="mt-1 block text-warn">
            {ANDROID_TAB_PUSH_TEXT}
            {push === "on" && " Turn this off so the same alert doesn't come twice."}
          </span>
        )}
      </Row>

      {immersiveCapable() && (
        <Row
          icon={<Maximize className="size-4" />}
          title="Full screen"
          action={
            <ISwitch
              checked={immersive}
              onChange={(v) => {
                setImm(v);
                setImmersive(v);
              }}
              ariaLabel="Full screen"
            />
          }
        >
          Hides the status bar as well, for reading and reviewing. Swipe down from the top edge to see it. Works in the installed app; it starts on your first tap.
        </Row>
      )}
    </div>
  );
}

function DeviceCard({ d, mine }: { d: PushDevice; mine: boolean }) {
  const reduce = useReducedMotion();
  const [name, setName] = useState(d.deviceName);
  useEffect(() => setName(d.deviceName), [d.deviceName]);
  const patch = useAction((body: { deviceName?: string; prefs?: Partial<Record<PushType, boolean>> }) => api.patchPushDevice(d.id, body), {
    invalidate: [["push-devices"]],
  });
  const remove = useAction(() => api.deletePushDevice(d.id), { success: "Device removed. It gets no more notifications.", invalidate: [["push-devices"]] });
  const test = useAction(() => api.pushTest(d.id), {
    success: (r) => (r.sent ? `Test sent to ${d.deviceName || "the device"}.` : r.removed ? "That device unsubscribed, so it was removed." : "The push service refused it. See the error on the device."),
    invalidate: [["push-devices"]],
  });
  return (
    <motion.li
      layout={!reduce}
      initial={{ opacity: 0, y: reduce ? 0 : 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0 }}
      transition={SOFT}
      className="rounded-[20px] border border-line bg-panel-2 p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Smartphone className="size-4 shrink-0 text-muted" />
        <Input
          aria-label="Device name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const v = name.trim();
            if (v && v !== d.deviceName) patch.mutate({ deviceName: v });
          }}
          className="h-9 min-w-0 flex-1 basis-40 bg-panel"
        />
        {mine && <span className="rounded-[6px] bg-hi px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.08em] text-hi-ink">This device</span>}
      </div>
      <div className="mt-2 text-[12px] text-muted">
        {d.service || "push service"} · added {fmtRelative(d.createdAt)}
        {d.lastSentAt ? ` · last sent ${fmtRelative(d.lastSentAt)}` : ""}
      </div>
      {d.lastError && (
        <p className="mt-2 flex items-start gap-1.5 text-[12.5px] text-danger">
          <TriangleExclamationPoint className="mt-0.5 size-3.5 shrink-0" /> {d.lastError}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Which notifications this device gets">
        {PUSH_TYPES.map((t) => {
          const on = d.prefs[t] !== false;
          return (
            <motion.button
              key={t}
              type="button"
              whileTap={{ scale: 0.95 }}
              aria-pressed={on}
              title={PUSH_LABELS[t].hint}
              onClick={() => patch.mutate({ prefs: { [t]: !on } })}
              className={cx(
                "rounded-full border px-3 py-1.5 text-[12.5px] font-semibold transition-colors",
                on ? "border-ink bg-ink text-bg" : "border-line-strong text-muted line-through decoration-1 hover:text-ink",
              )}
            >
              {PUSH_LABELS[t].label}
            </motion.button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" icon={<Trash className="size-3.5" />} loading={remove.isPending} onClick={() => remove.mutate(undefined)}>
          Remove
        </Button>
        <Button size="sm" variant="secondary" icon={<Send className="size-3.5" />} loading={test.isPending} onClick={() => test.mutate(undefined)}>
          Send test
        </Button>
      </div>
    </motion.li>
  );
}

function Devices() {
  const q = useQuery({ queryKey: ["push-devices"], queryFn: api.pushDevices, enabled: !isDemo(), staleTime: 15_000 });
  const mine = thisDeviceId();
  if (isDemo() || !q.data || q.data.length === 0) return null;
  return (
    <div className="mt-6">
      <div className={cx(CAPS, "mb-3 flex items-center gap-3")}>
        Devices <span className="h-px flex-1 bg-line" />
        <span className="tabular-nums">{q.data.length}</span>
      </div>
      <ul className="space-y-3">
        <AnimatePresence initial={false}>
          {q.data.map((d) => (
            <DeviceCard key={d.id} d={d} mine={d.id === mine} />
          ))}
        </AnimatePresence>
      </ul>
    </div>
  );
}

function TimeField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="time" step={300} value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />
    </div>
  );
}

/** The "notifications" settings section: this phone (acts at once) and quiet hours (saved with Save). */
export function NotificationsSection({ value, onChange }: { value: Settings["notifications"]; onChange: (v: Settings["notifications"]) => void }) {
  const q = value.quietHours;
  const setQ = (p: Partial<Settings["notifications"]["quietHours"]>) => onChange({ ...value, quietHours: { ...q, ...p } });
  return (
    <div>
      <ThisPhone />
      <Devices />
      <div className={cx(CAPS, "mb-3 mt-8 flex items-center gap-3")}>
        Quiet hours <span className="h-px flex-1 bg-line" /> <span className="normal-case tracking-normal">press Save</span>
      </div>
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[14.5px] font-medium text-ink">Hold notifications at night</div>
            <div className="mt-0.5 text-[13px] text-muted">{tzLabel()} time. Telegram is not affected.</div>
          </div>
          <ISwitch checked={q.enabled} onChange={(v) => setQ({ enabled: v })} ariaLabel="Quiet hours" />
        </div>
        <AnimatePresence initial={false}>
          {q.enabled && (
            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={SOFT} className="overflow-hidden">
              <div className="grid grid-cols-2 gap-3 pb-1">
                <TimeField id="qh-start" label="From" value={q.start} onChange={(v) => setQ({ start: v })} />
                <TimeField id="qh-end" label="Until" value={q.end} onChange={(v) => setQ({ end: v })} />
              </div>
              <div className="mt-4 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[14.5px] font-medium text-ink">Let failures through</div>
                  <div className="mt-0.5 text-[13px] text-muted">A failed publish still shows during quiet hours, without sound.</div>
                </div>
                <ISwitch checked={value.urgentDuringQuiet} onChange={(v) => onChange({ ...value, urgentDuringQuiet: v })} ariaLabel="Let failures through" />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <div className={cx(CAPS, "mb-3 mt-8 flex items-center gap-3")}>
        Between shortlists <span className="h-px flex-1 bg-line" /> <span className="normal-case tracking-normal">press Save</span>
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[14.5px] font-medium text-ink">Tell me about strong stories</div>
          <div className="mt-0.5 text-[13px] text-muted">
            When a new story scores in the top tier, up to {value.strongStories.maxPerDay} a day. Uses this phone's shortlist switch and waits for quiet hours to end.
          </div>
        </div>
        <ISwitch
          checked={value.strongStories.enabled}
          onChange={(v) => onChange({ ...value, strongStories: { ...value.strongStories, enabled: v } })}
          ariaLabel="Tell me about strong stories"
        />
      </div>
    </div>
  );
}
