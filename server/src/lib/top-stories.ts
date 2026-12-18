import { isNotNull, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";

/** A story at or above this always counts as top scoring. */
export const TOP_SCORE = 85;
/** Below this a story never counts as top scoring, however few stories there are. */
export const TOP_FLOOR = 50;
/** Top scoring is the best tenth of the stories there are, by the same score shown on each card. */
export const TOP_SHARE = 0.1;

/**
 * The score a story needs to count as top scoring. Postroom's scores rarely pass 85 (the model's
 * judgement is weighted 0.8), so a fixed 85 left the view empty. Use the score that the best tenth
 * of scored stories reach, kept between TOP_FLOOR and TOP_SCORE.
 */
export async function topScoreCutoff(): Promise<number> {
  const [row] = await getDb()
    .select({ p: sql<number | null>`percentile_disc(${1 - TOP_SHARE}) within group (order by ${schema.stories.score})` })
    .from(schema.stories)
    .where(isNotNull(schema.stories.score));
  const p = row?.p == null ? null : Number(row.p);
  if (p == null || !Number.isFinite(p)) return TOP_SCORE;
  return Math.min(TOP_SCORE, Math.max(TOP_FLOOR, p));
}
