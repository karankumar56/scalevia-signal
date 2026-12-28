import { dealIsClosed, isClosedDealStage } from "@scalevia/domain";
import {
  asDealId,
  asDealStageId,
  asLeadId,
  asPipelineId,
  type DealId,
  type DealStageId,
  type LeadId,
  type PipelineId,
} from "@scalevia/shared";
import { classifyDatabaseError } from "../constraint-errors";
import { crmStageKindEnum } from "../schema/enums";
import type { TenantSession } from "../session";

/**
 * Writing pipelines, stages and deals, against the rules in `../schema/crm.ts`.
 *
 * The database owns everything that a single row can decide on its own: a value needs a currency, an
 * outcome needs a reason, one lead holds one open opportunity per board, a stage belongs to the board the
 * deal says it belongs to. What a row *cannot* see is what lives here — the stage kind a deal is standing
 * in, and whether that deal was already counted as won or lost. Those two facts need a second table or the
 * previous value, so they are checked against the locked row before the write, and the refusal is named the
 * way every other refusal in this package is.
 *
 * The deal's `pipeline_id` is never taken from the caller. It is read from the stage being moved to, which
 * is what makes a deal and its board impossible to disagree about through this path.
 */

export type DealStageKind = (typeof crmStageKindEnum.enumValues)[number];

export type NewStage = {
  readonly name: string;
  /** Defaults to `open`, because most stages are a position on the board rather than an outcome. */
  readonly kind?: DealStageKind;
  /** Defaults to the end of the board. Gaps are allowed, collisions are not. */
  readonly position?: number;
};

export type NewPipeline = {
  readonly name: string;
  readonly description?: string;
  /** One per workspace. A second default is refused by the index, not by a lookup that can race. */
  readonly isDefault?: boolean;
  /** The board's columns, written with the pipeline so no half-built board is ever visible. */
  readonly stages?: readonly NewStage[];
};

export type NewDeal = {
  readonly leadId: LeadId;
  readonly stageId: DealStageId;
  /** Both of these or neither: the schema refuses a number without a currency. */
  readonly amountMinorUnits?: number;
  readonly currency?: string;
  readonly openedByUserId: string;
};

export type PipelineRecord = {
  readonly id: PipelineId;
  readonly name: string;
  readonly description: string | null;
  readonly isDefault: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly archivedAt: Date | null;
};

export type StageRecord = {
  readonly id: DealStageId;
  readonly pipelineId: PipelineId;
  readonly name: string;
  readonly kind: DealStageKind;
  readonly position: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type DealRecord = {
  readonly id: DealId;
  readonly leadId: LeadId;
  readonly pipelineId: PipelineId;
  readonly stageId: DealStageId;
  readonly amountMinorUnits: number | null;
  readonly currency: string | null;
  readonly openedByUserId: string;
  readonly wonAt: Date | null;
  readonly lostAt: Date | null;
  readonly lossReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * A write the record's own history forbids, which no single-row constraint can see.
 *
 * `reason` is stable so the interface can translate it; the message is for logs and says what was available
 * instead of only what was refused.
 */
export class CrmWriteRefusedError extends Error {
  override readonly name = "CrmWriteRefusedError";
  readonly reason:
    | "missing_pipeline"
    | "missing_stage"
    | "closed_stage"
    | "archived_pipeline"
    | "already_closed"
    | "different_pipeline"
    | "open_deals_remain";

  constructor(reason: CrmWriteRefusedError["reason"], detail: string) {
    super(detail);
    this.reason = reason;
  }
}

type PipelineColumns = {
  id: string;
  name: string;
  description: string | null;
  is_default: boolean;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
};

type StageColumns = {
  id: string;
  pipeline_id: string;
  name: string;
  kind: string;
  position: number;
  created_at: Date;
  updated_at: Date;
};

type DealColumns = {
  id: string;
  lead_id: string;
  pipeline_id: string;
  stage_id: string;
  amount_minor_units: number | null;
  currency: string | null;
  opened_by_user_id: string;
  won_at: Date | null;
  lost_at: Date | null;
  loss_reason: string | null;
  created_at: Date;
  updated_at: Date;
};

const PIPELINE_READ = `id, name, description, is_default, created_at, updated_at, archived_at`;
const STAGE_READ = `id, pipeline_id, name, kind, position, created_at, updated_at`;
const DEAL_READ = `id, lead_id, pipeline_id, stage_id, amount_minor_units, currency, opened_by_user_id,
  won_at, lost_at, loss_reason, created_at, updated_at`;

const asPipeline = (column: PipelineColumns): PipelineRecord => ({
  id: asPipelineId(column.id),
  name: column.name,
  description: column.description,
  isDefault: column.is_default,
  createdAt: column.created_at,
  updatedAt: column.updated_at,
  archivedAt: column.archived_at,
});

const asStage = (column: StageColumns): StageRecord => ({
  id: asDealStageId(column.id),
  pipelineId: asPipelineId(column.pipeline_id),
  name: column.name,
  kind: column.kind as DealStageKind,
  position: column.position,
  createdAt: column.created_at,
  updatedAt: column.updated_at,
});

const asDeal = (column: DealColumns): DealRecord => ({
  id: asDealId(column.id),
  leadId: asLeadId(column.lead_id),
  pipelineId: asPipelineId(column.pipeline_id),
  stageId: asDealStageId(column.stage_id),
  amountMinorUnits: column.amount_minor_units,
  currency: column.currency,
  openedByUserId: column.opened_by_user_id,
  wonAt: column.won_at,
  lostAt: column.lost_at,
  lossReason: column.loss_reason,
  createdAt: column.created_at,
  updatedAt: column.updated_at,
});

/** The stage a deal is being pointed at, with the one board fact the row itself does not carry. */
const readStageWithPipeline = async (
  session: TenantSession,
  stageId: DealStageId,
): Promise<{ stage: StageRecord; archivedAt: Date | null } | undefined> => {
  const rows = await session.query<StageColumns & { archived_at: Date | null }>(
    `select s.id, s.pipeline_id, s.name, s.kind, s.position, s.created_at, s.updated_at,
            p.archived_at
       from crm_stage s
       join crm_pipeline p on p.workspace_id = s.workspace_id and p.id = s.pipeline_id
      where s.id = $1`,
    [stageId],
  );
  const found = rows[0];
  return found === undefined
    ? undefined
    : { stage: asStage(found), archivedAt: found.archived_at };
};

/**
 * Creates a board and, in the same transaction, its stages.
 *
 * Both statements run together so a workspace never has a pipeline with no place to put a deal — a board
 * with zero stages is a record that refuses every following write. Stage positions come from the caller or
 * from the order of the list, and a collision is a named refusal rather than a silent renumber.
 */
export const createPipeline = async (
  session: TenantSession,
  input: NewPipeline,
): Promise<PipelineRecord> => {
  try {
    const inserted = await session.query<PipelineColumns>(
      `insert into crm_pipeline (organization_id, workspace_id, name, description, is_default)
       values ($1,$2,$3,$4,$5)
       returning ${PIPELINE_READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.name,
        input.description ?? null,
        input.isDefault ?? false,
      ],
    );
    const stored = inserted[0];
    if (stored === undefined) {
      throw new Error("crm_pipeline accepted the insert and returned no row");
    }
    const pipeline = asPipeline(stored);

    const stages = input.stages ?? [];
    if (stages.length > 0) {
      const placeholders = stages.map(
        (_, index) =>
          `($${index * 6 + 1},$${index * 6 + 2},$${index * 6 + 3},$${index * 6 + 4},$${index * 6 + 5},$${index * 6 + 6})`,
      );
      const params = stages.flatMap((stage, index) => [
        session.scope.organizationId,
        session.scope.workspaceId,
        pipeline.id,
        stage.name,
        stage.kind ?? "open",
        // The caller's position wins; otherwise the board is built in the order it was described.
        stage.position ?? index,
      ]);
      await session.execute(
        `insert into crm_stage (organization_id, workspace_id, pipeline_id, name, kind, position)
         values ${placeholders.join(",")}`,
        params,
      );
    }
    return pipeline;
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

export const findPipeline = async (
  session: TenantSession,
  pipelineId: PipelineId,
): Promise<PipelineRecord | undefined> => {
  try {
    const rows = await session.query<PipelineColumns>(
      `select ${PIPELINE_READ} from crm_pipeline where id = $1`,
      [pipelineId],
    );
    const found = rows[0];
    return found === undefined ? undefined : asPipeline(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** Boards in this workspace, the default first. Capped at 100 like every other list here. */
export const listPipelines = async (session: TenantSession): Promise<readonly PipelineRecord[]> => {
  try {
    const rows = await session.query<PipelineColumns>(
      `select ${PIPELINE_READ} from crm_pipeline
        order by is_default desc, created_at, id
        limit 100`,
    );
    return rows.map(asPipeline);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Makes this the board a new deal lands on, and takes the others out of that role.
 *
 * Two statements in one transaction, clearing before setting: the partial unique index on
 * `is_default` is checked per statement, so a write that set this row first would collide with the board
 * that still held the slot. The row is locked while the decision is made, so two people choosing at the
 * same moment cannot both finish.
 */
export const markPipelineDefault = async (
  session: TenantSession,
  pipelineId: PipelineId,
): Promise<PipelineRecord | undefined> => {
  try {
    const rows = await session.query<PipelineColumns>(
      `select ${PIPELINE_READ} from crm_pipeline where id = $1 for update`,
      [pipelineId],
    );
    const current = rows[0];
    if (current === undefined) return undefined;
    if (current.archived_at !== null) {
      throw new CrmWriteRefusedError(
        "archived_pipeline",
        `board ${pipelineId} is archived; restore it before making it the default`,
      );
    }
    await session.execute(
      `update crm_pipeline set is_default = false, updated_at = now()
        where workspace_id = $1 and id <> $2 and is_default`,
      [session.scope.workspaceId, pipelineId],
    );
    const promoted = await session.query<PipelineColumns>(
      `update crm_pipeline set is_default = true, updated_at = now()
        where id = $1
        returning ${PIPELINE_READ}`,
      [pipelineId],
    );
    const stored = promoted[0];
    if (stored === undefined) {
      throw new Error("crm_pipeline accepted the update and returned no row");
    }
    return asPipeline(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Takes a board out of use.
 *
 * Refused while an open deal still sits on it: archiving hides those opportunities from every list without
 * saying they were lost, which turns "pipeline value" into a number that changed for no recorded reason.
 * Closing or losing them first is the deliberate act the record needs.
 *
 * Archiving also gives up the default slot, because a default that opens onto an archived board is a dead
 * end in the interface. No other board is promoted in its place — that is somebody's choice, not a side
 * effect.
 */
export const archivePipeline = async (
  session: TenantSession,
  pipelineId: PipelineId,
): Promise<PipelineRecord | undefined> => {
  try {
    const rows = await session.query<PipelineColumns>(
      `select ${PIPELINE_READ} from crm_pipeline where id = $1 for update`,
      [pipelineId],
    );
    const current = rows[0];
    if (current === undefined) return undefined;

    const open = await session.query<{ still_open: boolean }>(
      `select exists (
         select 1 from crm_deal
          where pipeline_id = $1 and won_at is null and lost_at is null
       ) as still_open`,
      [pipelineId],
    );
    if (open[0]?.still_open === true) {
      throw new CrmWriteRefusedError(
        "open_deals_remain",
        `board ${pipelineId} still holds open deals; close them before archiving the board`,
      );
    }

    const archived = await session.query<PipelineColumns>(
      `update crm_pipeline set archived_at = now(), is_default = false, updated_at = now()
        where id = $1
        returning ${PIPELINE_READ}`,
      [pipelineId],
    );
    const stored = archived[0];
    if (stored === undefined) {
      throw new Error("crm_pipeline accepted the update and returned no row");
    }
    return asPipeline(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Adds one column to a board.
 *
 * With no position the stage goes to the end, which is read from the board rather than guessed, so a gap
 * left by a removed stage is not reused as a surprise. Two people appending at the same moment collide on
 * `crm_stage_position_within_pipeline` and find out, instead of one quietly landing in an unwritten slot.
 * An archived board takes no new stages: it is a record of a board that stopped being used, not a place to
 * keep working.
 */
export const addStage = async (
  session: TenantSession,
  input: NewStage & { readonly pipelineId: PipelineId },
): Promise<StageRecord> => {
  try {
    // One read for both facts the insert needs: whether the board still accepts work, and where its next
    // column goes. A board outside this tenant's workspace returns no row, so it is refused here rather
    // than by the foreign key.
    const board = await session.query<{ archived_at: Date | null; next_position: number }>(
      `select p.archived_at, coalesce(max(s.position) + 1, 0)::int as next_position
         from crm_pipeline p
         left join crm_stage s on s.pipeline_id = p.id
        where p.id = $1
        group by p.archived_at`,
      [input.pipelineId],
    );
    const current = board[0];
    if (current === undefined) {
      throw new CrmWriteRefusedError(
        "missing_pipeline",
        `board ${input.pipelineId} is not in this workspace`,
      );
    }
    if (current.archived_at !== null) {
      throw new CrmWriteRefusedError(
        "archived_pipeline",
        `board ${input.pipelineId} is archived and takes no new stages`,
      );
    }

    const inserted = await session.query<StageColumns>(
      `insert into crm_stage (organization_id, workspace_id, pipeline_id, name, kind, position)
       values ($1,$2,$3,$4,$5,$6)
       returning ${STAGE_READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.pipelineId,
        input.name,
        input.kind ?? "open",
        input.position ?? current.next_position,
      ],
    );
    const stored = inserted[0];
    if (stored === undefined) {
      throw new Error("crm_stage accepted the insert and returned no row");
    }
    return asStage(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** The board's columns in reading order. Capped at 100, which is more stages than a board holds. */
export const listStages = async (
  session: TenantSession,
  pipelineId: PipelineId,
): Promise<readonly StageRecord[]> => {
  try {
    const rows = await session.query<StageColumns>(
      `select ${STAGE_READ} from crm_stage
        where pipeline_id = $1 order by position, id limit 100`,
      [pipelineId],
    );
    return rows.map(asStage);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Puts a lead on a board.
 *
 * The board comes from the stage, never from the caller, so a deal cannot be filed under one board while
 * standing in another's column. A won or lost stage is refused as a destination for a *new* deal: the
 * outcome columns are stamped by `moveDeal`, which is where the reason and the time get recorded, so a deal
 * that arrived already in `Won` would be counted in a revenue figure with nothing behind it.
 */
export const openDeal = async (session: TenantSession, input: NewDeal): Promise<DealRecord> => {
  try {
    const target = await readStageWithPipeline(session, input.stageId);
    if (target === undefined) {
      throw new CrmWriteRefusedError(
        "missing_stage",
        `stage ${input.stageId} is not a column of a board in this workspace`,
      );
    }
    if (isClosedDealStage(target.stage.kind)) {
      throw new CrmWriteRefusedError(
        "closed_stage",
        `stage ${target.stage.name} is a ${target.stage.kind} stage; a deal is opened in an open stage and then moved`,
      );
    }
    if (target.archivedAt !== null) {
      throw new CrmWriteRefusedError(
        "archived_pipeline",
        `board ${target.stage.pipelineId} is archived and takes no new deals`,
      );
    }

    const inserted = await session.query<DealColumns>(
      `insert into crm_deal
         (organization_id, workspace_id, lead_id, pipeline_id, stage_id, amount_minor_units, currency,
          opened_by_user_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning ${DEAL_READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.leadId,
        target.stage.pipelineId,
        input.stageId,
        input.amountMinorUnits ?? null,
        input.currency ?? null,
        input.openedByUserId,
      ],
    );
    const stored = inserted[0];
    if (stored === undefined) {
      throw new Error("crm_deal accepted the insert and returned no row");
    }
    return asDeal(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

export const findDeal = async (
  session: TenantSession,
  dealId: DealId,
): Promise<DealRecord | undefined> => {
  try {
    const rows = await session.query<DealColumns>(
      `select ${DEAL_READ} from crm_deal where id = $1`,
      [dealId],
    );
    const found = rows[0];
    return found === undefined ? undefined : asDeal(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Deals in one board, newest first, optionally narrowed to a stage or a lead.
 *
 * Capped at 100 like the other lists in this package until keyset pagination lands.
 */
export const listDeals = async (
  session: TenantSession,
  filter: {
    readonly pipelineId?: PipelineId;
    readonly stageId?: DealStageId;
    readonly leadId?: LeadId;
  } = {},
): Promise<readonly DealRecord[]> => {
  try {
    const rows = await session.query<DealColumns>(
      `select ${DEAL_READ} from crm_deal
        where ($1::uuid is null or pipeline_id = $1)
          and ($2::uuid is null or stage_id = $2)
          and ($3::uuid is null or lead_id = $3)
        order by created_at desc, id
        limit 100`,
      [filter.pipelineId ?? null, filter.stageId ?? null, filter.leadId ?? null],
    );
    return rows.map(asDeal);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Moves a deal to another stage on its own board, stamping the outcome the stage kind implies.
 *
 * The row is locked first: two people dragging the same opportunity at the same moment must not both pass
 * the "not already closed" check against a value the other has replaced. Entering a `won` or `lost` stage
 * writes the matching timestamp and nothing else — the two columns are mutually exclusive by constraint, so
 * a stage cannot both win and lose a deal — and a lost outcome has to arrive with its reason, which the
 * schema enforces rather than this file pre-checking.
 *
 * A closed deal does not move at all. Its outcome is already in the numbers a user reported, and correcting
 * a closure needs to be an event rather than an overwrite; the tables that would record the event are
 * Phase 4. Migration `0007` refuses the same write at the row, for callers outside this package.
 */
export const moveDeal = async (
  session: TenantSession,
  input: {
    readonly dealId: DealId;
    readonly stageId: DealStageId;
    /** When it happened, for a person reporting a call they made earlier. */
    readonly at?: Date,
    readonly lossReason?: string;
  },
): Promise<DealRecord | undefined> => {
  try {
    const rows = await session.query<DealColumns>(
      `select ${DEAL_READ} from crm_deal where id = $1 for update`,
      [input.dealId],
    );
    const current = rows[0];
    if (current === undefined) return undefined;
    const deal = asDeal(current);
    if (dealIsClosed(deal)) {
      throw new CrmWriteRefusedError(
        "already_closed",
        `deal ${deal.id} was closed on ${String(deal.wonAt ?? deal.lostAt)} and its outcome is not editable`,
      );
    }

    const target = await readStageWithPipeline(session, input.stageId);
    if (target === undefined) {
      throw new CrmWriteRefusedError(
        "missing_stage",
        `stage ${input.stageId} is not a column of a board in this workspace`,
      );
    }
    if (target.stage.pipelineId !== deal.pipelineId) {
      throw new CrmWriteRefusedError(
        "different_pipeline",
        `stage ${target.stage.name} belongs to another board; work the lead there with a deal of its own`,
      );
    }

    const won = target.stage.kind === "won";
    const lost = target.stage.kind === "lost";
    const moved = await session.query<DealColumns>(
      `update crm_deal
          set stage_id = $2,
              won_at = case when $3 then $5 else won_at end,
              lost_at = case when $4 then $5 else lost_at end,
              loss_reason = coalesce($6, loss_reason),
              updated_at = now()
        where id = $1
        returning ${DEAL_READ}`,
      [
        input.dealId,
        input.stageId,
        won,
        lost,
        input.at ?? new Date(),
        input.lossReason ?? null,
      ],
    );
    const stored = moved[0];
    if (stored === undefined) {
      throw new Error("crm_deal accepted the update and returned no row");
    }
    return asDeal(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * Re-values an open opportunity.
 *
 * A separate call rather than a flag on `moveDeal`, because changing what a deal is worth and changing
 * where it sits are two actions a user takes at different times, and the second one stamps an outcome.
 * A closed deal may still be re-valued — the money reported after the fact is a correction to a figure, not
 * a change to whether the deal happened.
 */
export const setDealValue = async (
  session: TenantSession,
  input: {
    readonly dealId: DealId;
    readonly amountMinorUnits: number | null;
    readonly currency: string | null;
  },
): Promise<DealRecord | undefined> => {
  try {
    const rows = await session.query<DealColumns>(
      `update crm_deal
          set amount_minor_units = $2, currency = $3, updated_at = now()
        where id = $1
        returning ${DEAL_READ}`,
      [input.dealId, input.amountMinorUnits, input.currency],
    );
    const stored = rows[0];
    return stored === undefined ? undefined : asDeal(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};
