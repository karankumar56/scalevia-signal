import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { clockSkew, stated, timestamptz, textArray } from "./common";
import { campaignStatusEnum, researchDepthEnum } from "./enums";
import { tenantColumns, tenantScopeKey, appUser } from "./tenancy";

/**
 * A research campaign: a request for N businesses under an approved budget.
 *
 * The columns here are the ones that carry a promise. `budget_cap_minor_units` and
 * `approved_at` are what "no expensive unbounded research without authorization" becomes when
 * it is actually enforced, and `shortfall_reason` is what stops a run of 63 qualifying
 * businesses being reported against a request of 100 without saying so.
 *
 * Money is integer minor units, not `numeric` and never a float. `pg` hands `numeric` back as a
 * string, which is one cast away from a rounding error in a cost report. The cap is bounded by
 * `integer` at ~2.1 billion minor units, which is a research budget several orders of magnitude
 * above anything this product will approve; commercial revenue belongs in the billing provider,
 * not in this column.
 */
export const researchCampaign = pgTable("research_campaign", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  name: text("name").notNull(),
  status: campaignStatusEnum("status").notNull().default("draft"),
  /** What the user asked for. `qualified_count` is what was actually delivered against it. */
  requestedCount: integer("requested_count").notNull(),
  qualifiedCount: integer("qualified_count").notNull().default(0),
  budgetCurrency: text("budget_currency").notNull(),
  budgetCapMinorUnits: integer("budget_cap_minor_units").notNull(),
  spentMinorUnits: integer("spent_minor_units").notNull().default(0),
  approvedAt: timestamptz("approved_at"),
  /**
   * `restrict` on delete rather than `set null`: an approval that forgot who gave it is not an
   * approval. Account erasure has to deal with the campaign explicitly, which is the point.
   */
  approvedByUserId: uuid("approved_by_user_id"),
  startedAt: timestamptz("started_at"),
  completedAt: timestamptz("completed_at"),
  /** Populated whenever the run fell short of `requested_count`. Never left blank. */
  shortfallReason: text("shortfall_reason"),
  archived: boolean("archived").notNull().default(false),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  index("research_campaign_scope_status_idx").on(table.workspaceId, table.status),
  unique("research_campaign_workspace_id_pair").on(table.workspaceId, table.id),
  tenantScopeKey("research_campaign_scope_fk", [table.organizationId, table.workspaceId]),
  foreignKey({
    name: "research_campaign_approver_fk",
    columns: [table.approvedByUserId],
    foreignColumns: [appUser.id],
  }).onDelete("restrict"),
  check("campaign_name_not_blank", sql`length(trim(${table.name})) > 0`),
  check("campaign_name_within_cap", sql`length(${table.name}) <= 200`),
  check("campaign_requested_count_positive", sql`${table.requestedCount} > 0`),
  check("campaign_qualified_count_non_negative", sql`${table.qualifiedCount} >= 0`),
  check("campaign_budget_currency_iso", sql`${table.budgetCurrency} ~ '^[A-Z]{3}$'`),
  check("campaign_budget_cap_positive", sql`${table.budgetCapMinorUnits} > 0`),
  check("campaign_spent_non_negative", sql`${table.spentMinorUnits} >= 0`),
  // The budget is a ceiling, not an estimate the worker may exceed because it was already mid-campaign.
  check(
    "campaign_spent_within_budget",
    sql`${table.spentMinorUnits} <= ${table.budgetCapMinorUnits}`,
  ),
  // Approval is a state with a date and a person attached, so "someone said it was fine" is not
  // recoverable from the record either way.
  check(
    "campaign_approval_attributed",
    sql`(${table.approvedAt} IS NOT NULL) = (${table.approvedByUserId} IS NOT NULL)`,
  ),
  check(
    "campaign_executing_states_require_approval",
    sql`${table.status} NOT IN ('running', 'paused', 'completed', 'budget_exhausted') OR ${table.approvedAt} IS NOT NULL`,
  ),
  // Stronger than the status rule: spend itself is proof someone approved.
  check(
    "campaign_spend_requires_approval",
    sql`${table.spentMinorUnits} = 0 OR ${table.approvedAt} IS NOT NULL`,
  ),
  check(
    "campaign_approved_before_start",
    sql`${table.approvedAt} IS NULL OR ${table.startedAt} IS NULL OR ${table.startedAt} >= ${table.approvedAt} - ${clockSkew}`,
  ),
  // A finished campaign has an end date and an unfinished one does not, in both directions, so a
  // row cannot read as complete while a job is still running against it.
  check(
    "campaign_completion_matches_end_date",
    sql`(${table.status} IN ('completed', 'cancelled')) = (${table.completedAt} IS NOT NULL)`,
  ),
  check(
    "campaign_started_after_creation",
    sql`${table.startedAt} IS NULL OR ${table.startedAt} >= ${table.createdAt} - ${clockSkew}`,
  ),
  // The specification's honesty rule as a constraint: short of the target means saying why.
  check(
    "campaign_shortfall_explained",
    sql`${table.status} <> 'completed' OR ${table.qualifiedCount} >= ${table.requestedCount} OR ${stated(table.shortfallReason)}`,
  ),
  check(
    "campaign_shortfall_within_cap",
    sql`${table.shortfallReason} IS NULL OR length(${table.shortfallReason}) <= 4000`,
  ),
]);

/**
 * One approved version of a research plan.
 *
 * Versions are rows rather than a mutable column on the campaign because the product has to
 * answer, after the fact, what the user actually agreed to. A plan that was edited in place
 * after a campaign ran would make every cost recorded against it unverifiable.
 *
 * `search_queries` is the query list that was approved; the record of what was *sent* lives in
 * `source_query_run`, and the two are allowed to disagree — that difference is the audit.
 */
export const researchPlanVersion = pgTable("research_plan_version", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  campaignId: uuid("campaign_id").notNull(),
  version: integer("version").notNull(),
  summary: text("summary").notNull(),
  depth: researchDepthEnum("depth").notNull(),
  searchQueries: textArray("search_queries"),
  knownLimitations: textArray("known_limitations"),
  maxCompanies: integer("max_companies").notNull(),
  maxPages: integer("max_pages").notNull(),
  maxIterations: integer("max_iterations").notNull(),
  estimatedCurrency: text("estimated_currency").notNull(),
  estimatedLowMinorUnits: integer("estimated_low_minor_units").notNull(),
  estimatedCapMinorUnits: integer("estimated_cap_minor_units").notNull(),
  approvedAt: timestamptz("approved_at"),
  approvedByUserId: uuid("approved_by_user_id"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("research_plan_version_within_campaign").on(table.campaignId, table.version),
  index("research_plan_version_scope_idx").on(table.workspaceId, table.campaignId),
  tenantScopeKey("research_plan_version_scope_fk", [table.organizationId, table.workspaceId]),
  // Pins the plan to a campaign inside its own workspace; a bare campaign id would accept another
  // tenant's campaign and file the plan there.
  foreignKey({
    name: "research_plan_version_campaign_fk",
    columns: [table.workspaceId, table.campaignId],
    foreignColumns: [researchCampaign.workspaceId, researchCampaign.id],
  }).onUpdate("no action").onDelete("restrict"),
  foreignKey({
    name: "research_plan_version_approver_fk",
    columns: [table.approvedByUserId],
    foreignColumns: [appUser.id],
  }).onDelete("restrict"),
  check("research_plan_version_positive", sql`${table.version} > 0`),
  check("research_plan_summary_not_blank", sql`length(trim(${table.summary})) > 0`),
  check("research_plan_summary_within_cap", sql`length(${table.summary}) <= 8000`),
  // An empty query list is a plan that searches nothing, which the approval screen would misstate.
  check("research_plan_has_queries", sql`coalesce(array_length(${table.searchQueries}, 1), 0) > 0`),
  check("research_plan_no_blank_query", sql`array_position(${table.searchQueries}, '') IS NULL`),
  check(
    "research_plan_query_count_within_limit",
    sql`coalesce(array_length(${table.searchQueries}, 1), 0) <= 50`,
  ),
  check("research_plan_max_companies_positive", sql`${table.maxCompanies} > 0`),
  check("research_plan_max_pages_positive", sql`${table.maxPages} > 0`),
  check(
    "research_plan_iterations_capped",
    sql`${table.maxIterations} BETWEEN 1 AND 5`,
  ),
  check("research_plan_estimate_currency_iso", sql`${table.estimatedCurrency} ~ '^[A-Z]{3}$'`),
  check(
    "research_plan_estimate_non_negative",
    sql`${table.estimatedLowMinorUnits} >= 0 AND ${table.estimatedCapMinorUnits} >= 0`,
  ),
  // The low end of an estimate cannot exceed its own ceiling.
  check(
    "research_plan_estimate_ordered",
    sql`${table.estimatedLowMinorUnits} <= ${table.estimatedCapMinorUnits}`,
  ),
  check(
    "research_plan_approval_attributed",
    sql`(${table.approvedAt} IS NOT NULL) = (${table.approvedByUserId} IS NOT NULL)`,
  ),
]);

/**
 * Foreign key that also pins the campaign to the tenant's own workspace.
 *
 * Same reasoning as `sameWorkspaceEvidenceKey`: the workspace column travels with the reference,
 * so another tenant's campaign id is a violation instead of a plausible-looking row.
 */
export const sameWorkspaceCampaignKey = (
  name: string,
  columns: [AnyPgColumn, AnyPgColumn],
) =>
  foreignKey({
    name,
    columns,
    foreignColumns: [researchCampaign.workspaceId, researchCampaign.id],
  })
    .onUpdate("no action")
    .onDelete("restrict");

export type ResearchCampaignRow = typeof researchCampaign.$inferSelect;
export type ResearchPlanVersionRow = typeof researchPlanVersion.$inferSelect;
