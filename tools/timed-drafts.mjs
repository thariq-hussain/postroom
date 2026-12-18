// Times three test drafts on your server, one after another. Run inside the app container:
//   docker exec -i postroom node --input-type=module - < timed-drafts.mjs
// Picks the top shortlisted stories (the same as tapping Pick), waits for each draft to finish,
// and prints step timings. DRY_RUN stays on; nothing is approved or posted. Prints no secrets.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { startQueue, stopQueue } from "file:///app/dist/jobs/queue.js";
import { pickStory } from "file:///app/dist/pipeline/pick.js";
import { getDb, closeDb } from "file:///app/dist/db/client.js";
import * as schema from "file:///app/dist/db/schema.js";

const RUNS = 3, LIMIT_MS = 20 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (String(process.env.DRY_RUN).toLowerCase() !== "true") { console.log("STOP: DRY_RUN is not true"); process.exit(2); }
await startQueue();
const db = getDb();
const out = [];
for (let n = 1; n <= RUNS; n++) {
  const [story] = await db.select({ id: schema.stories.id, title: schema.stories.title }).from(schema.stories)
    .where(eq(schema.stories.status, "shortlisted")).orderBy(desc(schema.stories.score)).limit(1);
  if (!story) { out.push({ run: n, error: "no shortlisted story" }); break; }
  const t0 = Date.now();
  const postId = await pickStory(story.id, "web");
  let post, steps = [], timedOut = false;
  while (Date.now() - t0 < LIMIT_MS) {
    await sleep(3000);
    [post] = await db.select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, postId));
    steps = await db.select().from(schema.postSteps).where(eq(schema.postSteps.postId, postId)).orderBy(asc(schema.postSteps.position));
    const busy = steps.some((s) => s.state === "pending" || s.state === "active");
    // A job waiting for its automatic retry still counts as running, so a run is only read once it has settled.
    const { rows } = await db.execute(sql`select count(*)::int as n from pgboss.job
      where data->>'postId' = ${String(postId)} and state in ('created', 'retry', 'active')`);
    const queued = Number(rows?.[0]?.n ?? 0) > 0;
    if (post && post.status !== "drafting" && !busy && !queued) break;
  }
  timedOut = Date.now() - t0 >= LIMIT_MS;
  const end = Math.max(...steps.map((s) => (s.endedAt ? +s.endedAt : 0)), 0);
  const firstDraft = steps.filter((s) => s.key.startsWith("variant_") && s.endedAt).map((s) => +s.endedAt).sort()[0];
  out.push({
    run: n, postId, story: story.title.slice(0, 70), status: post?.status,
    totalSec: Math.round(((end || Date.now()) - t0) / 1000),
    firstPlatformReadySec: firstDraft ? Math.round((firstDraft - t0) / 1000) : null,
    timedOut,
    steps: steps.map((s) => ({ step: s.label, state: s.state,
      sec: s.startedAt && s.endedAt ? Math.round((+s.endedAt - +s.startedAt) / 1000) : null,
      note: s.state === "failed" ? (s.detail ?? "").slice(0, 120) : (s.detail ?? "").slice(0, 40) })),
  });
  console.log(JSON.stringify(out[out.length - 1]));
}
const done = out.filter((r) => r.status === "in_review");
console.log(JSON.stringify({ summary: { runs: out.length, finished: done.length, averageSec: done.length ? Math.round(done.reduce((a, r) => a + r.totalSec, 0) / done.length) : null } }));
await stopQueue(); await closeDb(); process.exit(0);
