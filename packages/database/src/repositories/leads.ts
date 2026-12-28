import { allowedLeadTransitions, canTransitionLead } from "@scalevia/domain";
import {
  asCampaignId,
  asCompanyId,
  asEvidenceId,
  asJobId,
  asLeadId,
  asLeadScoreVersionId,
  type CampaignId,
  type CompanyId,
  type EvidenceId,
  type JobId,
  type LeadId,
  type LeadScoreVersionId,
} from "@scalevia/shared";
import { classifyDatabaseError } from "../constraint-errors";
import { leadOriginEnum, leadStatusEnum, scoreDimensionEnum } from "../schema/enums";
import type { TenantSession } from "../session";

/**
 * Writing leads and their scoring, against the real rules in `../schema/lead.ts`.
 *
 * Two kinds of rule meet here. The transition machine lives in `@scalevia/domain` and cannot be a
 * `CHECK`, because a row constraint cannot see the value being replaced — so it is enforced here, and
 * the row it lands on is then checked by the database. What each status *owes* (a disqualified lead
 * needs a reason, a ranked lead needs a score) is a constraint, so nothing here pre-validates it: the
 * caller finds out from PostgreSQL, with a named reason, the same way every other refusal in this
 * package works.
 */

export type LeadStatus = (typeof leadStatusEnum.enumValues)[number];
export type LeadOrigin = (typeof leadOriginEnum.enumValues)[number];
export type ScoreDimension = (typeof scoreDimensionEnum.enumValues)[number];

/** Declaration order, so a score always writes its four dimension rows in the same sequence. */
const DIMENSIONS = scoreDimensionEnum.enumValues;

export type NewLead = {
  readonly entityId: CompanyId;
  readonly origin: LeadOrigin;
  /** Required by the schema for `research`, refused by it for nothing else; the type cannot say so. */
  readonly campaignId?: CampaignId;
  readonly createdByJobId?: JobId;
  readonly addedByUserId?: string;
  /** Defaults to `discovered`. An imported list can arrive already researched. */
  readonly status?: LeadStatus;
};

export type LeadRecord = {
  readonly id: LeadId;
  readonly entityId: CompanyId;
  readonly campaignId: CampaignId | null;
  readonly createdByJobId: JobId | null;
  readonly origin: LeadOrigin;
  readonly status: LeadStatus;
  readonly addedByUserId: string | null;
  readonly scoreVersionId: LeadScoreVersionId | null;
  readonly duplicateOfLeadId: LeadId | null;
  readonly decidedByUserId: string | null;
  readonly decisionReason: string | null;
  readonly decidedAt: Date | null;
  readonly firstContactedAt: Date | null;
  readonly convertedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The four weighting shares, in basis points, exactly as the scoring config states them. */
export type ScoreWeights = {
  readonly icpFit: number;
  readonly evidenceConfidence: number;
  readonly opportunity: number;
  readonly contactability: number;
};

export type ScoreReasonInput = {
  readonly factor: string;
  readonly contributionTenths: number;
  readonly detail: string;
  /** Set only when this line explains one dimension; a composite factor leaves it out. */
  readonly dimension?: ScoreDimension;
  readonly evidenceId?: EvidenceId;
};

export type NewLeadScore = {
  readonly leadId: LeadId;
  readonly algorithmVersion: string;
  readonly weights: ScoreWeights;
  /** Points x 10. Null is the honest outcome for a lead with too little evidence to rank. */
  readonly valueTenths: number | null;
  readonly coverageBps: number;
  readonly minCoverageBps: number;
  readonly threshold: number;
  /** Required when `valueTenths` is null, and refused by the schema if it is blank. */
  readonly notRankableReason?: string;
  /** All four dimensions, with null for the ones that were never assessed. */
  readonly dimensions: Readonly<Record<ScoreDimension, number | null>>;
  /** Non-empty: a stored number without a written explanation is the badge the spec rejects. */
  readonly reasons: readonly [ScoreReasonInput, ...ScoreReasonInput[]];
};

export type ScoreVersionRecord = {
  readonly id: LeadScoreVersionId;
  readonly leadId: LeadId;
  readonly algorithmVersion: string;
  readonly weights: ScoreWeights;
  readonly valueTenths: number | null;
  readonly displayValue: number | null;
  readonly coverageBps: number;
  readonly minCoverageBps: number;
  readonly threshold: number;
  readonly thresholdMet: boolean | null;
  readonly notRankableReason: string | null;
  readonly computedAt: Date;
};

export type ScoreDimensionRecord = {
  readonly dimension: ScoreDimension;
  readonly valueTenths: number | null;
};

export type ScoreReasonRecord = {
  readonly dimension: ScoreDimension | null;
  readonly factor: string;
  readonly contributionTenths: number;
  readonly detail: string;
  readonly evidenceId: EvidenceId | null;
  readonly position: number;
};

/** One score as stored: the number, the four dimensions behind it, and the written reasons. */
export type LeadScoreRecord = {
  readonly version: ScoreVersionRecord;
  readonly dimensions: readonly ScoreDimensionRecord[];
  readonly reasons: readonly ScoreReasonRecord[];
};

type LeadColumns = {
  id: string;
  entity_id: string;
  campaign_id: string | null;
  created_by_job_id: string | null;
  origin: string;
  status: string;
  added_by_user_id: string | null;
  score_version_id: string | null;
  duplicate_of_lead_id: string | null;
  decided_by_user_id: string | null;
  decision_reason: string | null;
  decided_at: Date | null;
  first_contacted_at: Date | null;
  converted_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type ScoreColumns = {
  id: string;
  lead_id: string;
  algorithm_version: string;
  weight_icp_fit_bps: number;
  weight_evidence_confidence_bps: number;
  weight_opportunity_bps: number;
  weight_contactability_bps: number;
  value_tenths: number | null;
  display_value: number | null;
  coverage_bps: number;
  min_coverage_bps: number;
  threshold: number;
  threshold_met: boolean | null;
  not_rankable_reason: string | null;
  computed_at: Date;
};

type DimensionColumns = { dimension: string; value_tenths: number | null };

type ReasonColumns = {
  dimension: string | null;
  factor: string;
  contribution_tenths: number;
  detail: string;
  evidence_id: string | null;
  position: number;
};

const LEAD_READ = `id, entity_id, campaign_id, created_by_job_id, origin, status, added_by_user_id,
  score_version_id, duplicate_of_lead_id, decided_by_user_id, decision_reason, decided_at,
  first_contacted_at, converted_at, created_at, updated_at`;

const SCORE_READ = `id, lead_id, algorithm_version, weight_icp_fit_bps, weight_evidence_confidence_bps,
  weight_opportunity_bps, weight_contactability_bps, value_tenths, display_value, coverage_bps,
  min_coverage_bps, threshold, threshold_met, not_rankable_reason, computed_at`;

/** Most id columns are nullable, and a stored absence has to stay distinguishable from a bad read. */
const brand = <T>(raw: string | null, as: (raw: string) => T): T | null =>
  raw === null ? null : as(raw);

const asLead = (column: LeadColumns): LeadRecord => ({
  id: asLeadId(column.id),
  entityId: asCompanyId(column.entity_id),
  campaignId: brand(column.campaign_id, asCampaignId),
  createdByJobId: brand(column.created_by_job_id, asJobId),
  origin: column.origin as LeadOrigin,
  status: column.status as LeadStatus,
  addedByUserId: column.added_by_user_id,
  scoreVersionId: brand(column.score_version_id, asLeadScoreVersionId),
  duplicateOfLeadId: brand(column.duplicate_of_lead_id, asLeadId),
  decidedByUserId: column.decided_by_user_id,
  decisionReason: column.decision_reason,
  decidedAt: column.decided_at,
  firstContactedAt: column.first_contacted_at,
  convertedAt: column.converted_at,
  createdAt: column.created_at,
  updatedAt: column.updated_at,
});

const asScore = (column: ScoreColumns): ScoreVersionRecord => ({
  id: asLeadScoreVersionId(column.id),
  leadId: asLeadId(column.lead_id),
  algorithmVersion: column.algorithm_version,
  weights: {
    icpFit: column.weight_icp_fit_bps,
    evidenceConfidence: column.weight_evidence_confidence_bps,
    opportunity: column.weight_opportunity_bps,
    contactability: column.weight_contactability_bps,
  },
  valueTenths: column.value_tenths,
  displayValue: column.display_value,
  coverageBps: column.coverage_bps,
  minCoverageBps: column.min_coverage_bps,
  threshold: column.threshold,
  thresholdMet: column.threshold_met,
  notRankableReason: column.not_rankable_reason,
  computedAt: column.computed_at,
});

/**
 * Reads the two lists that explain one score version, in the order they were written.
 *
 * Dimensions come back in declaration order rather than insertion order so the four rows always render
 * as the same four lines; reasons keep their stored `position`, which is what the writer chose.
 */
const readScore = async (
  session: TenantSession,
  version: ScoreVersionRecord,
): Promise<LeadScoreRecord> => {
  const dimensions = await session.query<DimensionColumns>(
    `select dimension, value_tenths from lead_score_dimension
      where score_version_id = $1 order by array_position($2::score_dimension[], dimension)`,
    [version.id, [...DIMENSIONS]],
  );
  const reasons = await session.query<ReasonColumns>(
    `select dimension, factor, contribution_tenths, detail, evidence_id, position from lead_score_reason
      where score_version_id = $1 order by position`,
    [version.id],
  );
  return {
    version,
    dimensions: dimensions.map((row) => ({
      dimension: row.dimension as ScoreDimension,
      valueTenths: row.value_tenths,
    })),
    reasons: reasons.map((row) => ({
      dimension: row.dimension === null ? null : (row.dimension as ScoreDimension),
      factor: row.factor,
      contributionTenths: row.contribution_tenths,
      detail: row.detail,
      evidenceId: brand(row.evidence_id, asEvidenceId),
      position: row.position,
    })),
  };
};

/**
 * A move the record does not permit.
 *
 * Reported rather than swallowed, because the interface needs to say *why* a button was refused, and
 * `allowed` is what it shows in the menu of statuses that were available instead.
 */
export class LeadStatusTransitionError extends Error {
  override readonly name = "LeadStatusTransitionError";
  readonly from: LeadStatus;
  readonly to: LeadStatus;
  readonly allowed: readonly LeadStatus[];

  constructor(from: LeadStatus, to: LeadStatus) {
    super(
      `a lead in ${from} cannot become ${to} — allowed next: ` +
        (allowedLeadTransitions(from).length === 0 ? "nothing, it is final" : allowedLeadTransitions(from).join(", ")),
    );
    this.from = from;
    this.to = to;
    this.allowed = allowedLeadTransitions(from);
  }
}

/** Creates a lead in its starting status. The tenant columns come from the session, never from the caller. */
export const createLead = async (session: TenantSession, input: NewLead): Promise<LeadRecord> => {
  try {
    const rows = await session.query<LeadColumns>(
      `insert into lead
         (organization_id, workspace_id, entity_id, campaign_id, created_by_job_id, origin, status,
          added_by_user_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning ${LEAD_READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.entityId,
        input.campaignId ?? null,
        input.createdByJobId ?? null,
        input.origin,
        input.status ?? "discovered",
        input.addedByUserId ?? null,
      ],
    );
    const stored = rows[0];
    if (stored === undefined) {
      throw new Error("lead accepted the insert and returned no row");
    }
    return asLead(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

export const findLead = async (
  session: TenantSession,
  leadId: LeadId,
): Promise<LeadRecord | undefined> => {
  try {
    const rows = await session.query<LeadColumns>(
      `select ${LEAD_READ} from lead where id = $1`,
      [leadId],
    );
    const found = rows[0];
    return found === undefined ? undefined : asLead(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Leads in one status, newest first, within an optional campaign.
 *
 * Capped at 100 like every other list in this package until keyset pagination lands — an uncapped read
 * is a query whose cost grows with the customer's success.
 */
export const listLeads = async (
  session: TenantSession,
  filter: { readonly status?: LeadStatus; readonly campaignId?: CampaignId } = {},
): Promise<readonly LeadRecord[]> => {
  try {
    const rows = await session.query<LeadColumns>(
      `select ${LEAD_READ} from lead
        where ($1::lead_status is null or status = $1)
          and ($2::uuid is null or campaign_id = $2)
        order by created_at desc, id
        limit 100`,
      [filter.status ?? null, filter.campaignId ?? null],
    );
    return rows.map(asLead);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Moves a lead to another status, if the machine allows it.
 *
 * The row is locked while the decision is made: two people acting on the same lead at the same moment
 * must not both pass their own transition check against the status the other one has already replaced.
 * The timestamp columns follow the target status, and everything each status owes is left to the
 * constraints, so a move that is illegal for a reason this file cannot see is still refused.
 */
export const moveLeadStatus = async (
  session: TenantSession,
  input: {
    readonly leadId: LeadId;
    readonly to: LeadStatus;
    /** When the change happened, for a worker reporting one it performed earlier. */
    readonly at?: Date;
    readonly reason?: string;
    readonly decidedByUserId?: string;
    readonly duplicateOfLeadId?: LeadId;
  },
): Promise<LeadRecord | undefined> => {
  try {
    const rows = await session.query<LeadColumns>(
      `select ${LEAD_READ} from lead where id = $1 for update`,
      [input.leadId],
    );
    const current = rows[0];
    if (current === undefined) return undefined;
    if (!canTransitionLead(current.status as LeadStatus, input.to)) {
      throw new LeadStatusTransitionError(current.status as LeadStatus, input.to);
    }
    // Which columns the target status fills in is decided here rather than in the SQL: a parameter reused
    // inside `case when $2 in ('disqualified', 'duplicate')` gets one type from `status = $2` and another
    // from the bare literals, and PostgreSQL refuses the statement as "inconsistent types deduced".
    const decides = input.to === "disqualified" || input.to === "duplicate";
    const updated = await session.query<LeadColumns>(
      `update lead
          set status = $2,
              decision_reason = coalesce($3, decision_reason),
              decided_by_user_id = coalesce($4, decided_by_user_id),
              duplicate_of_lead_id = coalesce($5, duplicate_of_lead_id),
              decided_at = case when $6 then $9 else decided_at end,
              first_contacted_at = case when $7
                                        then coalesce(first_contacted_at, $9)
                                        else first_contacted_at end,
              converted_at = case when $8 then $9 else converted_at end,
              updated_at = now()
        where id = $1
        returning ${LEAD_READ}`,
      [
        input.leadId,
        input.to,
        input.reason ?? null,
        input.decidedByUserId ?? null,
        input.duplicateOfLeadId ?? null,
        decides,
        input.to === "contacted",
        input.to === "converted",
        // `now()` would be the database clock; the caller's stamp is what a worker reports, and the
        // schema's ordering checks forgive the difference between the two machines.
        input.at ?? new Date(),
      ],
    );
    const stored = updated[0];
    if (stored === undefined) {
      throw new Error("lead accepted the update and returned no row");
    }
    return asLead(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Removes a lead and, with it, every score version that explained it.
 *
 * The scoring rows cascade because they describe this lead and nothing else; the company, the campaign
 * and the job that found it do not, and the constraints refuse this call while any of them is needed
 * elsewhere rather than quietly taking them along.
 */
export const deleteLead = async (session: TenantSession, leadId: LeadId): Promise<boolean> => {
  try {
    const removed = await session.execute("delete from lead where id = $1", [leadId]);
    return removed > 0;
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Stores a computed score as a new version and makes it the lead's current one.
 *
 * The displayed integer and the threshold verdict are derived here rather than taken from the caller:
 * they are arithmetic on the stored points, and `lead_score_display_matches_value` and
 * `lead_score_threshold_met_matches_value` refuse a row that disagrees with its own number. Three
 * inserts and one update run inside the caller's session transaction, so a score that fails partway
 * leaves no half-explainable version behind.
 */
export const recordLeadScore = async (
  session: TenantSession,
  input: NewLeadScore,
): Promise<LeadScoreRecord> => {
  try {
    const valueTenths = input.valueTenths;
    const displayValue = valueTenths === null ? null : Math.max(0, Math.min(100, Math.round(valueTenths / 10)));
    const thresholdMet = valueTenths === null ? null : valueTenths >= input.threshold * 10;

    const inserted = await session.query<ScoreColumns>(
      `insert into lead_score_version
         (organization_id, workspace_id, lead_id, algorithm_version, weight_icp_fit_bps,
          weight_evidence_confidence_bps, weight_opportunity_bps, weight_contactability_bps,
          value_tenths, display_value, coverage_bps, min_coverage_bps, threshold, threshold_met,
          not_rankable_reason)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       returning ${SCORE_READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.leadId,
        input.algorithmVersion,
        input.weights.icpFit,
        input.weights.evidenceConfidence,
        input.weights.opportunity,
        input.weights.contactability,
        valueTenths,
        displayValue,
        input.coverageBps,
        input.minCoverageBps,
        input.threshold,
        thresholdMet,
        input.notRankableReason ?? null,
      ],
    );
    const stored = inserted[0];
    if (stored === undefined) {
      throw new Error("lead_score_version accepted the insert and returned no row");
    }
    const version = asScore(stored);

    // One row per dimension, in declaration order, including the ones nobody assessed — a missing row
    // and a row saying "unknown" must not be the same thing, so all four are always written.
    const dimensionRows = DIMENSIONS.map(
      (_, index) => `($1,$2,$3,$${index * 2 + 4},$${index * 2 + 5})`,
    );
    const dimensionParams = DIMENSIONS.flatMap((dimension) => [
      dimension,
      input.dimensions[dimension],
    ]);
    await session.execute(
      `insert into lead_score_dimension
         (organization_id, workspace_id, score_version_id, dimension, value_tenths)
       values ${dimensionRows.join(",")}`,
      [session.scope.organizationId, session.scope.workspaceId, version.id, ...dimensionParams],
    );

    const reasonRows = input.reasons.map(
      (_, index) =>
        `($${index * 9 + 1},$${index * 9 + 2},$${index * 9 + 3},$${index * 9 + 4},$${index * 9 + 5},` +
        `$${index * 9 + 6},$${index * 9 + 7},$${index * 9 + 8},$${index * 9 + 9})`,
    );
    const reasonParams = input.reasons.flatMap((reason, index) => [
      session.scope.organizationId,
      session.scope.workspaceId,
      version.id,
      reason.dimension ?? null,
      reason.factor,
      reason.contributionTenths,
      reason.detail,
      reason.evidenceId ?? null,
      index,
    ]);
    await session.execute(
      `insert into lead_score_reason
         (organization_id, workspace_id, score_version_id, dimension, factor, contribution_tenths,
          detail, evidence_id, position)
       values ${reasonRows.join(",")}`,
      reasonParams,
    );

    // Last, so the lead is never pointing at a version whose explanation is still incomplete.
    await session.execute(
      `update lead set score_version_id = $2, updated_at = now() where id = $1`,
      [input.leadId, version.id],
    );

    return readScore(session, version);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** The score a lead is currently ranked on, with its dimensions and reasons, or `undefined`. */
export const findCurrentLeadScore = async (
  session: TenantSession,
  leadId: LeadId,
): Promise<LeadScoreRecord | undefined> => {
  try {
    const found = await session.query<ScoreColumns>(
      `select ${SCORE_READ} from lead_score_version
        where lead_id = $1
          and id = (select score_version_id from lead where id = $1)`,
      [leadId],
    );
    const stored = found[0];
    return stored === undefined ? undefined : readScore(session, asScore(stored));
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** Every score this lead has had, newest first. Bounded at 100 like the other lists here. */
export const listLeadScoreVersions = async (
  session: TenantSession,
  leadId: LeadId,
): Promise<readonly ScoreVersionRecord[]> => {
  try {
    const rows = await session.query<ScoreColumns>(
      `select ${SCORE_READ} from lead_score_version
        where lead_id = $1 order by computed_at desc, id limit 100`,
      [leadId],
    );
    return rows.map(asScore);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};
