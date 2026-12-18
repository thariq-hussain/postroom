import { refreshStaleProfiles } from "./lib/profiles.js";
import { loadConfig } from "./config.js";
import { closeDb, runMigrations } from "./db/client.js";
import { seedDefaults } from "./db/seed.js";
import { logger } from "./lib/logger.js";
import { applySettingUpgrades } from "./lib/settings.js";
import { recordEvent } from "./lib/events.js";
import { configureProviders } from "./providers/registry.js";
import { buildRealProviders } from "./providers/real.js";
import { setNotifier } from "./pipeline/publish.js";
import { startQueue, stopQueue } from "./jobs/queue.js";
import { registerAllWorkers, registerSchedules } from "./jobs/workers.js";
import { startBot, stopBot } from "./telegram/bot.js";
import { publishNotice } from "./telegram/messages.js";
import { getVapid, pushNotice } from "./push/index.js";
import { buildServer } from "./api/server.js";
import { checkStorage } from "./lib/storage.js";
import { topUpShortlist } from "./pipeline/pick.js";

/**
 * Boot order: config, migrate, seed, providers, queue + workers + schedules (unless DISABLE_JOBS),
 * Telegram bot (when configured), then the HTTP server. Shuts down in reverse on SIGTERM/SIGINT.
 */
async function main(): Promise<void> {
  const cfg = loadConfig();
  if (cfg.DRY_RUN) logger.warn("DRY RUN: nothing will be posted");
  else logger.warn("LIVE MODE: platforms switched on in Settings will really be posted to");

  await runMigrations();
  logger.info("database migrated");
  await seedDefaults();
  const upgrades = await applySettingUpgrades();
  if (upgrades.length) logger.info({ upgrades }, "applied setting upgrades");
  configureProviders(await buildRealProviders());

  // Images and backups need a writable data folder; say so loudly now rather than when the first draft stalls.
  const storage = await checkStorage();
  if (!storage.ok) {
    logger.error({ problems: storage.problems }, "data folder is not writable");
    await recordEvent({ type: "storage.unwritable", level: "error", data: { problems: storage.problems } });
  }

  // Publishing alerts go to Telegram and to subscribed phones; per-post results are folded into one report per post.
  setNotifier(async (text, meta) => {
    await publishNotice(text, meta);
    await pushNotice(text, meta);
  });
  // Make (or load) the Web Push keys now, so the first phone to subscribe doesn't wait.
  await getVapid().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "push keys not ready"));

  if (cfg.DISABLE_JOBS) {
    logger.warn("jobs disabled (DISABLE_JOBS=true): no ingest, drafting or publishing will run");
  } else {
    await startQueue();
    await registerAllWorkers();
    await registerSchedules();
    // Fill the shortlist if it's empty, so a fresh install or a missed morning run doesn't show 0.
    await topUpShortlist().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "shortlist top-up failed"));
  }

  await startBot().catch((err) => logger.error({ err }, "telegram bot failed to start; carrying on without it"));

  const app = await buildServer();
  await app.listen({ port: cfg.PORT, host: "0.0.0.0" });
  logger.info({ port: cfg.PORT, dryRun: cfg.DRY_RUN, jobs: !cfg.DISABLE_JOBS }, "postroom is up");
  await recordEvent({ type: "app.started", data: { dryRun: cfg.DRY_RUN, jobs: !cfg.DISABLE_JOBS } });
  // Fill in names and profile pictures for the post previews if they are missing (read-only, best effort).
  void refreshStaleProfiles();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, "shutting down");
    const force = setTimeout(() => {
      logger.error("shutdown took too long, exiting");
      process.exit(1);
    }, 30_000);
    force.unref();
    await stopBot().catch((err) => logger.warn({ err }, "bot stop failed"));
    await app.close().catch((err) => logger.warn({ err }, "http close failed"));
    await stopQueue().catch((err) => logger.warn({ err }, "queue stop failed"));
    await closeDb().catch((err) => logger.warn({ err }, "db close failed"));
    logger.info("bye");
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.fatal({ err }, "postroom failed to start");
  process.exit(1);
});
