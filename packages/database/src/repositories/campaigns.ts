import {
  asCampaignId,
  asPlanVersionId,
  type CampaignId,
  type PlanVersionId,
} from "@scalevia/shared";
import { classifyDatabaseError } from "../constraint-errors";
import type { TenantSession } from "../session";
import { campaignStatusEnum, researchDepthEnum } from "../schema/enums";

export type CampaignStatus = (typeof campaignStatusEnum.enumValues)[number];
export type ResearchDepth = (typeof researchDepthEnum.enumValues)[number];

/**
 * What a caller supplies to open a campaign.
 *
 * `requestedCount`, the budget cap and the currency are all required rather than optional: the whole
 * point of the table is that a campaign knows what it was asked for and what it was allowed to cost.
 * A nullable cap would let an unbounded run be recorded as if it had been approved.
 */
export type NewCampaign = {
  readonly name: string;
  readonly requestedCount: number;
  readonly budgetCurrency: string;
  readonly budgetCapMinorUnits: number;
  readonly approvedAt?: Date;
  readonly approvedByUserId?: string;
};

export type CampaignRow = {
  readonly id: CampaignId;
  readonly name: string;
  readonly status: CampaignStatus;
  readonly requestedCount: number;
  readonly qualifiedCount: number;
  readonly budgetCurrency: string;
  readonly budgetCapMinorUnits: number;
  readonly spentMinorUnits: number;
  readonly approvedAt: Date | null;
  readonly approvedByUserId: string | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly shortfallReason: string | null;
  readonly archived: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type NewPlanVersion = {
  readonly campaignId: CampaignId;
  readonly version: number;
  readonly summary: string;
  readonly depth: ResearchDepth;
  /** The queries the user was shown. What was *sent* is recorded separately in `source_query_run`. */
  readonly searchQueries: readonly string[];
  readonly maxCompanies: number;
  readonly maxPages: number;
  readonly maxIterations: number;
  readonly estimatedCurrency: string;
  readonly estimatedLowMinorUnits: number;
  readonly estimatedCapMinorUnits: number;
  readonly knownLimitations?: readonly string[];
};

export type PlanVersionRow = {
  readonly id: PlanVersionId;
  readonly campaignId: CampaignId;
  readonly version: number;
  readonly summary: string;
  readonly depth: ResearchDepth;
  readonly searchQueries: readonly string[];
  readonly knownLimitations: readonly string[];
  readonly maxCompanies: number;
  readonly maxPages: number;
  readonly maxIterations: number;
  readonly estimatedCurrency: string;
  readonly estimatedLowMinorUnits: number;
  readonly estimatedCapMinorUnits: number;
  readonly approvedAt: Date | null;
  readonly approvedByUserId: string | null;
  readonly createdAt: Date;
};

const CAMPAIGN_COLUMNS = `id, name, status, requested_count, qualified_count, budget_currency,
  budget_cap_minor_units, spent_minor_units, approved_at, approved_by_user_id, started_at,
  completed_at, shortfall_reason, archived, created_at, updated_at`;

const PLAN_COLUMNS = `id, campaign_id, version, summary, depth, search_queries, known_limitations,
  max_companies, max_pages, max_iterations, estimated_currency, estimated_low_minor_units,
  estimated_cap_minor_units, approved_at, approved_by_user_id, created_at`;

type CampaignColumns = {
  id: string;
  name: string;
  status: string;
  requested_count: number;
  qualified_count: number;
  budget_currency: string;
  budget_cap_minor_units: number;
  spent_minor_units: number;
  approved_at: Date | null;
  approved_by_user_id: string | null;
  started_at: Date | null;
  completed_at: Date | null;
  shortfall_reason: string | null;
  archived: boolean;
  created_at: Date;
  updated_at: Date;
};

type PlanColumns = {
  id: string;
  campaign_id: string;
  version: number;
  summary: string;
  depth: string;
  search_queries: string[];
  known_limitations: string[];
  max_companies: number;
  max_pages: number;
  max_iterations: number;
  estimated_currency: string;
  estimated_low_minor_units: number;
  estimated_cap_minor_units: number;
  approved_at: Date | null;
  approved_by_user_id: string | null;
  created_at: Date;
};

const asCampaign = (column: CampaignColumns): CampaignRow => ({
  id: asCampaignId(column.id),
  name: column.name,
  status: column.status as CampaignStatus,
  requestedCount: column.requested_count,
  qualifiedCount: column.qualified_count,
  budgetCurrency: column.budget_currency,
  budgetCapMinorUnits: column.budget_cap_minor_units,
  spentMinorUnits: column.spent_minor_units,
  approvedAt: column.approved_at,
  approvedByUserId: column.approved_by_user_id,
  startedAt: column.started_at,
  completedAt: column.completed_at,
  shortfallReason: column.shortfall_reason,
  archived: column.archived,
  createdAt: column.created_at,
  updatedAt: column.updated_at,
});

const asPlan = (column: PlanColumns): PlanVersionRow => ({
  id: asPlanVersionId(column.id),
  campaignId: asCampaignId(column.campaign_id),
  version: column.version,
  summary: column.summary,
  depth: column.depth as ResearchDepth,
  searchQueries: column.search_queries,
  knownLimitations: column.known_limitations,
  maxCompanies: column.max_companies,
  maxPages: column.max_pages,
  maxIterations: column.max_iterations,
  estimatedCurrency: column.estimated_currency,
  estimatedLowMinorUnits: column.estimated_low_minor_units,
  estimatedCapMinorUnits: column.estimated_cap_minor_units,
  approvedAt: column.approved_at,
  approvedByUserId: column.approved_by_user_id,
  createdAt: column.created_at,
});

/** Reads the single row a statement was meant to change, or reports that it changed nothing. */
const onlyRow = async <Row extends object>(
  session: TenantSession,
  sqlText: string,
  params: readonly unknown[],
): Promise<Row | undefined> => {
  const rows = await session.query<Row>(sqlText, params);
  return rows[0];
};

/**
 * A campaign that was approved by something else first.
 *
 * Approval is a compare-and-set, not a read-then-write: two researchers clicking approve at the same
 * moment must not produce two approvals, and the second one has to find out rather than silently
 * overwrite who approved what.
 */
export class CampaignNotApprovableError extends Error {
  override readonly name = "CampaignNotApprovableError";
}

/** Opens a campaign in `draft` unless the caller supplies the approval it already has. */
export const createCampaign = async (
  session: TenantSession,
  input: NewCampaign,
): Promise<CampaignRow> => {
  try {
    const stored = await onlyRow<CampaignColumns>(
      session,
      `insert into research_campaign
         (organization_id, workspace_id, name, requested_count, budget_currency,
          budget_cap_minor_units, approved_at, approved_by_user_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning ${CAMPAIGN_COLUMNS}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.name,
        input.requestedCount,
        input.budgetCurrency,
        input.budgetCapMinorUnits,
        input.approvedAt ?? null,
        input.approvedByUserId ?? null,
      ],
    );
    if (stored === undefined) {
      throw new Error("research_campaign accepted the insert and returned no row");
    }
    return asCampaign(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** One campaign, or undefined — another tenant's identifier reads as absent, not as a refusal. */
export const findCampaign = async (
  session: TenantSession,
  id: CampaignId,
): Promise<CampaignRow | undefined> => {
  try {
    const found = await onlyRow<CampaignColumns>(
      session,
      `select ${CAMPAIGN_COLUMNS} from research_campaign where id = $1`,
      [id],
    );
    return found === undefined ? undefined : asCampaign(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Campaigns in one status, newest first — or every status, when the caller names none.
 *
 * The status became optional rather than staying required because the screen this feeds is "my campaigns",
 * not "my drafts": a repository that *demands* a filter pushes the web app to call it six times and stitch
 * the results, which is a client-side loop that looks like a feature. Two consequences are asserted in
 * `execution.test.ts`: an absent filter really does return more than one status, and the ordering is by
 * creation time so a mixed listing cannot depend on enum sort order.
 *
 * Hard-capped at 100 until keyset pagination lands (docs/development-roadmap.md): an uncapped list is
 * a query whose cost grows with the customer's success, which is the wrong thing to discover in production.
 */
export const listCampaigns = async (
  session: TenantSession,
  filter: { readonly status?: CampaignStatus } = {},
): Promise<readonly CampaignRow[]> => {
  const params: unknown[] = [];
  let where = "";
  if (filter.status !== undefined) {
    params.push(filter.status);
    where = "where status = $1";
  }
  try {
    const rows = await session.query<CampaignColumns>(
      `select ${CAMPAIGN_COLUMNS} from research_campaign ${where} order by created_at desc limit 100`,
      params,
    );
    return rows.map(asCampaign);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** Records the plan the user is being asked to approve. `version` is unique per campaign. */
export const recordPlanVersion = async (
  session: TenantSession,
  input: NewPlanVersion,
): Promise<PlanVersionRow> => {
  try {
    const stored = await onlyRow<PlanColumns>(
      session,
      `insert into research_plan_version
         (organization_id, workspace_id, campaign_id, version, summary, depth, search_queries,
          known_limitations, max_companies, max_pages, max_iterations, estimated_currency,
          estimated_low_minor_units, estimated_cap_minor_units)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       returning ${PLAN_COLUMNS}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.campaignId,
        input.version,
        input.summary,
        input.depth,
        // Both lists are `not null default '{}'`; an explicit NULL overrides that default and the
        // insert is refused, so an absent limitation list is sent as an empty array.
        [...input.searchQueries],
        [...(input.knownLimitations ?? [])],
        input.maxCompanies,
        input.maxPages,
        input.maxIterations,
        input.estimatedCurrency,
        input.estimatedLowMinorUnits,
        input.estimatedCapMinorUnits,
      ],
    );
    if (stored === undefined) {
      throw new Error("research_plan_version accepted the insert and returned no row");
    }
    return asPlan(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** The plan a campaign ran under, by version number; `undefined` when that version was never recorded. */
export const findPlanVersion = async (
  session: TenantSession,
  campaignId: CampaignId,
  version: number,
): Promise<PlanVersionRow | undefined> => {
  try {
    const found = await onlyRow<PlanColumns>(
      session,
      `select ${PLAN_COLUMNS} from research_plan_version where campaign_id = $1 and version = $2`,
      [campaignId, version],
    );
    return found === undefined ? undefined : asPlan(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Every plan a campaign has been given, newest version first.
 *
 * This exists so an approval can be *asked for*. `approveCampaign` takes a version number chosen so a sibling
 * campaign's plan cannot be approved by accident, which means the caller has to be able to see the numbers that
 * belong to this campaign — a route without this listing would leave a client guessing, and a guessed version
 * that happens to exist is a plan approved that nobody was shown.
 *
 * Ordered newest first because the newest plan is the one awaiting a decision; the older ones are the history of
 * why it changed. Same 100-row cap as the campaign list.
 */
export const listPlanVersions = async (
  session: TenantSession,
  campaignId: CampaignId,
): Promise<readonly PlanVersionRow[]> => {
  try {
    const rows = await session.query<PlanColumns>(
      `select ${PLAN_COLUMNS} from research_plan_version
        where campaign_id = $1 order by version desc limit 100`,
      [campaignId],
    );
    return rows.map(asPlan);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Approves a campaign's plan and the campaign together, in one statement each.
 *
 * The two `approved_at` values are the same instant on purpose: a cost dispute later needs one
 * timestamp to point at, not two that might differ by a second. Both updates are conditional, so a
 * campaign already past `awaiting_approval` reports the conflict instead of having its approval
 * rewritten — and the campaign's own CHECK refuses the pair if only one of them lands.
 */
export const approveCampaign = async (
  session: TenantSession,
  input: {
    readonly campaignId: CampaignId;
    readonly planVersionId: PlanVersionId;
    readonly approvedByUserId: string;
    readonly approvedAt: Date;
  },
): Promise<CampaignRow> => {
  try {
    const planned = await session.execute(
      `update research_plan_version
          set approved_at = $2, approved_by_user_id = $3
        where id = $1 and approved_at is null`,
      [input.planVersionId, input.approvedAt, input.approvedByUserId],
    );
    if (planned === 0) {
      throw new CampaignNotApprovableError(
        "that plan version is not awaiting approval; re-read the campaign before approving",
      );
    }
    const approved = await session.execute(
      `update research_campaign
          set status = 'approved', approved_at = $2, approved_by_user_id = $3, updated_at = now()
        where id = $1 and status in ('draft', 'awaiting_approval')`,
      [input.campaignId, input.approvedAt, input.approvedByUserId],
    );
    if (approved === 0) {
      // Ends the transaction: the plan row above must not survive without the campaign it belongs to.
      throw new CampaignNotApprovableError(
        "this campaign is past the point where a plan can be approved",
      );
    }
    const stored = await onlyRow<CampaignColumns>(
      session,
      `select ${CAMPAIGN_COLUMNS} from research_campaign where id = $1`,
      [input.campaignId],
    );
    if (stored === undefined) {
      throw new CampaignNotApprovableError("the campaign disappeared between the update and the read");
    }
    return asCampaign(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Moves an approved campaign into `running` and stamps when the first job went out.
 *
 * `where status = 'approved'` is this layer's half of the approval rule. The schema's
 * `campaign_executing_states_require_approval` check is the other half, for a caller that writes the
 * table without coming through here. Restarting a paused campaign is not built yet, so a campaign with
 * a start time is not restartable by this function.
 */
export const startCampaign = async (
  session: TenantSession,
  input: { readonly campaignId: CampaignId; readonly startedAt: Date },
): Promise<CampaignRow | undefined> => {
  try {
    const stored = await onlyRow<CampaignColumns>(
      session,
      `update research_campaign
          set status = 'running', started_at = $2, updated_at = now()
        where id = $1 and status = 'approved'
        returning ${CAMPAIGN_COLUMNS}`,
      [input.campaignId, input.startedAt],
    );
    return stored === undefined ? undefined : asCampaign(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Sets the running cost against the approved budget.
 *
 * The ceiling is the database's `campaign_spent_within_budget` check, not an arithmetic pre-check
 * here: a worker that read a stale total would otherwise be able to talk its way past the cap.
 */
export const setCampaignSpend = async (
  session: TenantSession,
  input: { readonly campaignId: CampaignId; readonly spentMinorUnits: number },
): Promise<CampaignRow | undefined> => {
  try {
    const stored = await onlyRow<CampaignColumns>(
      session,
      `update research_campaign
          set spent_minor_units = $2, updated_at = now()
        where id = $1
        returning ${CAMPAIGN_COLUMNS}`,
      [input.campaignId, input.spentMinorUnits],
    );
    return stored === undefined ? undefined : asCampaign(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Closes a campaign with the count that actually qualified.
 *
 * `shortfallReason` is optional in the argument and required by the schema when the count missed the
 * target — so a caller that rounds up, or that simply forgets, is refused by PostgreSQL rather than
 * by a code review.
 */
export const completeCampaign = async (
  session: TenantSession,
  input: {
    readonly campaignId: CampaignId;
    readonly qualifiedCount: number;
    readonly completedAt: Date;
    readonly shortfallReason?: string;
  },
): Promise<CampaignRow | undefined> => {
  try {
    const stored = await onlyRow<CampaignColumns>(
      session,
      `update research_campaign
          set status = 'completed', qualified_count = $2, completed_at = $3, shortfall_reason = $4,
              updated_at = now()
        where id = $1
        returning ${CAMPAIGN_COLUMNS}`,
      [
        input.campaignId,
        input.qualifiedCount,
        input.completedAt,
        input.shortfallReason ?? null,
      ],
    );
    return stored === undefined ? undefined : asCampaign(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};
