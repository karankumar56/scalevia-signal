import { sql } from "drizzle-orm";
import type { AnyPgColumn, UpdateDeleteAction } from "drizzle-orm/pg-core";
import {
  boolean,
  check,
  ForeignKeyBuilder,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sameWorkspaceCampaignKey } from "./campaign";
import { clockSkew, stated, timestamptz } from "./common";
import { sameWorkspaceCompanyKey } from "./company";
import { leadOriginEnum, leadStatusEnum, scoreDimensionEnum } from "./enums";
import { sameWorkspaceEvidenceKey } from "./evidence";
import { researchJob } from "./job";
import { appUser, tenantColumns, tenantScopeKey } from "./tenancy";

/** Statuses that put a lead in front of the sales side, and therefore need a number behind them. */
const RANKED = sql`('qualified', 'priority', 'nurture', 'contacted', 'converted')`;

/** Statuses that are a *decision* about a lead rather than a step in researching it. */
const DECIDED = sql`('disqualified', 'duplicate')`;

/** The two columns travelling with a reference, as `pairKeyTo` needs them. */
type PairReference = {
  readonly columns: [AnyPgColumn, AnyPgColumn];
  readonly foreignColumns: [AnyPgColumn, AnyPgColumn];
};

/**
 * A composite foreign key whose target table is declared further down this file.
 *
 * `lead` names the score version it is showing and `lead_score_version` names the lead it belongs to,
 * so the two references need each other's columns and neither table can be built first. `foreignKey()`
 * reads its columns eagerly; the builder it wraps takes a function and resolves it when the migrator
 * reads the schema, by which point both tables exist. Kept to the two columns every reference here
 * carries, because a bare id would accept another tenant's row.
 */
const pairKeyTo = (
  name: string,
  reference: () => PairReference,
  onDelete: UpdateDeleteAction,
): ForeignKeyBuilder =>
  new ForeignKeyBuilder(
    () => ({ name, ...reference() }),
    { onUpdate: "no action", onDelete },
  );

/**
 * A business the user is being shown, with its status and the score that put it there.
 *
 * The lead is deliberately not a copy of the company: `entity_id` points at the canonical record, so
 * campaigns that both surface the same firm can disagree about status and score while agreeing about
 * what the firm *is*. That is the specification's deduplication promise expressed as a schema choice.
 *
 * What is stored here is provenance and judgement. `origin` with `campaign_id` and `created_by_job_id`
 * answer "where did this come from"; `decision_reason` with `decided_by_user_id` answer "who dropped it
 * and why"; `score_version_id` answers "why is it ranked where it is". A lead whose answers are missing
 * is refused by the constraints below instead of being displayed as a confident row.
 */
export const lead = pgTable("lead", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  entityId: uuid("entity_id").notNull(),
  /** Null for a lead nobody researched. Required for one that claims to have been. */
  campaignId: uuid("campaign_id"),
  createdByJobId: uuid("created_by_job_id"),
  origin: leadOriginEnum("origin").notNull().default("research"),
  status: leadStatusEnum("status").notNull().default("discovered"),
  /** The person who put the lead in the workspace, as opposed to the one who later dropped it. */
  addedByUserId: uuid("added_by_user_id"),
  scoreVersionId: uuid("score_version_id"),
  /** The surviving lead this one was folded into. Only ever set with status `duplicate`. */
  duplicateOfLeadId: uuid("duplicate_of_lead_id"),
  decidedByUserId: uuid("decided_by_user_id"),
  decisionReason: text("decision_reason"),
  decidedAt: timestamptz("decided_at"),
  firstContactedAt: timestamptz("first_contacted_at"),
  convertedAt: timestamptz("converted_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  // One company per campaign. A campaign that found the same firm twice would otherwise report two
  // leads against its budget and hand the user a list they cannot act on.
  uniqueIndex("lead_entity_within_campaign")
    .on(table.workspaceId, table.campaignId, table.entityId)
    .where(sql`${table.campaignId} IS NOT NULL`),
  // …and one hand-entered lead per company, so a typed-in duplicate cannot hold the same list slot twice.
  uniqueIndex("lead_entity_without_campaign")
    .on(table.workspaceId, table.entityId)
    .where(sql`${table.campaignId} IS NULL`),
  index("lead_scope_status_idx").on(table.workspaceId, table.status, table.createdAt),
  index("lead_entity_idx").on(table.entityId),
  index("lead_campaign_idx").on(table.campaignId),
  unique("lead_workspace_id_pair").on(table.workspaceId, table.id),
  tenantScopeKey("lead_scope_fk", [table.organizationId, table.workspaceId]),
  // `restrict`, unlike the contact channels that cascade away with their company: a lead carries the
  // user's own work — statuses, decisions, scoring — so losing it because a company row disappeared is
  // data loss nobody asked for. Deleting a company has to deal with its leads deliberately.
  sameWorkspaceCompanyKey("lead_entity_fk", [table.workspaceId, table.entityId]),
  sameWorkspaceCampaignKey("lead_campaign_fk", [table.workspaceId, table.campaignId]),
  foreignKey({
    name: "lead_created_by_job_fk",
    columns: [table.workspaceId, table.createdByJobId],
    foreignColumns: [researchJob.workspaceId, researchJob.id],
  }).onUpdate("no action").onDelete("restrict"),
  // An author that forgot who they were is not an author, so erasure has to touch the lead first.
  foreignKey({
    name: "lead_added_by_user_fk",
    columns: [table.addedByUserId],
    foreignColumns: [appUser.id],
  }).onUpdate("no action").onDelete("restrict"),
  foreignKey({
    name: "lead_decided_by_user_fk",
    columns: [table.decidedByUserId],
    foreignColumns: [appUser.id],
  }).onUpdate("no action").onDelete("restrict"),
  // Self-reference through the workspace pair: a duplicate names a survivor that exists in this workspace.
  foreignKey({
    name: "lead_duplicate_of_lead_fk",
    columns: [table.workspaceId, table.duplicateOfLeadId],
    foreignColumns: [table.workspaceId, table.id],
  }).onUpdate("no action").onDelete("restrict"),
  // Restricted rather than cascading: the score a lead is currently ranked on cannot be deleted out
  // from under it. Scoring history is removed by removing the lead, which is where the cascade lives.
  pairKeyTo("lead_score_version_fk", (): PairReference => ({
    columns: [table.workspaceId, table.scoreVersionId],
    foreignColumns: [leadScoreVersion.workspaceId, leadScoreVersion.id],
  }), "restrict"),

  // --- provenance -------------------------------------------------------------

  // A lead that says research produced it has to name the campaign and the run that found it. "Found
  // in a campaign nobody searched" is the fabrication rule applied to a whole row.
  check(
    "lead_research_origin_needs_campaign",
    sql`${table.origin} <> 'research' OR ${table.campaignId} IS NOT NULL`,
  ),
  check(
    "lead_research_origin_needs_job",
    sql`${table.origin} <> 'research' OR ${table.createdByJobId} IS NOT NULL`,
  ),
  // Anything not researched came in through a person, so a hand-entered or imported lead is attributable.
  check(
    "lead_non_research_origin_has_author",
    sql`${table.origin} = 'research' OR ${table.addedByUserId} IS NOT NULL`,
  ),

  // --- status and what each state owes ---------------------------------------

  // The ranking rule: no lead reaches the sales side on an unscored row.
  check("lead_ranked_status_needs_score", sql`${table.status} NOT IN ${RANKED} OR ${table.scoreVersionId} IS NOT NULL`),
  // Dropping a lead has to say why. `stated()` rather than a bare length test, so a NULL reason is a
  // refusal instead of a silently satisfied rule.
  check("lead_disqualified_explained", sql`${table.status} <> 'disqualified' OR ${stated(table.decisionReason)}`),
  // A duplicate without a survivor is a disqualified lead wearing another label.
  check("lead_duplicate_names_survivor", sql`${table.status} <> 'duplicate' OR ${table.duplicateOfLeadId} IS NOT NULL`),
  check("lead_duplicate_not_self", sql`${table.duplicateOfLeadId} IS NULL OR ${table.duplicateOfLeadId} <> ${table.id}`),
  check("lead_decision_stamped", sql`${table.status} NOT IN ${DECIDED} OR ${table.decidedAt} IS NOT NULL`),
  // Either a person made the call or a documented job run did. An unattributed drop is not evidence.
  check(
    "lead_decision_attributed",
    sql`${table.status} NOT IN ${DECIDED} OR (${table.decidedByUserId} IS NOT NULL OR ${table.createdByJobId} IS NOT NULL)`,
  ),
  check(
    "lead_decision_reason_within_cap",
    sql`${table.decisionReason} IS NULL OR length(${table.decisionReason}) <= 4000`,
  ),
  check(
    "lead_decided_after_creation",
    sql`${table.decidedAt} IS NULL OR ${table.decidedAt} >= ${table.createdAt} - ${clockSkew}`,
  ),

  // --- contact history -------------------------------------------------------

  check("lead_contacted_needs_time", sql`${table.status} <> 'contacted' OR ${table.firstContactedAt} IS NOT NULL`),
  // `converted` is reachable only from `contacted` in the transition machine, so the row has to agree
  // with it: a conversion with no contact is a deal the product invented.
  check(
    "lead_converted_needs_contact_and_time",
    sql`${table.status} <> 'converted' OR (${table.firstContactedAt} IS NOT NULL AND ${table.convertedAt} IS NOT NULL)`,
  ),
  check(
    "lead_converted_after_contact",
    sql`${table.convertedAt} IS NULL OR ${table.firstContactedAt} IS NULL OR ${table.convertedAt} >= ${table.firstContactedAt} - ${clockSkew}`,
  ),
  check(
    "lead_contacted_after_creation",
    sql`${table.firstContactedAt} IS NULL OR ${table.firstContactedAt} >= ${table.createdAt} - ${clockSkew}`,
  ),
]);

/**
 * Foreign key that also pins a reference to a lead inside the tenant's own workspace.
 *
 * Same reasoning as `sameWorkspaceEvidenceKey`: the workspace column travels with the reference, so
 * another tenant's lead id is a violation rather than a plausible-looking row. The child tables below
 * cascade through it; `crm_deal` will restrict.
 */
export const sameWorkspaceLeadKey = (
  name: string,
  columns: [AnyPgColumn, AnyPgColumn],
  onDelete: UpdateDeleteAction = "restrict",
): ForeignKeyBuilder =>
  foreignKey({
    name,
    columns,
    foreignColumns: [lead.workspaceId, lead.id],
  }).onUpdate("no action").onDelete(onDelete);

/**
 * One computation of a lead's score, with the rules that produced it.
 *
 * Versions are rows and are append-only, exactly like `research_plan_version`: the screen has to be
 * able to say what a lead was ranked at last month and under which weighting, which a mutable column
 * could not. The lead's `score_version_id` says which one is current.
 *
 * Points are stored in tenths and weight shares in basis points — never floats, never `numeric`. `pg`
 * hands `numeric` back as a string, and a score that needs a cast on the way to a chart is a score
 * that gets rounded somewhere it should not be. A null `valueTenths` is the spec's "unknown": an
 * unrankable lead, which is never the same thing as a 0.
 */
export const leadScoreVersion = pgTable("lead_score_version", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  leadId: uuid("lead_id").notNull(),
  /** Which scoring code produced this. A number nobody can reproduce is not an explanation. */
  algorithmVersion: text("algorithm_version").notNull(),
  weightIcpFitBps: integer("weight_icp_fit_bps").notNull(),
  weightEvidenceConfidenceBps: integer("weight_evidence_confidence_bps").notNull(),
  weightOpportunityBps: integer("weight_opportunity_bps").notNull(),
  weightContactabilityBps: integer("weight_contactability_bps").notNull(),
  /** Composite points x 10. Null means the lead could not be ranked. */
  valueTenths: integer("value_tenths"),
  /** The integer the interface shows; checked against `valueTenths` below so it cannot drift. */
  displayValue: integer("display_value"),
  /** Share in basis points of the configured weighting that actually had evidence. */
  coverageBps: integer("coverage_bps").notNull(),
  /** Below this share no score is produced at all — the workspace's own floor. */
  minCoverageBps: integer("min_coverage_bps").notNull(),
  threshold: integer("threshold").notNull(),
  thresholdMet: boolean("threshold_met"),
  /** Required whenever `valueTenths` is null: an unranked lead has to say what was missing. */
  notRankableReason: text("not_rankable_reason"),
  computedAt: timestamptz("computed_at").notNull().defaultNow(),
}, (table) => [
  index("lead_score_version_lead_idx").on(table.leadId, table.computedAt),
  index("lead_score_version_scope_idx").on(table.workspaceId, table.computedAt),
  unique("lead_score_version_workspace_id_pair").on(table.workspaceId, table.id),
  tenantScopeKey("lead_score_version_scope_fk", [table.organizationId, table.workspaceId]),
  // Cascade, and the only place the lead-scoring link is pinned: the history belongs to the lead and
  // goes away with it. The pointer from `lead` is restricted, so a current score cannot be deleted.
  sameWorkspaceLeadKey("lead_score_version_lead_fk", [table.workspaceId, table.leadId], "cascade"),
  check("lead_score_algorithm_not_blank", stated(table.algorithmVersion)),
  check("lead_score_algorithm_within_cap", sql`length(${table.algorithmVersion}) <= 100`),
  // The weighting is part of the number: 60 points under 35/25/20/20 and under 10/10/40/40 are
  // different claims, so all four shares are stored and they have to add up to a whole.
  //
  // The whole is a band rather than an exact 10000 because `validateWeights` in `@scalevia/scoring`
  // accepts a config whose shares total 0.999 — a ±20 basis-point window is that tolerance plus the
  // rounding of four shares to whole basis points. Anything wider is a version that did not come from
  // a config anyone approved.
  check(
    "lead_score_weights_sum_to_whole",
    sql`${table.weightIcpFitBps} + ${table.weightEvidenceConfidenceBps} + ${table.weightOpportunityBps} + ${table.weightContactabilityBps} between 9980 and 10020`,
  ),
  check(
    "lead_score_weights_within_range",
    sql`${table.weightIcpFitBps} BETWEEN 0 AND 10000 AND ${table.weightEvidenceConfidenceBps} BETWEEN 0 AND 10000 AND ${table.weightOpportunityBps} BETWEEN 0 AND 10000 AND ${table.weightContactabilityBps} BETWEEN 0 AND 10000`,
  ),
  check("lead_score_value_within_range", sql`${table.valueTenths} IS NULL OR ${table.valueTenths} BETWEEN 0 AND 1000`),
  check("lead_score_display_within_range", sql`${table.displayValue} IS NULL OR ${table.displayValue} BETWEEN 0 AND 100`),
  check(
    "lead_score_display_pairing",
    sql`(${table.valueTenths} IS NULL) = (${table.displayValue} IS NULL)`,
  ),
  // The displayed number is the raw one rounded and nothing else. Showing 100 for a 92.4 lead is the
  // inflated metric the specification rules out.
  check(
    "lead_score_display_matches_value",
    sql`${table.valueTenths} IS NULL OR ${table.displayValue} = cast(round(${table.valueTenths} / 10.0) as integer)`,
  ),
  check("lead_score_coverage_within_range", sql`${table.coverageBps} BETWEEN 0 AND 10000`),
  check("lead_score_min_coverage_within_range", sql`${table.minCoverageBps} BETWEEN 0 AND 10000`),
  check("lead_score_threshold_within_range", sql`${table.threshold} BETWEEN 0 AND 100`),
  // Thin evidence cannot be ranked. `computeLeadScore` applies this gate in code; a row that
  // contradicts its own coverage figures is refused here as well.
  check(
    "lead_score_below_coverage_floor_unranked",
    sql`${table.coverageBps} >= ${table.minCoverageBps} OR ${table.valueTenths} IS NULL`,
  ),
  check(
    "lead_score_threshold_met_pairing",
    sql`(${table.valueTenths} IS NULL) = (${table.thresholdMet} IS NULL)`,
  ),
  // Whether the bar was cleared is arithmetic on the stored number, not a flag a caller may set.
  check(
    "lead_score_threshold_met_matches_value",
    sql`${table.valueTenths} IS NULL OR ${table.thresholdMet} = (${table.valueTenths} >= ${table.threshold} * 10)`,
  ),
  check("lead_score_unrankable_explained", sql`${table.valueTenths} IS NOT NULL OR ${stated(table.notRankableReason)}`),
  check(
    "lead_score_unrankable_reason_within_cap",
    sql`${table.notRankableReason} IS NULL OR length(${table.notRankableReason}) <= 2000`,
  ),
]);

/**
 * Foreign key onto a score version, workspace pinned, for the rows that explain it.
 *
 * Declared here rather than at the foot of the file because both child tables reference it while
 * building their own constraint lists.
 */
const sameWorkspaceScoreVersionKey = (
  name: string,
  columns: [AnyPgColumn, AnyPgColumn],
  onDelete: UpdateDeleteAction = "restrict",
): ForeignKeyBuilder =>
  foreignKey({
    name,
    columns,
    foreignColumns: [leadScoreVersion.workspaceId, leadScoreVersion.id],
  }).onUpdate("no action").onDelete(onDelete);

/**
 * One dimension of one score, out of the four in specification §8.
 *
 * A null `valueTenths` means the dimension was never assessed; 0 means it was assessed and came up
 * empty. Collapsing those two is the failure this table exists to prevent, because a firm nobody
 * looked into would rank alongside a firm looked into and rejected.
 *
 * All four rows are written together by `recordLeadScore`; the schema cannot insist that a set of
 * dimension rows is complete, and that is stated rather than papered over.
 */
export const leadScoreDimension = pgTable("lead_score_dimension", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  scoreVersionId: uuid("score_version_id").notNull(),
  dimension: scoreDimensionEnum("dimension").notNull(),
  valueTenths: integer("value_tenths"),
}, (table) => [
  // A dimension counted twice would be double-weighted in the composite, which `computeLeadScore`
  // only warns about. Here it is a refusal.
  uniqueIndex("lead_score_dimension_once_per_version").on(table.scoreVersionId, table.dimension),
  index("lead_score_dimension_version_idx").on(table.scoreVersionId),
  tenantScopeKey("lead_score_dimension_scope_fk", [table.organizationId, table.workspaceId]),
  sameWorkspaceScoreVersionKey("lead_score_dimension_version_fk", [table.workspaceId, table.scoreVersionId], "cascade"),
  check(
    "lead_score_dimension_value_within_range",
    sql`${table.valueTenths} IS NULL OR ${table.valueTenths} BETWEEN 0 AND 1000`,
  ),
]);

/**
 * One line of the written explanation behind a stored score.
 *
 * Specification §8 asks for an explainable number rather than a badge, and an explanation recomputed
 * at read time is not one — it changes when the code does. So every factor, the points it moved and
 * the evidence it rests on are stored as written, with `evidence_id` a real foreign key: a reason
 * citing evidence that does not exist is a broken promise, not a blank line.
 */
export const leadScoreReason = pgTable("lead_score_reason", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  scoreVersionId: uuid("score_version_id").notNull(),
  /** Null for a composite-level factor; set for a dimension's own reasoning. */
  dimension: scoreDimensionEnum("dimension"),
  /** The stable factor name, e.g. `industry_match`. Free prose goes in `detail`. */
  factor: text("factor").notNull(),
  /** Points moved, in tenths. Negative for a penalty. */
  contributionTenths: integer("contribution_tenths").notNull(),
  detail: text("detail").notNull(),
  /** Null means the factor cites nothing, which is a statement the interface has to show. */
  evidenceId: uuid("evidence_id"),
  /** Reading order, assigned by the writer, so the explanation cannot shuffle between loads. */
  position: integer("position").notNull(),
}, (table) => [
  uniqueIndex("lead_score_reason_position_once").on(table.scoreVersionId, table.position),
  index("lead_score_reason_dimension_idx").on(table.scoreVersionId, table.dimension),
  tenantScopeKey("lead_score_reason_scope_fk", [table.organizationId, table.workspaceId]),
  sameWorkspaceScoreVersionKey("lead_score_reason_version_fk", [table.workspaceId, table.scoreVersionId], "cascade"),
  sameWorkspaceEvidenceKey("lead_score_reason_evidence_fk", [table.workspaceId, table.evidenceId]),
  check("lead_score_reason_factor_not_blank", stated(table.factor)),
  check("lead_score_reason_factor_within_cap", sql`length(${table.factor}) <= 100`),
  check("lead_score_reason_detail_not_blank", stated(table.detail)),
  check("lead_score_reason_detail_within_cap", sql`length(${table.detail}) <= 2000`),
  // A single factor cannot move a 0-100 score by more than the scale, in either direction.
  check(
    "lead_score_reason_contribution_within_range",
    sql`${table.contributionTenths} BETWEEN -1000 AND 1000`,
  ),
  check("lead_score_reason_position_non_negative", sql`${table.position} >= 0`),
]);

export type LeadRow = typeof lead.$inferSelect;
export type LeadScoreVersionRow = typeof leadScoreVersion.$inferSelect;
export type LeadScoreDimensionRow = typeof leadScoreDimension.$inferSelect;
export type LeadScoreReasonRow = typeof leadScoreReason.$inferSelect;
