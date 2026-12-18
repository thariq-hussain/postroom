import { sql } from "drizzle-orm";
import { setConfigForTests } from "../config.js";
import { getDb, runMigrations } from "../db/client.js";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://postroom@localhost:54329/postroom_test";

let migrated = false;

/** Point the app at the test database, migrate once, and empty every table. */
export async function resetTestDb(): Promise<void> {
  setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, MEDIA_DIR: "/tmp/postroom-test-media" });
  if (!migrated) {
    await runMigrations();
    migrated = true;
  }
  await getDb().execute(sql`
    do $$ declare r record; begin
      for r in select tablename from pg_tables where schemaname = 'public' and tablename not like '__drizzle%' loop
        execute 'truncate table ' || quote_ident(r.tablename) || ' restart identity cascade';
      end loop;
    end $$;`);
}
