import { loadConfig } from "../config.js";
import type { Platform } from "../db/schema.js";
import type { Settings } from "./settings.js";

/** True when nothing may go out for real on this platform (DRY_RUN, the kill switch, or the platform not set live). */
export function isDryRun(settings: Settings, platform: Platform | "newsletter"): boolean {
  return loadConfig().DRY_RUN || settings.platforms.killSwitch || settings.platforms.live[platform] !== true;
}
