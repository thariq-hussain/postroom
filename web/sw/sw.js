/* Postroom service worker. Built by vite.config.ts (postroomServiceWorker), which fills in the
 * build id and the list of app files. Plain JavaScript on purpose: it runs as is in the browser. */
/* eslint-disable no-restricted-globals */
const BUILD = "__BUILD_ID__";
const PRECACHE = __PRECACHE__;
const SHELL = `postroom-shell-${BUILD}`;
const RUNTIME = "postroom-runtime-v1";
const API = "postroom-api-v1";
const MEDIA = "postroom-media-v1";
const KEEP = new Set([SHELL, RUNTIME, API, MEDIA]);
const OFFLINE = "/offline.html";
const STATIC = ["/", OFFLINE, "/manifest.webmanifest", "/favicon.svg", "/icons/icon-192.png", "/icons/badge-96.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // App files are content hashed; "/" is the app shell (index.html).
      await cache.addAll([...STATIC, ...PRECACHE].map((u) => new Request(u, { cache: "reload" })));
      // The very first install takes over at once. Later versions wait until the user taps "reload".
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("postroom-") && !KEEP.has(key)) await caches.delete(key);
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => undefined);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") self.skipWaiting();
  if (data.type === "CLEAR_API_CACHE") event.waitUntil(caches.delete(API));
  if (data.type === "SET_BADGE") event.waitUntil(setBadge(data.count));
});

// ------------------------------------------------------------------ fetch

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

/** Pages: always try the network (so a new deploy shows up), fall back to the cached shell, then the offline page. */
async function navigate(event) {
  try {
    const preload = await event.preloadResponse;
    if (preload) return preload;
    return await Promise.race([fetch(event.request), timeout(6000)]);
  } catch {
    const cache = await caches.open(SHELL);
    return (await cache.match("/")) || (await cache.match(OFFLINE)) || Response.error();
  }
}

/** API reads: network first; when offline, the last copy (marked so the app can say it is offline). */
async function apiRead(request) {
  const cache = await caches.open(API);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone()).catch(() => undefined);
    return res;
  } catch {
    const hit = await cache.match(request);
    if (!hit) throw new Error("offline");
    const headers = new Headers(hit.headers);
    headers.set("x-postroom-offline", "1");
    return new Response(await hit.blob(), { status: hit.status, statusText: hit.statusText, headers });
  }
}

/** Hashed app files, fonts, icons, images: cache first. */
async function cacheFirst(request, cacheName, max) {
  const cache = await caches.open(cacheName);
  const hit = (await caches.match(request)) || undefined;
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === "basic") {
    await cache.put(request, res.clone()).catch(() => undefined);
    if (max) trim(cacheName, max).catch(() => undefined);
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/api/")) {
    // Signing out forgets every saved API answer.
    if (req.method === "POST" && url.pathname === "/api/auth/logout") {
      event.waitUntil(caches.delete(API));
      return;
    }
    if (req.method !== "GET" || url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/api/push/") || url.pathname === "/api/health") return;
    event.respondWith(apiRead(req));
    return;
  }
  if (req.method !== "GET") return;
  // The Android app download and its version file always come straight from the server.
  if (url.pathname.startsWith("/app/")) return;
  if (req.mode === "navigate") {
    event.respondWith(navigate(event));
    return;
  }
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(req, RUNTIME, 200));
    return;
  }
  if (url.pathname.startsWith("/media/")) {
    event.respondWith(cacheFirst(req, MEDIA, 80));
  }
});

// ------------------------------------------------------------------ push

async function setBadge(count) {
  try {
    const nav = self.navigator;
    if (!nav || !("setAppBadge" in nav)) return;
    if (typeof count === "number" && count > 0) await nav.setAppBadge(count);
    else await nav.clearAppBadge();
  } catch {
    /* not supported here */
  }
}

self.addEventListener("push", (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = { title: "Postroom", body: event.data ? event.data.text() : "" };
  }
  const max = (self.Notification && self.Notification.maxActions) || 2;
  const actions = Array.isArray(msg.actions) ? msg.actions.slice(0, max) : [];
  const urls = {};
  for (const a of actions) if (a && a.action && a.url) urls[a.action] = a.url;
  const options = {
    body: msg.body || "",
    tag: msg.tag || undefined,
    renotify: Boolean(msg.tag) && !msg.silent,
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    silent: Boolean(msg.silent),
    requireInteraction: Boolean(msg.requireInteraction),
    timestamp: msg.timestamp || Date.now(),
    actions: actions.map((a) => ({ action: a.action, title: a.title })),
    data: { url: msg.url || "/", urls, type: msg.type || "general" },
  };
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(msg.title || "Postroom", options);
      if (typeof msg.badge === "number") await setBadge(msg.badge);
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of wins) w.postMessage({ type: "PUSH", payload: { type: msg.type, url: msg.url } });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  event.notification.close();
  const path = (event.action && data.urls && data.urls[event.action]) || data.url || "/";
  const target = new URL(path, self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) {
        await win.focus();
        // The app routes in place, so the open screen keeps its state.
        win.postMessage({ type: "NAVIGATE", url: target.pathname + target.search });
        return;
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});

/** The browser renewed the subscription: tell the server the new address. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      const key = old && old.options ? old.options.applicationServerKey : null;
      const sub = event.newSubscription || (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
      if (!sub) return;
      await fetch("/api/push/subscribe", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", "x-postroom": "1" },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
      if (old && old.endpoint !== sub.endpoint) {
        await fetch("/api/push/unsubscribe", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json", "x-postroom": "1" },
          body: JSON.stringify({ endpoint: old.endpoint }),
        }).catch(() => undefined);
      }
    })(),
  );
});
