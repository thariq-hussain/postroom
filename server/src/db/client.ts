import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadConfig } from "../config.js";
import * as schema from "./schema.js";

export type DB = NodePgDatabase<typeof schema>;

let pool: pg.Pool | undefined;
let db: DB | undefined;

export function getPool(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: loadConfig().DATABASE_URL, max: 10 });
  return pool;
}

export function getDb(): DB {
  if (!db) db = drizzle(getPool(), { schema });
  return db;
}

export async function runMigrations(): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/db -> ../../drizzle ; dist/db -> ../../drizzle
  const folder = path.resolve(here, "../../drizzle");
  await migrate(getDb(), { migrationsFolder: folder });
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
  db = undefined;
}

export { schema };
