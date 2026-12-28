import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { boolean, check, foreignKey, index, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { timestamptz, textArray } from "./common";
import { dataStatusEnum } from "./enums";
import { sameWorkspaceEvidenceKey } from "./evidence";
import { tenantColumns, tenantScopeKey } from "./tenancy";

/**
 * A canonical company, and where the specification's central promise stops being a
 * convention: a field recorded as `confirmed` must reference an evidence row that exists in
 * the same workspace, and a field recorded as absent must not keep a stale value behind it.
 *
 * Only the website/domain claim is modelled so far. Phone, email, size and buying signals
 * arrive with their own `<field>_status` / `<field>_evidence_id` pairs following this exact
 * pattern, because the invariant is per-field — a company with a verified domain may still
 * have an unverified phone number.
 */
export const businessEntity = pgTable("business_entity", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  displayName: text("display_name").notNull(),
  /** Output of `normalizeCompanyName` in `@scalevia/domain`; a dedup key, not a display value. */
  normalizedName: text("normalized_name").notNull(),
  aliases: textArray("aliases"),
  /** Branches and brands stay separate rows linked to a parent; never merged away. */
  parentId: uuid("parent_id"),

  websiteUrl: text("website_url"),
  /** Output of `domainKey` in `@scalevia/domain`: registrable domain, no `www`. */
  domainKey: text("domain_key"),
  domainStatus: dataStatusEnum("domain_status").notNull().default("unknown"),
  domainEvidenceId: uuid("domain_evidence_id"),

  country: text("country"),
  city: text("city"),
  /** A merge candidate the resolver refused to settle; goes to human review, not auto-merged. */
  needsReview: boolean("needs_review").notNull().default(false),
  firstSeenAt: timestamptz("first_seen_at").notNull().defaultNow(),
  lastVerifiedAt: timestamptz("last_verified_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  index("business_entity_scope_idx").on(table.workspaceId, table.normalizedName),
  index("business_entity_domain_idx").on(table.domainKey),
  index("business_entity_review_idx").on(table.workspaceId, table.needsReview),
  // Referenced by the same-workspace foreign keys below and in `lead.ts`. A constraint rather than an
  // index, so it exists before the `ALTER TABLE ... ADD CONSTRAINT` statements run.
  unique("business_entity_workspace_id_pair").on(table.workspaceId, table.id),
  uniqueIndex("business_entity_domain_within_workspace")
    .on(table.workspaceId, table.domainKey)
    .where(sql`${table.domainKey} IS NOT NULL`),
  tenantScopeKey("business_entity_scope_fk", [table.organizationId, table.workspaceId]),
  foreignKey({
    name: "business_entity_parent_fk",
    columns: [table.parentId],
    foreignColumns: [table.id],
  }).onDelete("set null"),
  sameWorkspaceEvidenceKey("business_entity_domain_evidence_fk", [table.workspaceId, table.domainEvidenceId]),
  check("business_entity_display_name_not_blank", sql`length(trim(${table.displayName})) > 0`),
  check("business_entity_normalized_name_not_blank", sql`length(trim(${table.normalizedName})) > 0`),
  // The spine constraint: a confirmed domain with nothing behind it is a fabrication.
  check(
    "business_entity_confirmed_domain_needs_evidence",
    sql`${table.domainStatus} <> 'confirmed' OR ${table.domainEvidenceId} IS NOT NULL`,
  ),
  // The mirror image, so "we looked and found nothing" cannot sit beside a live value.
  check(
    "business_entity_absent_domain_has_no_value",
    sql`${table.domainStatus} NOT IN ('not_found', 'unknown') OR (${table.websiteUrl} IS NULL AND ${table.domainKey} IS NULL AND ${table.domainEvidenceId} IS NULL)`,
  ),
  // `estimated` and `inferred` are guesses; presenting one with a citation as though it were
  // read off the page is the opposite lie, so the pairing is refused here too.
  check(
    "business_entity_inferred_domain_uncited",
    sql`${table.domainStatus} NOT IN ('estimated', 'inferred') OR ${table.domainEvidenceId} IS NULL`,
  ),
]);

/**
 * Foreign key that also pins a reference to the company rows in the tenant's own workspace.
 *
 * Same reasoning as `sameWorkspaceEvidenceKey`: the workspace column travels with the reference, so
 * another tenant's company id is a violation rather than a plausible-looking row. It is exported
 * because `lead.ts` files leads against companies the same way.
 */
export const sameWorkspaceCompanyKey = (
  name: string,
  columns: [AnyPgColumn, AnyPgColumn],
  onDelete: "cascade" | "restrict" = "restrict",
) =>
  foreignKey({
    name,
    columns,
    foreignColumns: [businessEntity.workspaceId, businessEntity.id],
  })
    .onUpdate("no action")
    .onDelete(onDelete);

/**
 * A contact channel, held apart from the company so one business can carry several numbers
 * at different confidence — and so an email inferred from a name pattern can never be stored
 * as though a validation provider confirmed deliverability.
 */
export const businessContact = pgTable("business_contact", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  entityId: uuid("entity_id").notNull(),
  kind: text("kind").notNull(),
  value: text("value"),
  dataStatus: dataStatusEnum("data_status").notNull().default("unknown"),
  evidenceId: uuid("evidence_id"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  index("business_contact_entity_idx").on(table.entityId),
  index("business_contact_scope_idx").on(table.workspaceId, table.kind),
  check("business_contact_kind_allowed", sql`${table.kind} IN ('email', 'phone', 'address', 'social', 'website')`),
  // Carries the workspace with the company id: a contact filed in one workspace cannot be hung off a
  // company in another, which a bare `entity_id` foreign key would have allowed.
  sameWorkspaceCompanyKey(
    "business_contact_entity_fk",
    [table.workspaceId, table.entityId],
    "cascade",
  ),
  tenantScopeKey("business_contact_scope_fk", [table.organizationId, table.workspaceId]),
  sameWorkspaceEvidenceKey("business_contact_evidence_fk", [table.workspaceId, table.evidenceId]),
  check(
    "business_contact_confirmed_needs_evidence",
    sql`${table.dataStatus} <> 'confirmed' OR ${table.evidenceId} IS NOT NULL`,
  ),
  check(
    "business_contact_absent_has_no_value",
    sql`${table.dataStatus} NOT IN ('not_found', 'unknown') OR ${table.value} IS NULL`,
  ),
]);
