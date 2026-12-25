import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { boolean, check, foreignKey, index, integer, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { timestamptz, textArray } from "./common";
import { dataStatusEnum, sourceKindEnum } from "./enums";
import { tenantColumns, tenantScopeKey } from "./tenancy";

/**
 * The spine. Every asserted business fact points here, so a claim shown in the UI can be
 * traced to a page that was actually retrieved.
 *
 * `publishedAt` is never backfilled from `retrievedAt`. A two-year-old directory entry
 * rendered as current information is the failure this product exists to avoid, so the two
 * stay separate columns and publication date remains nullable.
 */
export const evidenceRecord = pgTable("evidence_record", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  url: text("url").notNull(),
  /** Registrable domain from `domainKey` in `@scalevia/domain`; indexed for reuse and dedup. */
  domain: text("domain").notNull(),
  sourceName: text("source_name").notNull(),
  sourceKind: sourceKindEnum("source_kind").notNull(),
  retrievedAt: timestamptz("retrieved_at").notNull(),
  publishedAt: timestamptz("published_at"),
  /** Verbatim supporting text, truncated. Not a paraphrase. */
  excerpt: text("excerpt").notNull(),
  /** Which field this supports, e.g. `business_phone`. */
  fieldName: text("field_name").notNull(),
  dataStatus: dataStatusEnum("data_status").notNull(),
  /**
   * Basis points, 0..10000. An integer keeps the value exact; `numeric(5,4)` arrives
   * through `pg` as a string and invites float casts.
   */
  confidenceBps: integer("confidence_bps").notNull(),
  /**
   * Provider-imposed conditions surfaced to the user. `no-storage` is what the Brave base
   * plan requires, and it drives `expiresAt` rather than a manual cleanup job.
   */
  restrictions: textArray("restrictions"),
  storagePermitted: boolean("storage_permitted").notNull().default(true),
  expiresAt: timestamptz("expires_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
}, (table) => [
  index("evidence_scope_idx").on(table.workspaceId, table.fieldName),
  index("evidence_domain_idx").on(table.domain),
  index("evidence_expiry_idx").on(table.expiresAt),
  // Referenced by the same-workspace foreign keys in `company.ts`. A constraint rather than an
  // index, so it exists before the `ALTER TABLE ... ADD CONSTRAINT` statements run.
  unique("evidence_record_workspace_id_pair").on(table.workspaceId, table.id),
  tenantScopeKey("evidence_record_scope_fk", [table.organizationId, table.workspaceId]),
  check("evidence_url_not_blank", sql`length(trim(${table.url})) > 0`),
  check("evidence_confidence_range", sql`${table.confidenceBps} BETWEEN 0 AND 10000`),
  check("evidence_excerpt_not_blank", sql`length(trim(${table.excerpt})) > 0`),
  check("evidence_excerpt_within_cap", sql`length(${table.excerpt}) <= 4000`),
  check("evidence_field_name_not_blank", sql`length(trim(${table.fieldName})) > 0`),
  // An absence is still a claim about a page — "the contact page lists no phone" is
  // evidence — so `excerpt` stays required and `dataStatus` records the absence.
  check("evidence_expiry_after_retrieval", sql`${table.expiresAt} IS NULL OR ${table.expiresAt} > ${table.retrievedAt}`),
  // Data the provider forbids us to keep must have a deletion deadline.
  check("evidence_unstorageable_must_expire", sql`${table.storagePermitted} OR ${table.expiresAt} IS NOT NULL`),
]);

/**
 * Foreign key that also pins the tenant: referencing `evidence_record (workspace_id, id)`
 * means a row can only cite evidence stored in its own workspace. A bare `evidence_id` key
 * would accept another tenant's identifier, which reads as a valid trace while being
 * somebody else's research.
 *
 * Deletion is restricted rather than cascading or set-null: expiring an evidence row must
 * not silently turn a cited fact into an uncited one, so the retention job clears the
 * reference first. `ON DELETE SET NULL` could not be used here regardless — it would null
 * `workspace_id`, which is part of the tenant scope.
 */
export const sameWorkspaceEvidenceKey = (
  name: string,
  columns: [AnyPgColumn, AnyPgColumn],
) =>
  foreignKey({
    name,
    columns,
    foreignColumns: [evidenceRecord.workspaceId, evidenceRecord.id],
  })
    .onUpdate("no action")
    .onDelete("restrict");

export type EvidenceRecordRow = typeof evidenceRecord.$inferSelect;
