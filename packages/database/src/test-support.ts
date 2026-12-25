import fs from "node:fs";
import path from "node:path";

/**
 * Loads the repository `.env` for the live-database test files.
 *
 * The tests must reach the same database the application does, and nothing here belongs in the shipped
 * client: `loadDatabaseConfig` takes an explicit environment object and never reads files itself. Values
 * already present in the process environment win, so CI secrets are not overwritten by a local file.
 */
export const loadEnvFile = (): void => {
  let dir = import.meta.dirname;
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = path.join(dir, ".env");
    if (fs.existsSync(candidate)) {
      for (const line of fs.readFileSync(candidate, "utf8").split(/\r?\n/)) {
        const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
        const key = match?.[1];
        const value = match?.[2];
        if (key !== undefined && value !== undefined && process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
      return;
    }
    dir = path.dirname(dir);
  }
};

/** True when a real database is reachable, which is the only way row-level security can be tested. */
export const databaseConfigured = (): boolean =>
  (process.env.DATABASE_URL ?? "").trim().length > 0;

/** A skipped suite must not read as a passed one, so the gap is stated on every run without a database. */
export const warnWithoutDatabase = (suite: string, guarantees: string): void => {
  if (!databaseConfigured()) {
    console.warn(`[${suite}] DATABASE_URL is unset: ${guarantees} are NOT verified by this run.`);
  }
};
