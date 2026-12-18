import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import { getAccount } from "../lib/accounts.js";
import { logger } from "../lib/logger.js";
import {
  APP_KIND,
  OAUTH_PLATFORMS,
  OAuthError,
  backToAccounts,
  finishSignIn,
  getApp,
  pickRedirectBase,
  redirectUriFor,
  saveApp,
  startUrl,
  takeState,
} from "../lib/oauth.js";
import { recordEvent } from "../lib/events.js";
import { HttpError } from "./http.js";

const PlatformParams = z.object({ platform: z.enum(OAUTH_PLATFORMS) });
const AppBody = z.object({ clientId: z.string().max(500).optional(), clientSecret: z.string().max(500).optional(), origin: z.string().max(300).optional() });
const InfoQuery = z.object({ origin: z.string().max(300).optional() });
const CallbackQuery = z.object({
  code: z.string().max(4000).optional(),
  state: z.string().max(200).optional(),
  error: z.string().max(200).optional(),
  error_description: z.string().max(500).optional(),
  error_reason: z.string().max(200).optional(),
});

export async function oauthRoutes(app: FastifyInstance) {
  /** What the Accounts page needs to show the sign-in buttons. Never returns a secret. */
  app.get("/oauth/info", async (req) => {
    const { origin } = InfoQuery.parse(req.query);
    const publicUrl = loadConfig().PUBLIC_URL;
    let base = "";
    let baseProblem = "";
    try {
      base = pickRedirectBase(publicUrl, origin);
    } catch (err) {
      baseProblem = err instanceof Error ? err.message : String(err);
    }
    const platforms = await Promise.all(
      OAUTH_PLATFORMS.map(async (platform) => {
        const appRow = await getAccount(APP_KIND[platform]);
        const ready = Boolean(await getApp(platform));
        const saved = typeof appRow?.meta.redirectUri === "string" ? appRow.meta.redirectUri : "";
        return { platform, ready, redirectUri: saved || (base ? redirectUriFor(base, platform) : "") };
      }),
    );
    return { platforms, baseProblem };
  });

  app.put("/oauth/:platform/app", async (req) => {
    const { platform } = PlatformParams.parse(req.params);
    const body = AppBody.parse(req.body);
    try {
      const base = pickRedirectBase(loadConfig().PUBLIC_URL, body.origin);
      await saveApp(platform, { clientId: body.clientId, clientSecret: body.clientSecret, redirectBase: base });
    } catch (err) {
      if (err instanceof OAuthError) throw new HttpError(400, err.message);
      throw err;
    }
    return { ok: true, redirectUri: (await getApp(platform))?.redirectUri ?? "" };
  });

  app.delete("/oauth/:platform/app", async (req) => {
    const { platform } = PlatformParams.parse(req.params);
    await getDb().delete(schema.accounts).where(eq(schema.accounts.kind, APP_KIND[platform]));
    await recordEvent({ actor: "web", type: "oauth.app_deleted", data: { platform } });
    return { ok: true };
  });

  /** Top-level navigation from the Accounts page: off to the platform's own sign-in page. */
  app.get("/oauth/:platform/start", async (req, reply) => {
    const { platform } = PlatformParams.parse(req.params);
    try {
      return reply.redirect(await startUrl(platform), 302);
    } catch (err) {
      const reason = err instanceof OAuthError ? err.message : "Could not start the sign-in.";
      return reply.redirect(backToAccounts(undefined, { oauth_error: platform, reason }), 302);
    }
  });

  /** The platform sends the browser back here. Public route: the single-use state proves it is ours. */
  app.get("/oauth/:platform/callback", async (req, reply) => {
    const { platform } = PlatformParams.parse(req.params);
    const q = CallbackQuery.parse(req.query);
    const appInfo = await getApp(platform);
    const back = (p: Record<string, string>) => reply.header("cache-control", "no-store").redirect(backToAccounts(appInfo?.redirectUri, p), 302);
    if (q.error || !q.code || !q.state) {
      if (q.state) takeState(q.state, platform);
      const cancelled = q.error === "access_denied" || q.error_reason === "user_denied" || q.error === "user_cancelled_login" || q.error === "user_cancelled_authorize";
      return back({ oauth_error: platform, reason: cancelled ? "You cancelled the sign-in." : "The platform did not finish the sign-in. Tap the button to try again." });
    }
    try {
      const r = await finishSignIn(platform, q.code, q.state);
      return back({ connected: platform, who: r.displayName });
    } catch (err) {
      const reason = err instanceof OAuthError ? err.message : "Something went wrong while saving the sign-in.";
      if (!(err instanceof OAuthError)) logger.error({ err, platform }, "oauth callback failed");
      await recordEvent({ type: "oauth.failed", level: "warn", data: { platform, reason } });
      return back({ oauth_error: platform, reason });
    }
  });
}
