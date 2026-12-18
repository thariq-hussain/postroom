import { z } from "zod";
import { getDb, schema } from "../db/client.js";
import { getRawSetting } from "../lib/settings.js";
import { recordEvent } from "../lib/events.js";

/**
 * Runtime flags that are not user settings (so they are not in SettingsSchema).
 * Stored as the extra settings row "runtime". updateSetting() only accepts SettingsSchema keys,
 * so this row is written directly (see docs/requests/e.md).
 */
const Runtime = z.object({ paused: z.boolean().default(false) });
export type RuntimeFlags = z.infer<typeof Runtime>;

export const RUNTIME_KEY = "runtime";

export async function getRuntime(): Promise<RuntimeFlags> {
  const raw = await getRawSetting(RUNTIME_KEY);
  const parsed = Runtime.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { paused: false };
}

export async function isPaused(): Promise<boolean> {
  return (await getRuntime()).paused;
}

export async function setPaused(paused: boolean, actor: "telegram" | "web" | "system"): Promise<void> {
  const value = { ...(await getRuntime()), paused };
  await getDb()
    .insert(schema.settings)
    .values({ key: RUNTIME_KEY, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt: new Date() } });
  await recordEvent({ actor, type: paused ? "runtime.paused" : "runtime.resumed" });
}
