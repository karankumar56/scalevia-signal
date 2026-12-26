import { applyMigrations, closeDatabase, createDatabase } from "../packages/database/src/client";
import { databaseConfigured, loadEnvFile } from "../packages/database/src/test-support";

/**
 * Applies the migrations once, before any test file starts.
 *
 * Each live suite used to call `applyMigrations` itself. That function takes a blocking `pg_advisory_lock`
 * while holding a connection from its pool, so three suites starting at once meant two of them queued
 * behind a lock across a trans-pacific round trip — and the connection they were holding was one of five,
 * which is how tests inside the waiting suites started timing out with no shared state between them.
 * Migrating here removes the contention without slowing anything else down.
 *
 * The per-suite calls stay: they are what turns "the journal is ahead of the schema" into an error naming
 * the missing tables, and against a migrated database they cost one round trip.
 */
export default async (): Promise<void> => {
  loadEnvFile();
  if (!databaseConfigured()) return;

  const handle = createDatabase();
  try {
    await applyMigrations(handle);
  } finally {
    await closeDatabase(handle);
  }
};
