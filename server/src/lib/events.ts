import { getDb, schema } from "../db/client.js";
import { logger } from "./logger.js";

export type EventInput = {
  actor?: "system" | "telegram" | "web";
  type: string;
  entity?: string;
  entityId?: number;
  data?: unknown;
  level?: "info" | "warn" | "error";
  /** Defaults to now. */
  at?: Date;
};

/** Append to the audit log. Never throws. */
export async function recordEvent(e: EventInput): Promise<void> {
  try {
    await getDb()
      .insert(schema.events)
      .values({
        actor: e.actor ?? "system",
        type: e.type,
        entity: e.entity,
        entityId: e.entityId,
        data: e.data ?? null,
        level: e.level ?? "info",
        ...(e.at ? { at: e.at } : {}),
      });
  } catch (err) {
    logger.warn({ err, type: e.type }, "failed to record event");
  }
}
