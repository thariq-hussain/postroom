import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { App } from "./App";
import { isDemo } from "./api/client";
import { startPwa } from "./lib/pwa";
import { noteShellFromUrl } from "./lib/appShell";
import { setAppTz } from "./lib/format";
import "./index.css";

// Before the first render, so the install prompt and the service worker are not missed.
noteShellFromUrl();
startPwa();

const TZ_KEY = "postroom-tz";
const demo = isDemo();

// Show times in the server's zone. The last one it reported is remembered, so the first screen is already right;
// the demo has no server and keeps the browser's zone.
if (!demo) {
  try {
    setAppTz(localStorage.getItem(TZ_KEY));
  } catch {
    // Storage blocked: the browser's zone stands until the server answers.
  }
}

const root = createRoot(document.getElementById("root")!);
let generation = 0;

function render() {
  root.render(
    <StrictMode>
      <MotionConfig reducedMotion="user">
        <App key={generation} />
      </MotionConfig>
    </StrictMode>,
  );
}

render();

/** Asks the server for its zone once. If it differs from the one in use, draw the app again in the new zone. */
async function loadServerTz() {
  try {
    const res = await fetch("/api/health", { cache: "no-store", credentials: "include" });
    if (!res.ok) return;
    const body = (await res.json()) as { tz?: unknown };
    if (typeof body.tz !== "string") return;
    try {
      localStorage.setItem(TZ_KEY, body.tz);
    } catch {
      // Not remembered; it is asked for again next time.
    }
    if (setAppTz(body.tz)) {
      generation += 1;
      render();
    }
  } catch {
    // Server not reachable: keep the zone in use.
  }
}

if (!demo) void loadServerTz();
