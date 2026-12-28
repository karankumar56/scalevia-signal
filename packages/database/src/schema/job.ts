import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { clockSkew, stated, timestamptz } from "./common";
import { sameWorkspaceCampaignKey } from "./campaign";
import { jobStageEnum, jobStatusEnum, queryRunStatusEnum } from "./enums";
import { tenantColumns, tenantScopeKey } from "./tenancy";

/**
 * One attempt at one stage of one campaign.
 *
 * The row is the resumability record, not the queue: BullMQ holds the work, this holds what
 * happened, so a worker that dies mid-campaign leaves a job in `running` that the next pass can
 * see rather than a silently missing stage.
 *
 * `idempotency_key` plus `attempt` is what makes a retry safe. Replaying the same key at the same
 * attempt is refused by a unique index, so a redelivered message cannot double-charge a provider
 * or duplicate a lead; a genuine second attempt differs in `attempt` and is recorded separately.
 */
export const researchJob = pgTable("research_job", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  campaignId: uuid("campaign_id").notNull(),
  stage: jobStageEnum("stage").notNull(),
  status: jobStatusEnum("status").notNull().default("queued"),
  attempt: integer("attempt").notNull().default(1),
  idempotencyKey: text("idempotency_key").notNull(),
  processed: integer("processed").notNull().default(0),
  /** Null when the stage cannot know its total, which is most stages the first time through. */
  total: integer("total"),
  message: text("message").notNull().default(""),
  error: text("error"),
  queuedAt: timestamptz("queued_at").notNull().defaultNow(),
  startedAt: timestamptz("started_at"),
  finishedAt: timestamptz("finished_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("research_job_idempotency_within_campaign").on(
    table.workspaceId,
    table.campaignId,
    table.idempotencyKey,
    table.attempt,
  ),
  index("research_job_scope_status_idx").on(table.workspaceId, table.status, table.queuedAt),
  index("research_job_campaign_stage_idx").on(table.campaignId, table.stage),
  unique("research_job_workspace_id_pair").on(table.workspaceId, table.id),
  tenantScopeKey("research_job_scope_fk", [table.organizationId, table.workspaceId]),
  sameWorkspaceCampaignKey("research_job_campaign_fk", [table.workspaceId, table.campaignId]),
  check("research_job_attempt_positive", sql`${table.attempt} >= 1`),
  check("research_job_idempotency_key_not_blank", sql`length(trim(${table.idempotencyKey})) > 0`),
  check("research_job_message_within_cap", sql`length(${table.message}) <= 500`),
  check("research_job_error_within_cap", sql`${table.error} IS NULL OR length(${table.error}) <= 2000`),
  check("research_job_processed_non_negative", sql`${table.processed} >= 0`),
  check("research_job_total_non_negative", sql`${table.total} IS NULL OR ${table.total} >= 0`),
  // Progress is a claim about work done; processing more than the stage knew about is a bug, and
  // publishing it as a percentage is how a worker hides it.
  check("research_job_processed_within_total", sql`${table.total} IS NULL OR ${table.processed} <= ${table.total}`),
  check(
    "research_job_finished_matches_state",
    sql`(${table.status} IN ('succeeded', 'partial', 'failed', 'cancelled')) = (${table.finishedAt} IS NOT NULL)`,
  ),
  check(
    "research_job_started_when_not_queued",
    sql`${table.status} = 'queued' OR ${table.startedAt} IS NOT NULL`,
  ),
  // A failure that does not say why is not a record of a failure. `partial` is included because
  // the shortfall is the only useful thing the row can carry.
  check(
    "research_job_incomplete_explained",
    sql`${table.status} NOT IN ('failed', 'partial') OR ${stated(table.error)}`,
  ),
  check(
    "research_job_finished_after_start",
    sql`${table.finishedAt} IS NULL OR ${table.startedAt} IS NULL OR ${table.finishedAt} >= ${table.startedAt} - ${clockSkew}`,
  ),
  check(
    "research_job_queued_before_start",
    sql`${table.startedAt} IS NULL OR ${table.startedAt} >= ${table.queuedAt} - ${clockSkew}`,
  ),
]);

/**
 * What was actually sent to a source, and what came back.
 *
 * This table exists for one rule: the product may not claim a source was searched when it was
 * not. `source_kind` on a lead or a cost line says where data came from; this says the query
 * really went out, when, and how many results returned. A source that was skipped — budget,
 * robots, an emergency disable — is a row with `refused` and a reason, so the gap is visible in
 * reporting instead of looking like a search that found nothing.
 */
export const sourceQueryRun = pgTable("source_query_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  campaignId: uuid("campaign_id").notNull(),
  jobId: uuid("job_id").notNull(),
  /** Slug of the connector, e.g. `brave-search`. Not a display name, so source health can group by it. */
  connectorId: text("connector_id").notNull(),
  queryText: text("query_text").notNull(),
  status: queryRunStatusEnum("status").notNull(),
  /** When the attempt resolved, whether it returned, was refused locally, or errored. */
  attemptedAt: timestamptz("attempted_at").notNull(),
  resultsCount: integer("results_count"),
  reason: text("reason"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
}, (table) => [
  index("source_query_run_campaign_idx").on(table.campaignId, table.attemptedAt),
  index("source_query_run_connector_idx").on(table.workspaceId, table.connectorId, table.attemptedAt),
  tenantScopeKey("source_query_run_scope_fk", [table.organizationId, table.workspaceId]),
  sameWorkspaceCampaignKey("source_query_run_campaign_fk", [table.workspaceId, table.campaignId]),
  foreignKey({
    name: "source_query_run_job_fk",
    columns: [table.workspaceId, table.jobId],
    foreignColumns: [researchJob.workspaceId, researchJob.id],
  }).onUpdate("no action").onDelete("restrict"),
  check("query_run_connector_not_blank", sql`length(trim(${table.connectorId})) > 0`),
  check("query_run_text_not_blank", sql`length(trim(${table.queryText})) > 0`),
  check("query_run_text_within_cap", sql`length(${table.queryText}) <= 500`),
  check("query_run_results_non_negative", sql`${table.resultsCount} IS NULL OR ${table.resultsCount} >= 0`),
  // The count belongs to a search that happened. "0 results" and "never sent" must not be the same row.
  check(
    "query_run_executed_has_count",
    sql`${table.status} <> 'executed' OR ${table.resultsCount} IS NOT NULL`,
  ),
  check(
    "query_run_unexecuted_has_no_count",
    sql`${table.status} = 'executed' OR ${table.resultsCount} IS NULL`,
  ),
  // A refusal without a reason reads as a provider problem rather than a policy decision.
  check(
    "query_run_refusal_explained",
    sql`${table.status} = 'executed' OR ${stated(table.reason)}`,
  ),
  check("query_run_reason_within_cap", sql`${table.reason} IS NULL OR length(${table.reason}) <= 2000`),
]);

export type ResearchJobRow = typeof researchJob.$inferSelect;
export type SourceQueryRunRow = typeof sourceQueryRun.$inferSelect;
