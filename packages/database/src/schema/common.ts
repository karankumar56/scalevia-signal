import { sql, type SQLChunk } from "drizzle-orm";
import { text, timestamp } from "drizzle-orm/pg-core";

export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** PostgreSQL `text[]` with an empty default, spelled once. */
export const textArray = (name: string) =>
  text(name).array().notNull().default(sql`'{}'::text[]`);

/**
 * How far apart two clocks may be before a timestamp ordering rule calls it a contradiction.
 *
 * The API and the research workers are separate processes, and in the deployment this product targets
 * they are separate machines (`docs/architecture.md`), so a start time and a queue time can be written
 * by different clocks. Without a tolerance, a few seconds of NTP drift would refuse a legitimate write;
 * with it, the checks still catch an hour of nonsense.
 */
export const clockSkew = sql`interval '60 seconds'`;

/**
 * True only when the column holds a non-blank value — written so that NULL fails the rule.
 *
 * A `CHECK` is satisfied unless its expression is FALSE, and `length(trim(NULL)) > 0` is NULL. So a
 * constraint of the shape `this state OR that column is stated` passes silently on the row it exists
 * to catch, which is the opposite of what an honesty rule is for. Measured on the live server; the
 * first version of three campaign/job checks was void in exactly this way.
 */
export const stated = (column: SQLChunk) => sql`coalesce(length(trim(${column})), 0) > 0`;
