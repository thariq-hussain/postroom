import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.string().default("development"),
  /** IANA time zone for schedules and "today" (e.g. America/New_York). Read through appTz() in lib/tz.ts. */
  TZ: z.string().default("UTC"),
  PORT: z.coerce.number().default(8080),
  PUBLIC_URL: z.string().default(""),
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters"),
  ADMIN_PASSWORD: z.string().default(""),
  DATABASE_URL: z.string().default("postgres://postroom:postroom@localhost:5432/postroom"),
  MEDIA_DIR: z.string().default("./media"),
  BACKUP_DIR: z.string().default("./backups"),
  WEB_DIST: z.string().default("../web/dist"),
  TELEGRAM_BOT_TOKEN: z.string().default(""),
  TELEGRAM_CHAT_ID: z.string().default(""),
  OLLAMA_URL: z.string().default(""),
  /** Web Push (VAPID). Leave empty and Postroom makes a key pair on first boot and keeps it encrypted. */
  VAPID_PUBLIC_KEY: z.string().default(""),
  VAPID_PRIVATE_KEY: z.string().default(""),
  /** Contact for push services: a mailto: or https: address. Defaults to PUBLIC_URL when that is https. */
  VAPID_SUBJECT: z.string().default(""),
  /** Android app (Trusted Web Activity): signing certificate SHA-256 fingerprint(s), comma separated. */
  ANDROID_CERT_SHA256: z.string().default(""),
  ANDROID_PACKAGE_ID: z.string().default("com.example.postroom"),
  DRY_RUN: z
    .string()
    .default("true")
    .transform((v) => v !== "false"),
  DISABLE_JOBS: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
});

export type AppConfig = z.infer<typeof Env>;

let cached: AppConfig | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (cached) return cached;
  cached = Env.parse(env);
  return cached;
}

/** For tests only. */
export function setConfigForTests(overrides: Partial<Record<keyof AppConfig, string>>): AppConfig {
  cached = Env.parse({ APP_SECRET: "test-secret-test-secret-test-secret-00", ...overrides });
  return cached;
}
