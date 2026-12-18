/**
 * A heads-up when a strong story comes in between shortlists.
 *
 * Runs after every scoring run. A story qualifies when it is still "new" (not shortlisted, picked or
 * skipped), was scored in the last 24 hours, and scores at or above both the inbox's top-scoring line and
 * the shortlist minimum. Each story is announced once (event "story.alerted"); qualifying stories are
 * bundled into one notification per run, and at most notifications.strongStories.maxPerDay go out per
 * local day (app time zone). During quiet hours nothing is marked, so the same stories go out on the first run after.
 */
import { and, desc, eq, gte } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { recordEvent } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { getSettings } from "../lib/settings.js";
import { topScoreCutoff } from "../lib/top-stories.js";
import { localDate } from "../lib/website.js";
import { pushNotify } from "../push/notify.js";

const FRESH_MS = 24 * 3600_000;
const MAX_IN_ONE = 5;

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}...` : t;
}

async function alertHistory(now: Date): Promise<{ ids: Set<number>; today: number }> {
  const rows = await getDb()
    .select({ at: schema.events.at, data: schema.events.data })
    .from(schema.events)
    .where(and(eq(schema.events.type, "story.alerted"), gte(schema.events.at, new Date(now.getTime() - 3 * 86_400_000))));
  const ids = new Set<number>();
  let today = 0;
  const day = localDate(now);
  for (const r of rows) {
    const list = (r.data as { storyIds?: unknown } | null)?.storyIds;
    if (Array.isArray(list)) for (const id of list) if (typeof id === "number") ids.add(id);
    if (localDate(r.at) === day) today++;
  }
  return { ids, today };
}

export type StrongStoryOutcome =
  | { status: "off" | "none" | "daily_limit" | "quiet" | "no_devices" }
  | { status: "sent"; storyIds: number[] };

export async function alertStrongStories(now: Date = new Date()): Promise<StrongStoryOutcome> {
  const s = await getSettings();
  const cfg = s.notifications.strongStories;
  if (!cfg.enabled) return { status: "off" };

  const line = Math.max(await topScoreCutoff(), s.schedule.minScoreToShortlist);
  const fresh = await getDb()
    .select({ id: schema.stories.id, title: schema.stories.title, score: schema.stories.score })
    .from(schema.stories)
    .where(and(eq(schema.stories.status, "new"), gte(schema.stories.score, line), gte(schema.stories.scoredAt, new Date(now.getTime() - FRESH_MS))))
    .orderBy(desc(schema.stories.score), desc(schema.stories.id))
    .limit(50);
  if (fresh.length === 0) return { status: "none" };

  const history = await alertHistory(now);
  const due = fresh.filter((r) => !history.ids.has(r.id));
  if (due.length === 0) return { status: "none" };
  if (history.today >= cfg.maxPerDay) return { status: "daily_limit" };

  const shown = due.slice(0, MAX_IN_ONE);
  const top = shown[0]!;
  const title = due.length === 1 ? `Strong story: ${clip(top.title, 70)}` : `${due.length} strong stories just came in`;
  const body =
    due.length === 1
      ? `Scored ${top.score}. Open the inbox to write about it now, or leave it for the next shortlist.`
      : `Top: ${clip(top.title, 100)} (${top.score}). Open the inbox to look.`;

  const out = await pushNotify(
    { type: "shortlist", title, body, url: "/inbox?view=top", tag: "strong-stories", actions: [{ action: "open", title: "Open", url: "/inbox?view=top" }] },
    { now },
  );
  if (out.quiet) return { status: "quiet" };
  if (out.sent === 0 && out.skipped === 0 && out.failed === 0 && out.removed === 0) return { status: "no_devices" };

  const storyIds = due.map((r) => r.id);
  await recordEvent({ type: "story.alerted", at: now, data: { storyIds, line, sent: out.sent, skipped: out.skipped } });
  logger.info({ storyIds, line }, "strong story alert sent");
  return { status: "sent", storyIds };
}
