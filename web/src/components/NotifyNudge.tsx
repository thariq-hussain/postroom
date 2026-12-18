import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing } from "lucide-react";
import { api, isDemo } from "../api/client";
import { blockedText, pushCapable, pushHint, pushState, turnOnPush, type PushState } from "../lib/pwa";
import { buzz } from "../lib/haptics";
import { fmtClock } from "../lib/format";
import { Button, Callout } from "./ui";
import { useToast } from "./toast";

const LATER_KEY = "postroom-push-nudge-later";
const LATER_DAYS = 3;

function laterUntil(): number {
  try {
    return Number(localStorage.getItem(LATER_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** Wording for quiet hours, so a quiet night isn't mistaken for broken notifications. */
export function quietLine(q: { enabled: boolean; start: string; end: string } | undefined, urgent: boolean | undefined): string | null {
  if (!q?.enabled) return null;
  return `Between ${fmtClock(q.start)} and ${fmtClock(q.end)} ${urgent ? "only failures come through, without sound" : "nothing comes through"}.`;
}

/**
 * One tap to get notifications on this phone. Shows only where the browser can show them and this device
 * isn't subscribed yet, and says so plainly when no device gets them at all.
 */
export function NotifyNudge() {
  const qc = useQueryClient();
  const toast = useToast();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(() => laterUntil() > Date.now());
  const devices = useQuery({ queryKey: ["push-devices"], queryFn: api.pushDevices, enabled: !isDemo() && state === "off" });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, enabled: state === "off", staleTime: 60_000 });

  useEffect(() => {
    let live = true;
    if (!pushCapable()) setState("unsupported");
    else void pushState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);

  if (hidden || (state !== "off" && state !== "denied")) return null;

  const none = devices.data?.length === 0;
  const quiet = quietLine(settings.data?.notifications.quietHours, settings.data?.notifications.urgentDuringQuiet);

  if (state === "denied") {
    return (
      <Callout tone="warn" icon={<BellRing className="size-4" />} title="Notifications are blocked on this phone">
        {blockedText()}
      </Callout>
    );
  }

  return (
    <Callout tone="accent" icon={<BellRing className="size-4" />} title={none ? "No phone gets Postroom's notifications yet" : "Notifications are off on this device"}>
      <p>Turn them on to hear about the shortlist, posts to review and anything that stops.{quiet ? ` ${quiet}` : ""}</p>
      {pushHint("off") && <p className="mt-1">{pushHint("off")}</p>}
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button
          size="sm"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await turnOnPush();
              setState("on");
              buzz(10);
              toast.success("Notifications are on for this phone. You can send a test from Settings.");
              void qc.invalidateQueries({ queryKey: ["push-devices"] });
            } catch (e) {
              toast.error(e);
              setState(await pushState());
            } finally {
              setBusy(false);
            }
          }}
        >
          Turn on
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            try {
              localStorage.setItem(LATER_KEY, String(Date.now() + LATER_DAYS * 86_400_000));
            } catch {
              /* private mode */
            }
            setHidden(true);
          }}
        >
          Not now
        </Button>
      </div>
    </Callout>
  );
}
