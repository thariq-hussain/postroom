import pino from "pino";

/** Keys whose values are never logged. */
export const REDACT_KEYS = [
  "authorization",
  "Authorization",
  "access_token",
  "accessToken",
  "refresh_token",
  "refreshToken",
  "client_secret",
  "clientSecret",
  "apiKey",
  "api_key",
  "token",
  "password",
  "secret",
  "cookie",
];

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: {
    paths: REDACT_KEYS.flatMap((k) => [k, `*.${k}`, `*.*.${k}`, `headers.${k}`]),
    censor: "[redacted]",
  },
});

/** Deep copy with secret-looking keys replaced. Use before storing request/response bodies. */
export function redact<T>(value: T): T {
  const lower = new Set(REDACT_KEYS.map((k) => k.toLowerCase()));
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[k] = lower.has(k.toLowerCase()) ? "[redacted]" : walk(val);
      }
      return out;
    }
    if (typeof v === "string") {
      return v.replace(/(access_token|token|key|secret)=([^&\s]+)/gi, "$1=[redacted]");
    }
    return v;
  };
  return walk(value) as T;
}
