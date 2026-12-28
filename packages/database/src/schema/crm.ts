import { sql } from "drizzle-orm";
import type { AnyPgColumn, ForeignKeyBuilder, UpdateDeleteAction } from "drizzle-orm/pg-core";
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
import { clockSkew, stated, timestamptz } from "./common";
import { crmStageKindEnum } from "./enums";
import { sameWorkspaceLeadKey } from "./lead";
import { appUser, tenantColumns, tenantScopeKey } from "./tenancy";

/**
 * The board a workspace runs: its pipelines, their stages, and the deals standing in them.
 *
 * Specification §11 asks for "independent pipelines for different teams and industries", which is what
 * makes this three tables rather than a stage enum. A pipeline is a user's choice about how to read their
 * own prospects, so it is stored data and not code — and the rules that decide whether a row may exist are
 * the interesting ones: a board nobody can name twice, a stage nobody can slot twice, and a deal whose
 * outcome agrees with what it claims to be worth.
 */

/**
 * Foreign key onto a pipeline, pinned to the tenant's own workspace.
 *
 * Same reasoning as `sameWorkspaceEvidenceKey`: the workspace column travels with the reference, so another
 * tenant's pipeline id is a violation rather than a plausible-looking row.
 */
export const sameWorkspacePipelineKey = (
  name: string,
  columns: [AnyPgColumn, AnyPgColumn],
  onDelete: UpdateDeleteAction = "restrict",
): ForeignKeyBuilder =>
  foreignKey({
    name,
    columns,
    foreignColumns: [crmPipeline.workspaceId, crmPipeline.id],
  }).onUpdate("no action").onDelete(onDelete);

/**
 * A sales board: a named set of stages a workspace moves deals through.
 *
 * `is_default` exists because opening a deal needs a destination and the interface should not make the user
 * choose their usual board every time. Exactly one per workspace, enforced by a partial unique index rather
 * than by a transaction trick: two sessions each promoting a different pipeline collide on the index, and
 * the loser finds out instead of both silently becoming the default.
 */
export const crmPipeline = pgTable("crm_pipeline", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  name: text("name").notNull(),
  /** Which team or industry this board is for. Free text, and deliberately not an enum nobody has chosen yet. */
  description: text("description"),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  archivedAt: timestamptz("archived_at"),
}, (table) => [
  // Two boards called "Agency pipeline" cannot be told apart in a dropdown, and a case-variant is not a
  // different name. Same spelling as the company domain rule: unique on the folded value, not the raw one.
  uniqueIndex("crm_pipeline_name_within_workspace")
    .on(table.workspaceId, sql`lower(${table.name})`),
  uniqueIndex("crm_pipeline_one_default_per_workspace")
    .on(table.workspaceId)
    .where(sql`${table.isDefault}`),
  unique("crm_pipeline_workspace_id_pair").on(table.workspaceId, table.id),
  tenantScopeKey("crm_pipeline_scope_fk", [table.organizationId, table.workspaceId]),
  check("crm_pipeline_name_not_blank", stated(table.name)),
  check("crm_pipeline_name_within_cap", sql`length(${table.name}) <= 120`),
  check(
    "crm_pipeline_description_within_cap",
    sql`${table.description} IS NULL OR length(${table.description}) <= 1000`,
  ),
]);

/**
 * One column of one board.
 *
 * `kind` is what a stage *does* to the numbers — still in the pipeline, won, or lost — and it is a column
 * rather than a name match because "Lost", "Disqualified" and "No budget" are all words a user may type and
 * only some of them end a deal. `position` is the reading order, and gaps are allowed: moving a stage from
 * slot 4 to slot 9 should not require rewriting every stage below it, which is a concurrent-write problem
 * this table does not need.
 */
export const crmStage = pgTable("crm_stage", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  pipelineId: uuid("pipeline_id").notNull(),
  name: text("name").notNull(),
  kind: crmStageKindEnum("kind").notNull().default("open"),
  position: integer("position").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  // A board with two stages in slot 3 renders in an order nobody chose.
  uniqueIndex("crm_stage_position_within_pipeline")
    .on(table.workspaceId, table.pipelineId, table.position),
  uniqueIndex("crm_stage_name_within_pipeline")
    .on(table.workspaceId, table.pipelineId, sql`lower(${table.name})`),
  index("crm_stage_pipeline_position_idx").on(table.pipelineId, table.position),
  // The three-column key `crm_deal` points at. A stage is addressed by its pipeline *and* its id, so a deal
  // cannot name a stage from another board — see `crm_deal` for why that is worth a column of redundancy.
  unique("crm_stage_workspace_pipeline_id_key").on(table.workspaceId, table.pipelineId, table.id),
  tenantScopeKey("crm_stage_scope_fk", [table.organizationId, table.workspaceId]),
  // Cascade: a stage is a label on a board, not a record of anything that happened, so deleting a pipeline
  // takes its empty columns with it. `crm_deal` restricts against the stage, so a stage holding deals
  // refuses the whole deletion instead.
  sameWorkspacePipelineKey(
    "crm_stage_pipeline_fk",
    [table.workspaceId, table.pipelineId],
    "cascade",
  ),
  check("crm_stage_name_not_blank", stated(table.name)),
  check("crm_stage_name_within_cap", sql`length(${table.name}) <= 120`),
  check("crm_stage_position_non_negative", sql`${table.position} >= 0`),
]);

/**
 * An opportunity: one lead being worked towards a sale, on one board.
 *
 * The deal stores `pipeline_id` even though `stage_id` already implies it. That redundancy buys two things
 * the specification asks for directly. It makes the stage reference a three-column key, so moving a deal to
 * a stage in another team's board is a foreign-key violation rather than a rule a future caller has to
 * remember; and it makes "one live opportunity per lead per pipeline" expressible as an index, which is what
 * lets two teams each work the same company in their own board without double-counting it in one.
 *
 * Stages never move between pipelines, and nothing here offers it: a stage that changed board would take
 * its deals' `pipeline_id` out of agreement with its own, which is the one reason to regret the column.
 *
 * `amount_minor_units` is nullable with no paired `data_status` column, unlike a researched fact. The
 * "unknown is explicit" rule exists because a missing *finding* has several causes worth distinguishing.
 * A missing deal value has one: the user never said (§11's "sales pipeline value when user supplied"), and
 * a status column next to it would only offer a second way to say the same thing.
 */
export const crmDeal = pgTable("crm_deal", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  leadId: uuid("lead_id").notNull(),
  pipelineId: uuid("pipeline_id").notNull(),
  stageId: uuid("stage_id").notNull(),
  amountMinorUnits: integer("amount_minor_units"),
  currency: text("currency"),
  /** The person who opened it. A deal arrives from a conversation, never from a crawler. */
  openedByUserId: uuid("opened_by_user_id").notNull(),
  wonAt: timestamptz("won_at"),
  lostAt: timestamptz("lost_at"),
  lossReason: text("loss_reason"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  // One live opportunity per lead per board. Two open deals on the same company would report the pipeline
  // value twice — the same inflation the one-lead-per-campaign rule prevents on the research side, for the
  // same reason. Closed deals are unconstrained: re-engaging last year's won account opens a new one.
  uniqueIndex("crm_deal_one_open_per_lead_within_pipeline")
    .on(table.workspaceId, table.pipelineId, table.leadId)
    .where(sql`${table.wonAt} IS NULL AND ${table.lostAt} IS NULL`),
  // What the board reads: the open deals in one column. Partial, because the closed ones are the long tail
  // and a report over them filters on timestamps instead.
  index("crm_deal_pipeline_open_idx").on(table.workspaceId, table.pipelineId, table.stageId)
    .where(sql`${table.wonAt} IS NULL AND ${table.lostAt} IS NULL`),
  // `stage_id` and `lead_id` each carry a `restrict` foreign key, and PostgreSQL checks the child side with
  // a scan unless it has an index to use. A deleted lead or stage is rare; making it slow is the cheaper
  // mistake, but not by much, and both sides get one.
  index("crm_deal_stage_idx").on(table.stageId),
  index("crm_deal_lead_idx").on(table.leadId),
  unique("crm_deal_workspace_id_pair").on(table.workspaceId, table.id),
  tenantScopeKey("crm_deal_scope_fk", [table.organizationId, table.workspaceId]),
  // `restrict` on both ends, which is the point of the pair. Losing a lead or a stage because something
  // above them was deleted is data loss: a deal is a claim about money.
  sameWorkspaceLeadKey("crm_deal_lead_fk", [table.workspaceId, table.leadId]),
  foreignKey({
    name: "crm_deal_stage_fk",
    columns: [table.workspaceId, table.pipelineId, table.stageId],
    foreignColumns: [crmStage.workspaceId, crmStage.pipelineId, crmStage.id],
  }).onUpdate("no action").onDelete("restrict"),
  foreignKey({
    name: "crm_deal_pipeline_fk",
    columns: [table.workspaceId, table.pipelineId],
    foreignColumns: [crmPipeline.workspaceId, crmPipeline.id],
  }).onUpdate("no action").onDelete("restrict"),
  // Restrict rather than set-null: an anonymous deal cannot be explained to the customer later, and a
  // person who leaves must have their opportunities handed over rather than erased.
  foreignKey({
    name: "crm_deal_opened_by_user_fk",
    columns: [table.openedByUserId],
    foreignColumns: [appUser.id],
  }).onUpdate("no action").onDelete("restrict"),

  // --- the value the reports aggregate ---------------------------------------

  // A price without a currency is not a number, and a currency without a price answers no question. Both
  // arrive together or not at all.
  check(
    "crm_deal_amount_pairing",
    sql`(${table.amountMinorUnits} IS NULL) = (${table.currency} IS NULL)`,
  ),
  // A negative opportunity is a refund or a correction, and neither belongs on a sales board; both are
  // money movements, which this table does not claim to record.
  check("crm_deal_amount_non_negative", sql`${table.amountMinorUnits} IS NULL OR ${table.amountMinorUnits} >= 0`),
  check("crm_deal_currency_iso", sql`${table.currency} IS NULL OR ${table.currency} ~ '^[A-Z]{3}$'`),

  // --- the outcome -----------------------------------------------------------

  // Won and lost are two answers to the same question, so a row holding both timestamps is counted in both
  // the revenue figure and the loss figure at once.
  check("crm_deal_outcome_exclusive", sql`${table.wonAt} IS NULL OR ${table.lostAt} IS NULL`),
  // "Lost" without a reason is the one CRM field that teaches the user nothing, and the specification's
  // honesty rules are about exactly this kind of blank. `stated()`, so a NULL reason fails the rule instead
  // of silently satisfying it.
  check("crm_deal_lost_explained", sql`${table.lostAt} IS NULL OR ${stated(table.lossReason)}`),
  check(
    "crm_deal_loss_reason_within_cap",
    sql`${table.lossReason} IS NULL OR length(${table.lossReason}) <= 4000`,
  ),
  // An outcome cannot predate the opportunity it closes. The tolerance is between machines, not inside one.
  check(
    "crm_deal_won_after_creation",
    sql`${table.wonAt} IS NULL OR ${table.wonAt} >= ${table.createdAt} - ${clockSkew}`,
  ),
  check(
    "crm_deal_lost_after_creation",
    sql`${table.lostAt} IS NULL OR ${table.lostAt} >= ${table.createdAt} - ${clockSkew}`,
  ),
  // A reason without a loss is a note dressed as one: `loss_reason` belongs to a closed deal, and leaving
  // it behind on a reopened row would show a justification for an outcome that is not there.
  check(
    "crm_deal_reason_needs_outcome",
    sql`${table.lossReason} IS NULL OR ${table.lostAt} IS NOT NULL`,
  ),
]);

export type CrmPipelineRow = typeof crmPipeline.$inferSelect;
export type CrmStageRow = typeof crmStage.$inferSelect;
export type CrmDealRow = typeof crmDeal.$inferSelect;
