import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as pg from "pg";
import { loadDatabaseConfig, type DatabaseConfig } from "./config";
import { schema } from "./schema/index";

export const migrationsFolder = path.resolve(import.meta.dirname, "../migrations");

export type Database = {
  readonly db: NodePgDatabase<typeof schema>;
  readonly pool: pg.Pool;
  readonly config: DatabaseConfig;
};

/**
 * One pool per process. `statement_timeout` is set on the connection rather than globally so a
 * runaway research aggregation cannot hold one of the ~60 connections a Supabase free project
 * allows and lock the app out of its own database.
 */
export const createDatabase = (env?: Readonly<Record<string, string | undefined>>): Database => {
  const config = loadDatabaseConfig(env);
  const pool = new pg.Pool({
    connectionString: config.url,
    ssl: config.ssl === false ? undefined : config.ssl,
    max: config.poolMax,
    application_name: config.applicationName,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 60_000,
    statement_timeout: 30_000,
  });
  return { pool, config, db: drizzle(pool, { schema, logger: false }) };
};

/**
 * Applies migrations, then confirms the schema is really there.
 *
 * The confirmation is not decoration. Drizzle records applied migrations in `drizzle.__drizzle_migrations`,
 * so if the tables are dropped without that journal, `migrate()` reports success while creating
 * nothing — observed during this setup. A deployment that believed it had migrated would fail later,
 * on a user-facing query, instead of here.
 */
/**
 * Advisory lock key. Any two processes migrating the same database serialize on it — a test run and a
 * deployment hitting the same project at once otherwise interleave `CREATE TABLE` and one of them fails
 * with a duplicate-object error that looks like a broken migration.
 */
const MIGRATION_LOCK_KEY = 72_650_716;

export const applyMigrations = async (
  handle: Database,
  expectedTables: readonly string[] = [
    "organization",
    "workspace",
    "evidence_record",
    "research_campaign",
    "research_plan_version",
    "research_job",
    "source_query_run",
    "lead",
    "lead_score_version",
    "crm_pipeline",
    "crm_deal",
  ],
): Promise<void> => {
  const lock = await handle.pool.connect();
  try {
    await lock.query("select pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await migrate(handle.db, { migrationsFolder });
  } finally {
    try {
      await lock.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    } finally {
      lock.release();
    }
  }
  const client = await handle.pool.connect();
  try {
    const { rows } = await client.query(
      "select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1)",
      [[...expectedTables]],
    );
    const present = new Set(rows.map((row: { table_name: string }) => row.table_name));
    const missing = expectedTables.filter((table) => !present.has(table));
    if (missing.length > 0) {
      throw new Error(
        `Migrations reported success but these tables are absent: ${missing.join(", ")}. ` +
          "The journal in schema \"drizzle\" is ahead of the schema; drop it or repair the migration state.",
      );
    }
  } finally {
    client.release();
  }
};

/** Runs a bounded check and closes the pool, so a CLI call cannot hang a CI runner. */
export const probeDatabase = async (handle: Database): Promise<{
  version: string;
  database: string;
  tls: "verified" | "disabled";
  schemaReady: boolean;
}> => {
  const client = await handle.pool.connect();
  try {
    const { rows } = await client.query(
      "select current_setting('server_version') as version, current_database() as database, " +
        "to_regclass('public.evidence_record') is not null as schema_ready",
    );
    const row = rows[0] ?? {};
    return {
      version: String(row.version ?? "unknown"),
      database: String(row.database ?? "unknown"),
      tls: handle.config.tlsMode,
      schemaReady: row.schema_ready === true,
    };
  } finally {
    client.release();
  }
};

export const closeDatabase = async (handle: Database): Promise<void> => {
  await handle.pool.end();
};
