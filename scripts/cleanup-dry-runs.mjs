#!/usr/bin/env node
/**
 * Clears test and dry-run items out of Postroom: dry-run publications (queued, done or failed), the posts that only
 * ever went out as dry runs, dry-run newsletters, and the Activity lines of those dry runs. Runs inside the postroom
 * container (docker cp, then docker exec -u node -w /app postroom node /tmp/cleanup-dry-runs.mjs).
 *
 *   node cleanup-dry-runs.mjs           plan: print what would go and what stays, change nothing
 *   node cleanup-dry-runs.mjs --apply   delete it all in one transaction, then print the counts again
 *   --keep-posts                       keep those posts' text: clear their dry runs and approvals and put them back in review
 *
 * Always kept: posts imported from before Postroom (idempotency key "backfill:..."), every publication that ran live
 * (dry_run = false), posts that are still drafts or waiting for review, newsletters with a real Listmonk campaign,
 * settings, accounts, sources and stories. Prints ids, statuses, dates and titles only: no keys, tokens or body text.
 * Take a database backup before --apply.
 */
const APPLY = process.argv.includes("--apply");
const KEEP_POSTS = process.argv.includes("--keep-posts");
const { getPool, closeDb } = await import("/app/dist/db/client.js");
const pool = getPool();
const q = async (text, params = []) => (await pool.query(text, params)).rows;

/** Post statuses that only come after an approval: a post in one of these with no live publication was a test run. */
const PAST_APPROVAL = ["approved", "scheduled", "publishing", "published", "partially_published", "failed"];

const SQL = {
  pubs: `select p.id from publications p where p.dry_run = true and p.idempotency_key not like 'backfill:%'`,
  posts: `select po.id from posts po
          where po.status = any($1)
            and not exists (select 1 from publications p where p.post_id = po.id and (p.dry_run = false or p.idempotency_key like 'backfill:%'))`,
  newsletters: `select n.id from newsletters n
          where n.external_id like 'dry-run%' or (n.external_id is null and n.status in ('approved', 'sent', 'failed'))`,
};

async function plan() {
  const pubIds = (await q(SQL.pubs)).map((r) => r.id);
  const postIds = (await q(SQL.posts, [PAST_APPROVAL])).map((r) => r.id);
  const nlIds = (await q(SQL.newsletters)).map((r) => r.id);
  return { pubIds, postIds, nlIds };
}

async function report({ pubIds, postIds, nlIds }) {
  console.log("=== Publications that would go (dry runs), by status and platform");
  console.table(
    await q(
      `select status, platform, count(*)::int as n from publications where id = any($1) group by 1, 2 order by 1, 2`,
      [pubIds],
    ),
  );
  console.log(
    KEEP_POSTS
      ? "=== Posts that would go back to review (only ever ran as dry runs; text kept, dry runs and approvals cleared)"
      : "=== Posts that would go (only ever ran as dry runs), with everything attached to them",
  );
  console.table(
    await q(
      `select po.id, po.status, to_char(po.created_at, 'YYYY-MM-DD') as created, left(po.title, 60) as title,
              (select count(*)::int from publications p where p.post_id = po.id) as pubs
         from posts po where po.id = any($1) order by po.id`,
      [postIds],
    ),
  );
  console.log("=== Newsletters that would go (dry runs or never sent)");
  console.table(
    await q(
      `select id, status, week_start, left(subject, 60) as subject from newsletters where id = any($1) order by id`,
      [nlIds],
    ),
  );
  const ev = await q(
    `select type, count(*)::int as n from events
      where (type in ('publication.dry_run') and entity_id = any($1))
         or (type in ('newsletter.dry_run') and entity_id = any($2))
      group by 1`,
    [pubIds, nlIds],
  );
  console.log("=== Activity lines that would go (dry runs of the items above)");
  console.table(ev);

  console.log("=== What stays");
  console.table(
    await q(
      `select 'publication' as what, case when idempotency_key like 'backfill:%' then 'imported' when dry_run then 'dry run (kept)' else 'ran live' end as kind,
              status, count(*)::int as n
         from publications where not (id = any($1)) group by 2, 3
       union all
       select 'post', case when exists (select 1 from publications p where p.post_id = posts.id and p.idempotency_key like 'backfill:%') then 'imported' else 'made in Postroom' end,
              status, count(*)::int from posts where not (id = any($2)) group by 2, 3
       union all
       select 'newsletter', case when external_id ~ '^[0-9]+$' then 'Listmonk campaign' else 'no campaign' end, status, count(*)::int
         from newsletters where not (id = any($3)) group by 2, 3
       order by 1, 2, 3`,
      [pubIds, postIds, nlIds],
    ),
  );
}

let ids = await plan();
await report(ids);

if (!APPLY) {
  console.log("Plan only. Nothing was changed.");
} else {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const ev = await client.query(
      `delete from events where (type = 'publication.dry_run' and entity_id = any($1)) or (type = 'newsletter.dry_run' and entity_id = any($2))`,
      [ids.pubIds, ids.nlIds],
    );
    let postLine;
    if (KEEP_POSTS) {
      const pubs0 = await client.query(`delete from publications where id = any($1)`, [ids.pubIds]);
      const appr = await client.query(`update approvals set revoked_at = now() where post_id = any($1) and revoked_at is null`, [ids.postIds]);
      const back = await client.query(`update posts set status = 'in_review', error = null, updated_at = now() where id = any($1)`, [ids.postIds]);
      postLine = `${pubs0.rowCount} publications deleted, ${back.rowCount} posts back in review (${appr.rowCount} approvals cleared)`;
    } else {
      // Deleting a post cascades to its variants, approvals, assets, steps and publications (and their metrics).
      const posts = await client.query(`delete from posts where id = any($1)`, [ids.postIds]);
      const pubs = await client.query(`delete from publications where id = any($1)`, [ids.pubIds]);
      postLine = `${posts.rowCount} posts and ${pubs.rowCount} more publications deleted`;
    }
    const nls = await client.query(`delete from newsletters where id = any($1)`, [ids.nlIds]);
    await client.query("commit");
    console.log(`Done: ${postLine}, ${nls.rowCount} newsletters and ${ev.rowCount} Activity lines deleted.`);
  } catch (err) {
    await client.query("rollback");
    console.error(`Nothing was deleted: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    client.release();
  }
  console.log("=== After");
  ids = await plan();
  console.log(`Left: ${ids.pubIds.length} dry-run publications, ${ids.postIds.length} test-run posts, ${ids.nlIds.length} dry-run newsletters (should all be 0).`);
}
await closeDb();
