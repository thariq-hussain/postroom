import { createHash, timingSafeEqual } from "node:crypto";
import { eq, lt } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import { randomToken, sha256, verifyPassword } from "../lib/crypto.js";
import { recordEvent } from "../lib/events.js";
import { HttpError } from "./http.js";

export const SESSION_COOKIE = "postroom_session";
export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 86400_000;

/** Checks the admin password. ADMIN_PASSWORD may be a scrypt hash string (from hashPassword) or plain text. */
export function checkAdminPassword(given: string, configured: string = loadConfig().ADMIN_PASSWORD): boolean {
  if (!configured) return false;
  if (configured.startsWith("scrypt$")) {
    try {
      return verifyPassword(given, configured);
    } catch {
      return false;
    }
  }
  // Hash both sides so the comparison is constant time whatever the lengths.
  const a = createHash("sha256").update(given, "utf8").digest();
  const b = createHash("sha256").update(configured, "utf8").digest();
  return timingSafeEqual(a, b);
}

// --- login rate limit (in memory, per IP) -----------------------------------------------------

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;
const failures = new Map<string, { count: number; resetAt: number }>();

export function loginBlocked(ip: string, now = Date.now()): boolean {
  const f = failures.get(ip);
  if (!f) return false;
  if (f.resetAt <= now) {
    failures.delete(ip);
    return false;
  }
  return f.count >= MAX_FAILURES;
}

function noteFailure(ip: string, now = Date.now()): void {
  const f = failures.get(ip);
  if (!f || f.resetAt <= now) failures.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  else f.count++;
  if (failures.size > 10_000) failures.clear();
}

export function resetLoginLimiter(): void {
  failures.clear();
}

// --- sessions ---------------------------------------------------------------------------------

/** Sessions are stored by the hash of the cookie token, so a database leak doesn't give live sessions. */
export async function createSession(): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_MS);
  await getDb().insert(schema.sessions).values({ id: sha256(token), expiresAt });
  await getDb().delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()));
  return { token, expiresAt };
}

export async function sessionValid(token: string | undefined): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const [row] = await getDb().select().from(schema.sessions).where(eq(schema.sessions.id, sha256(token)));
  return Boolean(row && row.expiresAt.getTime() > Date.now());
}

export async function isAuthenticated(req: FastifyRequest): Promise<boolean> {
  return sessionValid(req.cookies[SESSION_COOKIE]);
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: loadConfig().PUBLIC_URL.startsWith("https://"),
    path: "/",
    maxAge: SESSION_MS / 1000,
  };
}

const LoginBody = z.object({ password: z.string().min(1).max(500) });

/** /api/auth/* routes. Registered inside the /api scope. */
export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post("/auth/login", async (req, reply) => {
    const ip = req.ip;
    if (loginBlocked(ip)) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
    const { password } = LoginBody.parse(req.body);
    if (!loadConfig().ADMIN_PASSWORD) throw new HttpError(503, "Login is not set up. Set ADMIN_PASSWORD and restart.");
    if (!checkAdminPassword(password)) {
      noteFailure(ip);
      await recordEvent({ actor: "web", type: "auth.login_failed", level: "warn", data: { ip } });
      throw new HttpError(401, "Wrong password.");
    }
    failures.delete(ip);
    const { token } = await createSession();
    reply.setCookie(SESSION_COOKIE, token, cookieOptions());
    await recordEvent({ actor: "web", type: "auth.login", data: { ip } });
    return { ok: true };
  });

  app.post("/auth/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await getDb().delete(schema.sessions).where(eq(schema.sessions.id, sha256(token)));
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/auth/me", async (req) => ({ authenticated: await isAuthenticated(req) }));
}

const PUBLIC_API_ROUTES = new Set(["/api/health", "/api/healthz", "/api/auth/login", "/api/auth/logout", "/api/auth/me", "/api/oauth/:platform/callback"]);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * onRequest guard for /api: a CSRF header on every state-changing request, then a valid session
 * for everything except the public routes.
 */
export async function apiGuard(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  if (!SAFE_METHODS.has(req.method) && req.headers["x-postroom"] !== "1") {
    return reply.status(403).send({ error: "Missing x-postroom header." });
  }
  if (PUBLIC_API_ROUTES.has(req.routeOptions.url ?? "")) return undefined;
  if (!(await isAuthenticated(req))) {
    return reply.status(401).send({ error: "Please log in." });
  }
  return undefined;
}
