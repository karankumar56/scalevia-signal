import { sql } from "drizzle-orm";
import { text, timestamp } from "drizzle-orm/pg-core";

export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** PostgreSQL `text[]` with an empty default, spelled once. */
export const textArray = (name: string) =>
  text(name).array().notNull().default(sql`'{}'::text[]`);
