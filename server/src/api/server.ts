import { existsSync } from "node:fs";
import path from "node:path";
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { sql } from "drizzle-orm";
import { loadConfig } from "../config.js";
import { getDb } from "../db/client.js";
import { logger } from "../lib/logger.js";
import { apiGuard, authRoutes } from "./auth.js";
import { oauthRoutes } from "./routes-oauth.js";
import { errorHandler } from "./http.js";
import { mediaRoutes } from "./media.js";
import { postRoutes } from "./routes-posts.js";
import { adminRoutes } from "./routes-admin.js";
import { newsletterRoutes } from "./routes-newsletter.js";
import { queueHealth } from "./queries.js";
import { storageStatus } from "../lib/storage.js";
import { appTz } from "../lib/tz.js";
import { botStatus } from "../telegram/transport.js";
import { assetLinks, pushRoutes } from "../push/routes.js";

export type BuildOptions = {
  /** Serve the web build from this folder (defaults to WEB_DIST). Pass null to skip. */
  webDist?: string | null;
};

async function health() {
  let db = false;
  try {
    await getDb().execute(sql`select 1`);
    db = true;
  } catch {
    db = false;
  }
  const queue = await queueHealth();
  const storage = await storageStatus();
  // tz: the app time zone (IANA id), so the web shows times in the same zone the server schedules in.
  return { ok: db && queue.state !== "error", db, queue: queue.state, bot: botStatus(), storage: storage.ok, tz: appTz() };
}

export async function buildServer(opts: BuildOptions = {}): Promise<FastifyInstance> {
  const cfg = loadConfig();
  const app = Fastify({
    loggerInstance: logger.child({ mod: "http" }) as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    // Only proxies on this machine or the local network (Docker, Nginx Proxy Manager) may set X-Forwarded-For.
    trustProxy: ["loopback", "linklocal", "uniquelocal"],
    bodyLimit: 2 * 1024 * 1024,
  });

  // Accept an empty JSON body (a POST with Content-Type json and no body) as "no body".
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const text = typeof body === "string" ? body : body.toString("utf8");
    if (text.trim() === "") return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      const err = new Error("Body is not valid JSON") as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  await app.register(fastifyCookie);
  app.setErrorHandler(errorHandler);

  app.get("/healthz", async (_req, reply) => {
    const h = await health();
    return reply.status(h.ok ? 200 : 503).send(h);
  });

  await app.register(
    async (api) => {
      api.addHook("onRequest", apiGuard);
      api.get("/health", async (_req, reply) => {
        const h = await health();
        return reply.status(h.ok ? 200 : 503).send(h);
      });
      await api.register(authRoutes);
      await api.register(postRoutes);
      await api.register(adminRoutes);
      await api.register(newsletterRoutes);
      await api.register(pushRoutes);
      await api.register(oauthRoutes);
    },
    { prefix: "/api" },
  );

  await app.register(mediaRoutes);

  // Digital Asset Links for the Android app (Trusted Web Activity). Empty list until ANDROID_CERT_SHA256 is set.
  app.get("/.well-known/assetlinks.json", async (_req, reply) =>
    reply.header("cache-control", "public, max-age=300").send(assetLinks(cfg.ANDROID_PACKAGE_ID, cfg.ANDROID_CERT_SHA256)),
  );

  const webDist = opts.webDist === undefined ? path.resolve(cfg.WEB_DIST) : opts.webDist;
  const hasWeb = Boolean(webDist && existsSync(path.join(webDist, "index.html")));
  if (hasWeb && webDist) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: "/",
      index: "index.html",
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        const isHashed = filePath.includes(`${path.sep}assets${path.sep}`);
        reply.header("cache-control", isHashed ? "public, max-age=31536000, immutable" : "no-cache");
        if (filePath.endsWith(".webmanifest")) reply.header("content-type", "application/manifest+json; charset=utf-8");
        if (filePath.endsWith(`${path.sep}sw.js`)) reply.header("service-worker-allowed", "/");
        if (filePath.endsWith(".apk")) {
          reply.header("content-type", "application/vnd.android.package-archive");
          reply.header("content-disposition", 'attachment; filename="postroom.apk"');
        }
      },
    });
  } else {
    logger.warn({ webDist }, "web build not found; only the API is served");
  }

  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split("?")[0] ?? "";
    const isApi = url === "/api" || url.startsWith("/api/") || url.startsWith("/media/") || url.startsWith("/.well-known/") || url === "/sw.js";
    if (hasWeb && !isApi && (req.method === "GET" || req.method === "HEAD")) {
      return reply.header("cache-control", "no-cache").sendFile("index.html");
    }
    return reply.status(404).send({ error: "Not found" });
  });

  return app;
}
