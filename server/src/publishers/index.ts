import type { AccountKind, Platform } from "../db/schema.js";
import { blogGithub } from "./blog-github.js";
import { instagram } from "./instagram.js";
import { linkedin } from "./linkedin.js";
import { listmonk } from "./listmonk.js";
import { threads } from "./threads.js";
import type { CheckResult, Publisher } from "./types.js";
import { x } from "./x.js";

export * from "./types.js";

export const PUBLISHERS: Record<Platform, Publisher> = {
  blog: blogGithub,
  linkedin,
  x,
  threads,
  instagram,
};

export function getPublisher(platform: Platform): Publisher {
  return PUBLISHERS[platform];
}

/** Every account that checkAccounts() tests, with its check. */
export const ACCOUNT_CHECKS: { kind: AccountKind; check: () => Promise<CheckResult> }[] = [
  { kind: "github", check: () => blogGithub.check!() },
  { kind: "linkedin", check: () => linkedin.check!() },
  { kind: "x", check: () => x.check!() },
  { kind: "threads", check: () => threads.check!() },
  { kind: "instagram", check: () => instagram.check!() },
  { kind: "listmonk", check: () => listmonk.check!() },
];

/**
 * Secret fields (encrypted) and meta fields (plain) each publishing account uses.
 * For the Accounts screen and PUT /accounts/:kind.
 */
export const ACCOUNT_FIELDS: Partial<Record<AccountKind, { secret: string[]; meta: string[]; notes: string }>> = {
  github: { secret: ["token"], meta: [], notes: "Fine-grained token with Contents read and write on the blog repo (settings.blog.repo)." },
  linkedin: {
    secret: ["accessToken", "refreshToken", "clientId", "clientSecret"],
    meta: ["personUrn", "linkedinVersion"],
    notes:
      "Member token with w_member_social (and openid profile for the check). personUrn like urn:li:person:abc. Set expiresAt (60 days). refreshToken, clientId and clientSecret are optional: LinkedIn issues refresh tokens only to approved partner apps; without them, reconnect before the token expires.",
  },
  x: {
    secret: ["accessToken", "refreshToken", "clientId", "clientSecret"],
    meta: ["username", "monthlyWriteCap"],
    notes: "OAuth 2.0 user token with tweet.read tweet.write users.read media.write offline.access. clientSecret only for confidential apps.",
  },
  threads: {
    secret: ["accessToken"],
    meta: ["userId", "tokenIssuedAt"],
    notes: "Long-lived token (60 days); the daily check refreshes it after 50 days or when under 10 days are left.",
  },
  instagram: {
    secret: ["accessToken"],
    meta: ["igUserId", "apiHost", "graphVersion", "tokenIssuedAt"],
    notes:
      "Business or Creator account. apiHost graph.instagram.com (Instagram Login, default; long-lived token refreshed by the daily check) or graph.facebook.com (Facebook Login; reconnect before expiry).",
  },
  listmonk: { secret: ["url", "username", "token"], meta: [], notes: "API user created under Admin > Users in Listmonk." },
};

export { blogGithub, instagram, linkedin, listmonk, threads, x };
