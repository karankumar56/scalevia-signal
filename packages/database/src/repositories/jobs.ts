import {
  asCampaignId,
  asJobId,
  asQueryRunId,
  type CampaignId,
  type JobId,
  type QueryRunId,
} from "@scalevia/shared";
import { classifyDatabaseError } from "../constraint-errors";
import type { TenantSession } from "../session";
import { jobStageEnum, jobStatusEnum, queryRunStatusEnum } from "../schema/enums";

export type JobStage = (typeof jobStageEnum.enumValues)[number];
export type JobStatus = (typeof jobStatusEnum.enumValues)[number];
export type QueryRunStatus = (typeof queryRunStatusEnum.enumValues)[number];

export type NewJob = {
  readonly campaignId: CampaignId;
  readonly stage: JobStage;
  readonly idempotencyKey: string;
  /** Starts at 1; a replay of the same key at the same attempt is refused by the unique index. */
  readonly attempt?: number;
  readonly total?: number;
};

export type JobRow = {
  readonly id: JobId;
  readonly campaignId: CampaignId;
  readonly stage: JobStage;
  readonly status: JobStatus;
  readonly attempt: number;
  readonly idempotencyKey: string;
  readonly processed: number;
  readonly total: number | null;
  readonly message: string;
  readonly error: string | null;
  readonly queuedAt: Date;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type NewQueryRun = {
  readonly campaignId: CampaignId;
  readonly jobId: JobId;
  readonly connectorId: string;
  readonly queryText: string;
  readonly status: QueryRunStatus;
  readonly attemptedAt: Date;
  /** Only for an executed run. A refusal that carries a count claims a search that did not happen. */
  readonly resultsCount?: number;
  readonly reason?: string;
};

export type QueryRunRow = {
  readonly id: QueryRunId;
  readonly campaignId: CampaignId;
  readonly jobId: JobId;
  readonly connectorId: string;
  readonly queryText: string;
  readonly status: QueryRunStatus;
  readonly attemptedAt: Date;
  readonly resultsCount: number | null;
  readonly reason: string | null;
  readonly createdAt: Date;
};

/** Per connector: how many queries actually ran, and how many were blocked. */
export type SourceCoverage = {
  readonly connectorId: string;
  readonly executed: number;
  readonly refused: number;
  readonly failed: number;
  readonly results: number;
};

const JOB_COLUMNS = `id, campaign_id, stage, status, attempt, idempotency_key, processed, total,
  message, error, queued_at, started_at, finished_at, created_at, updated_at`;

const RUN_COLUMNS = `id, campaign_id, job_id, connector_id, query_text, status, attempted_at,
  results_count, reason, created_at`;

type JobColumns = {
  id: string;
  campaign_id: string;
  stage: string;
  status: string;
  attempt: number;
  idempotency_key: string;
  processed: number;
  total: number | null;
  message: string;
  error: string | null;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type RunColumns = {
  id: string;
  campaign_id: string;
  job_id: string;
  connector_id: string;
  query_text: string;
  status: string;
  attempted_at: Date;
  results_count: number | null;
  reason: string | null;
  created_at: Date;
};

const asJob = (column: JobColumns): JobRow => ({
  id: asJobId(column.id),
  campaignId: asCampaignId(column.campaign_id),
  stage: column.stage as JobStage,
  status: column.status as JobStatus,
  attempt: column.attempt,
  idempotencyKey: column.idempotency_key,
  processed: column.processed,
  total: column.total,
  message: column.message,
  error: column.error,
  queuedAt: column.queued_at,
  startedAt: column.started_at,
  finishedAt: column.finished_at,
  createdAt: column.created_at,
  updatedAt: column.updated_at,
});

const asRun = (column: RunColumns): QueryRunRow => ({
  id: asQueryRunId(column.id),
  campaignId: asCampaignId(column.campaign_id),
  jobId: asJobId(column.job_id),
  connectorId: column.connector_id,
  queryText: column.query_text,
  status: column.status as QueryRunStatus,
  attemptedAt: column.attempted_at,
  resultsCount: column.results_count,
  reason: column.reason,
  createdAt: column.created_at,
});

/** Puts one stage of one campaign on the record. */
export const enqueueJob = async (session: TenantSession, input: NewJob): Promise<JobRow> => {
  try {
    const rows = await session.query<JobColumns>(
      `insert into research_job
         (organization_id, workspace_id, campaign_id, stage, idempotency_key, attempt, total)
       values ($1,$2,$3,$4,$5,$6,$7)
       returning ${JOB_COLUMNS}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.campaignId,
        input.stage,
        input.idempotencyKey,
        input.attempt ?? 1,
        input.total ?? null,
      ],
    );
    const stored = rows[0];
    if (stored === undefined) {
      throw new Error("research_job accepted the insert and returned no row");
    }
    return asJob(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

export const findJob = async (
  session: TenantSession,
  id: JobId,
): Promise<JobRow | undefined> => {
  try {
    const rows = await session.query<JobColumns>(
      `select ${JOB_COLUMNS} from research_job where id = $1`,
      [id],
    );
    const found = rows[0];
    return found === undefined ? undefined : asJob(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * The most recent attempt for an idempotency key, or undefined.
 *
 * This is what a redelivered queue message asks before doing anything: if a row exists at that
 * attempt, the work was already recorded and running it again would charge the provider twice.
 */
export const findJobByIdempotencyKey = async (
  session: TenantSession,
  input: { readonly campaignId: CampaignId; readonly idempotencyKey: string },
): Promise<JobRow | undefined> => {
  try {
    const rows = await session.query<JobColumns>(
      `select ${JOB_COLUMNS} from research_job
        where campaign_id = $1 and idempotency_key = $2
        order by attempt desc limit 1`,
      [input.campaignId, input.idempotencyKey],
    );
    const found = rows[0];
    return found === undefined ? undefined : asJob(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** Marks a job as actually running, which is when its start time becomes a fact. */
export const startJob = async (
  session: TenantSession,
  input: { readonly jobId: JobId; readonly startedAt: Date; readonly message?: string },
): Promise<JobRow | undefined> => {
  try {
    const rows = await session.query<JobColumns>(
      `update research_job
          set status = 'running', started_at = $2, message = coalesce($3, message), updated_at = now()
        where id = $1 and status = 'queued'
        returning ${JOB_COLUMNS}`,
      [input.jobId, input.startedAt, input.message ?? null],
    );
    const started = rows[0];
    return started === undefined ? undefined : asJob(started);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Ends a job with its counts and, when it did not fully succeed, the reason.
 *
 * `processed` and `total` are left alone when omitted rather than zeroed: a stage that finishes
 * without restating its progress did not lose the progress, and overwriting it would rewrite history.
 */
export const finishJob = async (
  session: TenantSession,
  input: {
    readonly jobId: JobId;
    readonly status: Exclude<JobStatus, "queued" | "running">;
    readonly finishedAt: Date;
    readonly processed?: number;
    readonly total?: number;
    readonly error?: string;
    readonly message?: string;
  },
): Promise<JobRow | undefined> => {
  try {
    const rows = await session.query<JobColumns>(
      `update research_job
          set status = $2, finished_at = $3,
              processed = coalesce($4, processed),
              total = coalesce($5, total),
              error = coalesce($6, error),
              message = coalesce($7, message),
              updated_at = now()
        where id = $1 and status = 'running'
        returning ${JOB_COLUMNS}`,
      [
        input.jobId,
        input.status,
        input.finishedAt,
        input.processed ?? null,
        input.total ?? null,
        input.error ?? null,
        input.message ?? null,
      ],
    );
    const finished = rows[0];
    return finished === undefined ? undefined : asJob(finished);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Records what a connector was actually asked for, and what came back.
 *
 * Append-only by grant, not by convention: `source_query_run` has no UPDATE or DELETE privilege for
 * the application role, so the count a provider returned cannot be edited after the fact.
 */
export const recordQueryRun = async (
  session: TenantSession,
  input: NewQueryRun,
): Promise<QueryRunRow> => {
  try {
    const rows = await session.query<RunColumns>(
      `insert into source_query_run
         (organization_id, workspace_id, campaign_id, job_id, connector_id, query_text, status,
          attempted_at, results_count, reason)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       returning ${RUN_COLUMNS}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.campaignId,
        input.jobId,
        input.connectorId,
        input.queryText,
        input.status,
        input.attemptedAt,
        input.resultsCount ?? null,
        input.reason ?? null,
      ],
    );
    const stored = rows[0];
    if (stored === undefined) {
      throw new Error("source_query_run accepted the insert and returned no row");
    }
    return asRun(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** Every run for one campaign, oldest first — the trail a cost or coverage question is answered from. */
export const listQueryRuns = async (
  session: TenantSession,
  campaignId: CampaignId,
): Promise<readonly QueryRunRow[]> => {
  try {
    const rows = await session.query<RunColumns>(
      `select ${RUN_COLUMNS} from source_query_run
        where campaign_id = $1 order by attempted_at, created_at`,
      [campaignId],
    );
    return rows.map(asRun);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * What each connector really did for a campaign.
 *
 * Reporting reads coverage from here rather than from the connectors that were configured, because
 * "we have a Brave key" and "we searched Brave" are different claims and only one of them is true when
 * a budget or a robots rule stopped the request.
 */
export const sourceCoverage = async (
  session: TenantSession,
  campaignId: CampaignId,
): Promise<readonly SourceCoverage[]> => {
  try {
    const rows = await session.query<{
      connector_id: string;
      executed: number;
      refused: number;
      failed: number;
      results: number;
    }>(
      `select connector_id,
              count(*) filter (where status = 'executed')::int as executed,
              count(*) filter (where status = 'refused')::int as refused,
              count(*) filter (where status = 'failed')::int as failed,
              coalesce(sum(results_count), 0)::int as results
         from source_query_run
        where campaign_id = $1
        group by connector_id
        order by connector_id`,
      [campaignId],
    );
    return rows.map((row) => ({
      connectorId: row.connector_id,
      executed: row.executed,
      refused: row.refused,
      failed: row.failed,
      results: row.results,
    }));
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};
