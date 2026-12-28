import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asDealId,
  asDealStageId,
  asLeadId,
  asOrganizationId,
  asPipelineId,
  asWorkspaceId,
  type DealId,
  type DealStageId,
  type LeadId,
  type PipelineId,
  type TenantScope,
} from "@scalevia/shared";
import { applyMigrations, closeDatabase, createDatabase, type Database } from "../client";
import {
  classifyDatabaseError,
  DatabaseConstraintError,
  KNOWN_CONSTRAINT_NAMES,
} from "../constraint-errors";
import { withTenantSession, type TenantSession } from "../session";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "../test-support";
import {
  addStage,
  archivePipeline,
  createLead,
  createPipeline,
  CrmWriteRefusedError,
  findDeal,
  findPipeline,
  listDeals,
  listPipelines,
  listStages,
  markPipelineDefault,
  moveDeal,
  openDeal,
  recordCompany,
  setDealValue,
  type DealRecord,
  type DealStageKind,
  type NewDeal,
} from "./index";

/**
 * The CRM tables against the real database: a board, its columns, and what an opportunity owes.
 *
 * Specification §11 asks for independent pipelines per team and for a pipeline value the user can defend.
 * Both are storage rules before they are interface rules, so they are asserted here as PostgreSQL refusals:
 * a board nobody can name twice, one default board a workspace cannot have twice of, a value that has to
 * carry its currency, a loss that has to carry its reason, and an outcome that stays what it was once
 * somebody reported it.
 *
 * Two layers of refusal appear on purpose. `CrmWriteRefusedError` is this package declining a write whose
 * problem is a *sequence* (a deal already won, a board archived), and `DatabaseConstraintError` is the
 * server declining a row that contradicts itself. A test names which one it expects, because the caller's
 * next action differs: one is "that deal is closed", the other is "your write is missing a field".
 */
loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase(
  "crm",
  "the board, stage, value and outcome rules of the CRM tables",
);

const runId = randomUUID().slice(0, 8);
let handle: Database;

/** Offsets from the run, so a stamp never orders itself before its own creation. See leads.test.ts. */
const at = (offsetSeconds: number): Date => new Date(Date.now() + offsetSeconds * 1000);

/** Ids that resolve to nothing in this workspace, for a reference that has to be refused. */
const noBoard = (): PipelineId => asPipelineId(randomUUID());
const noColumn = (): DealStageId => asDealStageId(randomUUID());
const noDeal = (): DealId => asDealId(randomUUID());

const tenants = { orgA: "", wsA: "", orgB: "", wsB: "" };
const author = { userId: "" };

const scopeA = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgA),
  workspaceId: asWorkspaceId(tenants.wsA),
});
const scopeB = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgB),
  workspaceId: asWorkspaceId(tenants.wsB),
});

/** One open column and one each of the two outcomes, which is the smallest board every rule can be tested on. */
type Board = {
  readonly pipelineId: PipelineId;
  readonly openId: DealStageId;
  readonly wonId: DealStageId;
  readonly lostId: DealStageId;
};

const newLead = async (session: TenantSession, tag: string): Promise<LeadId> => {
  const company = await recordCompany(session, {
    displayName: `${tag} ${runId}`,
    normalizedName: `${tag.toLowerCase()}-${runId}`,
    domain: { status: "unknown" },
  });
  const lead = await createLead(session, {
    entityId: company.id,
    origin: "manual",
    addedByUserId: author.userId,
  });
  return lead.id;
};

const newBoard = async (session: TenantSession, tag: string): Promise<Board> => {
  const pipeline = await createPipeline(session, {
    name: `${tag} ${runId}`,
    stages: [
      { name: "Working" },
      { name: "Landed", kind: "won" },
      { name: "Walked", kind: "lost" },
    ],
  });
  const columns = await listStages(session, pipeline.id);
  const columnOf = (kind: DealStageKind): DealStageId => {
    const found = columns.find((column) => column.kind === kind);
    if (found === undefined) throw new Error(`the fixture has no ${kind} column`);
    return found.id;
  };
  return {
    pipelineId: pipeline.id,
    openId: columnOf("open"),
    wonId: columnOf("won"),
    lostId: columnOf("lost"),
  };
};

/** A lead and an open deal on it, which is what every outcome rule starts from. */
const newDeal = async (session: TenantSession, board: Board, tag: string): Promise<DealRecord> =>
  openDeal(session, {
    leadId: await newLead(session, tag),
    stageId: board.openId,
    openedByUserId: author.userId,
  });

/**
 * Runs one body and returns the refusal, from the server.
 *
 * One violation per body: after the first rejected statement PostgreSQL aborts the transaction, so a second
 * failure in the same session would report the first one's constraint. Each call gets its own session here,
 * which is also how a caller outside this package reaches the same rules — raw SQL, same refusals.
 *
 * `reason` is optional because most tests assert the *constraint name*, which is the stronger claim: it says
 * which rule fired, while the reason token is what the interface shows.
 */
const refusalFrom = async (
  body: (session: TenantSession) => Promise<unknown>,
  reason?: string,
  field?: string,
  scope: TenantScope = scopeA(),
): Promise<DatabaseConstraintError> => {
  const caught = await withTenantSession(handle, scope, body).then(
    () => undefined,
    (error: unknown) => classifyDatabaseError(error),
  );
  if (!(caught instanceof DatabaseConstraintError)) {
    throw new Error(`expected a named refusal, got ${String(caught)}`);
  }
  if (reason !== undefined) expect(caught.reason).toBe(reason);
  if (field !== undefined) expect(caught.field).toBe(field);
  return caught;
};

/** The same, for a refusal this package raises before it reaches the server. */
const ruleRefusalFrom = async (
  body: (session: TenantSession) => Promise<unknown>,
  scope: TenantScope = scopeA(),
): Promise<CrmWriteRefusedError> => {
  const caught = await withTenantSession(handle, scope, body).then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(caught instanceof CrmWriteRefusedError)) {
    throw new Error(`expected a CrmWriteRefusedError, got ${String(caught)}`);
  }
  return caught;
};

/** Writes as the owning role, where the policies and grants do not apply. */
const ownerRefusal = async (sql: string, params: readonly unknown[]): Promise<DatabaseConstraintError> => {
  const caught = await handle.pool.query(sql, [...params]).then(
    () => undefined,
    (error: unknown) => classifyDatabaseError(error),
  );
  if (!(caught instanceof DatabaseConstraintError)) {
    throw new Error(`expected a named refusal, got ${String(caught)}`);
  }
  return caught;
};

const ownerDealRow = async (dealId: DealId): Promise<Record<string, unknown> | undefined> => {
  const { rows } = await handle.pool.query(
    "select won_at, lost_at, loss_reason, stage_id, amount_minor_units from crm_deal where id = $1",
    [dealId],
  );
  return rows[0];
};

const countDeals = async (leadId: LeadId, pipelineId?: PipelineId): Promise<number> => {
  const { rows } = await handle.pool.query<{ total: string }>(
    `select count(*)::text as total from crm_deal
      where lead_id = $1 and ($2::uuid is null or pipeline_id = $2)`,
    [leadId, pipelineId ?? null],
  );
  return Number(rows[0]?.total ?? "0");
};

describe.skipIf(!enabled)("pipelines, stages and deals on the real database", { timeout: 20_000 }, () => {
  /** Shared because most outcome tests only need *a* board; nothing here leaves a deal on it. */
  let board: Board;
  /** A second tenant's board and deal, which the first tenant must not be able to reach at all. */
  let foreign: { board: Board; deal: DealRecord };

  beforeAll(async () => {
    handle = createDatabase();
    await applyMigrations(handle);

    tenants.orgA = randomUUID();
    tenants.wsA = randomUUID();
    tenants.orgB = randomUUID();
    tenants.wsB = randomUUID();
    author.userId = randomUUID();

    await handle.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3), ($4,$5,$6)",
      [
        tenants.orgA, `Crm Test A ${runId}`, `crm-a-${runId}`,
        tenants.orgB, `Crm Test B ${runId}`, `crm-b-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into workspace (id, organization_id, name, slug) values ($1,$2,$3,$4), ($5,$6,$7,$8)",
      [
        tenants.wsA, tenants.orgA, `Crm Workspace A ${runId}`, `crm-ws-a-${runId}`,
        tenants.wsB, tenants.orgB, `Crm Workspace B ${runId}`, `crm-ws-b-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into app_user (id, identity_subject, email) values ($1,$2,$3)",
      [author.userId, `crm-author-${runId}`, `crm-author-${runId}@example.test`],
    );

    board = await withTenantSession(handle, scopeA(), (session) => newBoard(session, "Shared"));
    foreign = await withTenantSession(handle, scopeB(), async (session) => {
      const built = await newBoard(session, "Foreign board");
      const deal = await newDeal(session, built, "Foreign deal");
      return { board: built, deal };
    });
  });

  afterAll(async () => {
    if (handle === undefined) return;
    const client = await handle.pool.connect();
    try {
      await client.query("begin");
      // Deals first: they restrict against leads, stages, boards and the user. Then the board parts, then
      // the leads their deals were standing on. By workspace rather than tracked id, because a test that
      // dies halfway through never gets to record its rows.
      await client.query("delete from crm_deal where workspace_id = any($1::uuid[])", [
        [tenants.wsA, tenants.wsB],
      ]);
      await client.query("delete from crm_stage where workspace_id = any($1::uuid[])", [
        [tenants.wsA, tenants.wsB],
      ]);
      await client.query("delete from crm_pipeline where workspace_id = any($1::uuid[])", [
        [tenants.wsA, tenants.wsB],
      ]);
      await client.query("delete from lead where workspace_id = any($1::uuid[])", [
        [tenants.wsA, tenants.wsB],
      ]);
      await client.query("delete from business_entity where workspace_id = any($1::uuid[])", [
        [tenants.wsA, tenants.wsB],
      ]);
      await client.query("delete from app_user where id = $1", [author.userId]);
      await client.query("delete from workspace where id = any($1::uuid[])", [[tenants.wsA, tenants.wsB]]);
      await client.query("delete from organization where id = any($1::uuid[])", [[tenants.orgA, tenants.orgB]]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(handle);
    }
  });

  describe("a board and its columns", () => {
    it("creates the board and its stages in one call", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const pipeline = await createPipeline(session, {
          name: `Agency board ${runId}`,
          description: "Design agencies in Karachi under fifty staff.",
          stages: [
            { name: "Discovered" },
            { name: "Negotiation" },
            { name: "Won", kind: "won" },
            { name: "Walked away", kind: "lost" },
          ],
        });
        const columns = await listStages(session, pipeline.id);
        return { pipeline, columns };
      });

      expect(built.pipeline.isDefault).toBe(false);
      expect(built.pipeline.archivedAt).toBeNull();
      expect(built.pipeline.description).toBe("Design agencies in Karachi under fifty staff.");
      // The list order becomes the positions, so a board is built in the order it was described.
      expect(built.columns.map((column) => [column.name, column.kind, column.position])).toEqual([
        ["Discovered", "open", 0],
        ["Negotiation", "open", 1],
        ["Won", "won", 2],
        ["Walked away", "lost", 3],
      ]);
      expect(built.columns.every((column) => column.pipelineId === built.pipeline.id)).toBe(true);

      const readBack = await withTenantSession(handle, scopeA(), (session) =>
        findPipeline(session, built.pipeline.id),
      );
      expect(readBack).toEqual(built.pipeline);
    });

    it("refuses a board named like one that already exists", async () => {
      await withTenantSession(handle, scopeA(), (session) =>
        createPipeline(session, { name: `Twice board ${runId}` }),
      );
      const caught = await refusalFrom((session) =>
        createPipeline(session, { name: `TWICE BOARD ${runId}` }),
      );
      // A case variant is not a different board: two entries in a dropdown that read the same are a bug
      // the user finds by picking the wrong one.
      expect(caught.constraint).toBe("crm_pipeline_name_within_workspace");
      expect(caught.reason).toBe("duplicate_pipeline_name");
    });

    it("refuses a board name that says nothing or says too much", async () => {
      const blank = await refusalFrom((session) =>
        session.execute(
          `insert into crm_pipeline (organization_id, workspace_id, name) values ($1,$2,'   ')`,
          [session.scope.organizationId, session.scope.workspaceId],
        ),
      );
      expect(blank.constraint).toBe("crm_pipeline_name_not_blank");
      expect(blank.reason).toBe("pipeline_name_blank");

      const long = await refusalFrom((session) =>
        session.execute(
          `insert into crm_pipeline (organization_id, workspace_id, name) values ($1,$2,$3)`,
          [session.scope.organizationId, session.scope.workspaceId, "n".repeat(121)],
        ),
      );
      expect(long.reason).toBe("value_too_long");
      expect(long.field).toBe("name");
    });

    it("keeps exactly one default board and moves the slot in one call", async () => {
      const first = await withTenantSession(handle, scopeA(), (session) =>
        createPipeline(session, { name: `Default one ${runId}`, isDefault: true }),
      );
      const collision = await refusalFrom((session) =>
        createPipeline(session, { name: `Default two ${runId}`, isDefault: true }),
      );
      expect(collision.constraint).toBe("crm_pipeline_one_default_per_workspace");
      expect(collision.reason).toBe("duplicate_default_pipeline");

      const second = await withTenantSession(handle, scopeA(), (session) =>
        createPipeline(session, { name: `Default two ${runId}` }),
      );
      const promoted = await withTenantSession(handle, scopeA(), (session) =>
        markPipelineDefault(session, second.id),
      );
      expect(promoted?.isDefault).toBe(true);

      // The board that held the slot gives it up in the same transaction, so no workspace is ever left
      // without a default or with two.
      const boards = await withTenantSession(handle, scopeA(), (session) => listPipelines(session));
      expect(boards.filter((pipeline) => pipeline.isDefault).map((pipeline) => pipeline.id)).toEqual([
        second.id,
      ]);
      expect(boards[0]?.id).toBe(second.id);
      expect(boards.find((pipeline) => pipeline.id === first.id)?.isDefault).toBe(false);

      const missing = await withTenantSession(handle, scopeA(), (session) =>
        markPipelineDefault(session, noBoard()),
      );
      expect(missing).toBeUndefined();
    });

    it("refuses a column twice in the same slot or under the same name", async () => {
      const position = await refusalFrom((session) =>
        addStage(session, { pipelineId: board.pipelineId, name: `Second zero ${runId}`, position: 0 }),
      );
      expect(position.constraint).toBe("crm_stage_position_within_pipeline");
      expect(position.reason).toBe("duplicate_stage_position");

      const name = await refusalFrom((session) =>
        addStage(session, { pipelineId: board.pipelineId, name: "working" }),
      );
      expect(name.constraint).toBe("crm_stage_name_within_pipeline");
      expect(name.reason).toBe("duplicate_stage_name");

      const blank = await refusalFrom((session) =>
        session.execute(
          `insert into crm_stage (organization_id, workspace_id, pipeline_id, name, position)
           values ($1,$2,$3,'',$4)`,
          [session.scope.organizationId, session.scope.workspaceId, board.pipelineId, 40],
        ),
      );
      expect(blank.constraint).toBe("crm_stage_name_not_blank");

      const negative = await refusalFrom((session) =>
        session.execute(
          `insert into crm_stage (organization_id, workspace_id, pipeline_id, name, position)
           values ($1,$2,$3,'Before everything',-1)`,
          [session.scope.organizationId, session.scope.workspaceId, board.pipelineId],
        ),
      );
      expect(negative.constraint).toBe("crm_stage_position_non_negative");
    });

    it("appends past the last column, gaps included", async () => {
      const columns = await withTenantSession(handle, scopeA(), async (session) => {
        const built = await createPipeline(session, {
          name: `Gapped board ${runId}`,
          stages: [{ name: "First", position: 0 }, { name: "Fifth", position: 5 }],
        });
        await addStage(session, { pipelineId: built.id, name: "Exact", position: 2 });
        await addStage(session, { pipelineId: built.id, name: "Appended" });
        return listStages(session, built.id);
      });

      // A gap left behind is not reused: appending goes past the highest position, so a board reads the way
      // it was arranged rather than shuffling when something is removed.
      expect(columns.map((column) => [column.position, column.name])).toEqual([
        [0, "First"],
        [2, "Exact"],
        [5, "Fifth"],
        [6, "Appended"],
      ]);
    });

    it("refuses a column for a board that is not there", async () => {
      const caught = await ruleRefusalFrom((session) =>
        addStage(session, { pipelineId: noBoard(), name: "Nowhere" }),
      );
      expect(caught.reason).toBe("missing_pipeline");
    });

    it("takes an archived board out of use without hiding what it holds", async () => {
      const built = await withTenantSession(handle, scopeA(), (session) =>
        newBoard(session, "Sunset board"),
      );
      await withTenantSession(handle, scopeA(), (session) =>
        markPipelineDefault(session, built.pipelineId),
      );

      const archived = await withTenantSession(handle, scopeA(), (session) =>
        archivePipeline(session, built.pipelineId),
      );
      expect(archived?.archivedAt).toBeInstanceOf(Date);
      // A default that opens onto an archived board is a dead end, so the slot is given up. Nothing is
      // promoted in its place: that is somebody's decision, not a side effect.
      expect(archived?.isDefault).toBe(false);
      const boards = await withTenantSession(handle, scopeA(), (session) => listPipelines(session));
      expect(boards.filter((pipeline) => pipeline.isDefault)).toEqual([]);

      const stage = await ruleRefusalFrom((session) =>
        addStage(session, { pipelineId: built.pipelineId, name: "Late column" }),
      );
      expect(stage.reason).toBe("archived_pipeline");

      const deal = await ruleRefusalFrom(async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Archived deal lead"),
          stageId: built.openId,
          openedByUserId: author.userId,
        }),
      );
      expect(deal.reason).toBe("archived_pipeline");

      const promote = await ruleRefusalFrom((session) =>
        markPipelineDefault(session, built.pipelineId),
      );
      expect(promote.reason).toBe("archived_pipeline");
    });

    it("refuses to archive a board while a deal is still open on it", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Busy board");
        const deal = await newDeal(session, fresh, "Busy deal");
        return { fresh, deal };
      });

      const refused = await ruleRefusalFrom((session) =>
        archivePipeline(session, built.fresh.pipelineId),
      );
      expect(refused.reason).toBe("open_deals_remain");

      await withTenantSession(handle, scopeA(), (session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: built.fresh.wonId }),
      );
      const archived = await withTenantSession(handle, scopeA(), (session) =>
        archivePipeline(session, built.fresh.pipelineId),
      );
      expect(archived?.archivedAt).toBeInstanceOf(Date);

      // The closed opportunity survives its board: it is a claim about money that was reported.
      const survived = await withTenantSession(handle, scopeA(), (session) =>
        findDeal(session, built.deal.id),
      );
      expect(survived?.id).toBe(built.deal.id);
      expect(survived?.wonAt).toBeInstanceOf(Date);

      const missing = await withTenantSession(handle, scopeA(), (session) =>
        archivePipeline(session, noBoard()),
      );
      expect(missing).toBeUndefined();
    });

    it("deletes a board with its columns, and refuses once a deal stands on them", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const empty = await newBoard(session, "Empty board");
        const used = await newBoard(session, "Used board");
        const deal = await newDeal(session, used, "Used deal");
        return { empty, used, deal };
      });

      // A stage is a label on a board rather than a record of anything, so it goes with the board.
      await handle.pool.query("delete from crm_pipeline where id = $1", [built.empty.pipelineId]);
      const columnsLeft = await withTenantSession(handle, scopeA(), (session) =>
        listStages(session, built.empty.pipelineId),
      );
      expect(columnsLeft).toEqual([]);

      const blockedBoard = await ownerRefusal("delete from crm_pipeline where id = $1", [
        built.used.pipelineId,
      ]);
      expect(blockedBoard.constraint).toBe("crm_deal_pipeline_fk");
      const blockedColumn = await ownerRefusal("delete from crm_stage where id = $1", [
        built.used.openId,
      ]);
      expect(blockedColumn.constraint).toBe("crm_deal_stage_fk");

      // Nothing was taken: the reported opportunity is still standing where it was.
      const stillThere = await ownerDealRow(built.deal.id);
      expect(stillThere?.stage_id).toBe(built.used.openId);
    });
  });

  describe("opening an opportunity", () => {
    it("files the deal under the board its column belongs to", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const one = await newBoard(session, "Chosen board one");
        const two = await newBoard(session, "Chosen board two");
        const deal = await openDeal(session, {
          leadId: await newLead(session, "Chosen board lead"),
          stageId: two.openId,
          openedByUserId: author.userId,
        });
        return { two, deal };
      });

      // The caller named a stage and nothing else, so the board cannot disagree with the column.
      expect(built.deal.pipelineId).toBe(built.two.pipelineId);
      expect(built.deal.stageId).toBe(built.two.openId);
      expect(built.deal.amountMinorUnits).toBeNull();
      expect(built.deal.currency).toBeNull();
      expect(built.deal.wonAt).toBeNull();
      expect(built.deal.lostAt).toBeNull();
      expect(built.deal.lossReason).toBeNull();
      expect(built.deal.openedByUserId).toBe(author.userId);
      expect(built.deal.createdAt).toBeInstanceOf(Date);
    });

    it("refuses a deal that opens already inside an outcome", async () => {
      for (const stageId of [board.wonId, board.lostId]) {
        const caught = await ruleRefusalFrom(async (session) =>
          openDeal(session, {
            leadId: await newLead(session, `Closed opening ${stageId.slice(0, 4)}`),
            stageId,
            openedByUserId: author.userId,
          }),
        );
        // A deal that arrives in Won is counted in a revenue figure with no work behind it. The outcome
        // columns are stamped by `moveDeal`, which is where the time and the reason get recorded.
        expect(caught.reason).toBe("closed_stage");
      }
    });

    it("refuses a deal for a column that is not there", async () => {
      const caught = await ruleRefusalFrom(async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Missing stage lead"),
          stageId: noColumn(),
          openedByUserId: author.userId,
        }),
      );
      expect(caught.reason).toBe("missing_stage");
    });

    it("allows one live opportunity per lead per board, and two across boards", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const one = await newBoard(session, "Shared lead one");
        const two = await newBoard(session, "Shared lead two");
        const lead = await newLead(session, "Shared lead");
        const first = await openDeal(session, {
          leadId: lead,
          stageId: one.openId,
          openedByUserId: author.userId,
        });
        // Specification §11's independent pipelines: two teams may work the same company, each in their own
        // board, which is why the open-deal index includes the pipeline.
        const second = await openDeal(session, {
          leadId: lead,
          stageId: two.openId,
          openedByUserId: author.userId,
        });
        return { lead, one, two, first, second };
      });
      expect(built.first.pipelineId).not.toBe(built.second.pipelineId);
      expect(await countDeals(built.lead)).toBe(2);

      const third = await refusalFrom(async (session) =>
        openDeal(session, {
          leadId: built.lead,
          stageId: built.one.openId,
          openedByUserId: author.userId,
        }),
      );
      expect(third.constraint).toBe("crm_deal_one_open_per_lead_within_pipeline");
      expect(third.reason).toBe("duplicate_open_deal_for_lead");

      // A closed opportunity frees the slot, so last year's won account can be worked again this year.
      await withTenantSession(handle, scopeA(), (session) =>
        moveDeal(session, { dealId: built.first.id, stageId: built.one.wonId }),
      );
      const reopened = await withTenantSession(handle, scopeA(), (session) =>
        openDeal(session, {
          leadId: built.lead,
          stageId: built.one.openId,
          openedByUserId: author.userId,
        }),
      );
      expect(reopened.id).not.toBe(built.first.id);
      expect(await countDeals(built.lead, built.one.pipelineId)).toBe(2);
    });

    it("refuses a deal whose lead, author or column is not in this workspace", async () => {
      const noLead = await refusalFrom((session) =>
        openDeal(session, {
          leadId: asLeadId(randomUUID()),
          stageId: board.openId,
          openedByUserId: author.userId,
        }),
      );
      expect(noLead.constraint).toBe("crm_deal_lead_fk");
      expect(noLead.reason).toBe("lead_missing");

      const noAuthor = await refusalFrom(async (session) => {
        const lead = await newLead(session, "Unattributed deal lead");
        return session.execute(
          `insert into crm_deal
             (organization_id, workspace_id, lead_id, pipeline_id, stage_id, opened_by_user_id)
           values ($1,$2,$3,$4,$5,$6)`,
          [
            session.scope.organizationId,
            session.scope.workspaceId,
            lead,
            board.pipelineId,
            board.openId,
            randomUUID(),
          ],
        );
      });
      expect(noAuthor.constraint).toBe("crm_deal_opened_by_user_fk");
      expect(noAuthor.reason).toBe("deal_author_missing");
    });

    it("refuses a deal that names a column from another board", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const other = await newBoard(session, "Elsewhere board");
        const lead = await newLead(session, "Elsewhere lead");
        return { other, lead };
      });

      // Reachable only by writing past this package: `openDeal` reads the board from the stage. The
      // three-column key is what stops a raw write making the same claim.
      const caught = await refusalFrom((session) =>
        session.execute(
          `insert into crm_deal
             (organization_id, workspace_id, lead_id, pipeline_id, stage_id, opened_by_user_id)
           values ($1,$2,$3,$4,$5,$6)`,
          [session.scope.organizationId, session.scope.workspaceId, built.lead, board.pipelineId, built.other.openId, author.userId],
        ),
      );
      expect(caught.constraint).toBe("crm_deal_stage_fk");
      expect(caught.reason).toBe("stage_missing");
    });

    it("refuses half a value, a negative value and a currency that is not three capitals", async () => {
      const amountOnly = await refusalFrom(async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Amount only"),
          stageId: board.openId,
          amountMinorUnits: 250000,
          openedByUserId: author.userId,
        }),
      );
      expect(amountOnly.constraint).toBe("crm_deal_amount_pairing");
      expect(amountOnly.reason).toBe("deal_value_incomplete");

      const currencyOnly = await refusalFrom(async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Currency only"),
          stageId: board.openId,
          currency: "PKR",
          openedByUserId: author.userId,
        }),
      );
      expect(currencyOnly.reason).toBe("deal_value_incomplete");

      const lowercase = await refusalFrom(async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Lowercase currency"),
          stageId: board.openId,
          amountMinorUnits: 250000,
          currency: "pkr",
          openedByUserId: author.userId,
        }),
      );
      expect(lowercase.constraint).toBe("crm_deal_currency_iso");
      expect(lowercase.reason).toBe("currency_not_iso");

      const negative = await refusalFrom(async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Negative amount"),
          stageId: board.openId,
          amountMinorUnits: -1,
          currency: "PKR",
          openedByUserId: author.userId,
        }),
      );
      expect(negative.constraint).toBe("crm_deal_amount_non_negative");
      expect(negative.reason).toBe("deal_amount_negative");
    });
  });

  describe("moving a deal and what it owes", () => {
    it("stamps the win when the deal enters a won column", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Winning board");
        const deal = await newDeal(session, fresh, "Winning deal");
        return { fresh, deal };
      });

      const stamp = at(60);
      const won = await withTenantSession(handle, scopeA(), (session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: built.fresh.wonId, at: stamp }),
      );
      expect(won?.stageId).toBe(built.fresh.wonId);
      expect(won?.wonAt?.getTime()).toBe(stamp.getTime());
      expect(won?.lostAt).toBeNull();
      expect(won?.lossReason).toBeNull();

      const stored = await withTenantSession(handle, scopeA(), (session) =>
        findDeal(session, built.deal.id),
      );
      expect(stored?.wonAt?.getTime()).toBe(stamp.getTime());

      // A move between two open columns stamps nothing, which is the difference between a stage and an outcome.
      const other = await withTenantSession(handle, scopeA(), async (session) => {
        const column = await addStage(session, { pipelineId: built.fresh.pipelineId, name: "Second open" });
        const deal = await newDeal(session, built.fresh, "Still open deal");
        const moved = await moveDeal(session, { dealId: deal.id, stageId: column.id });
        return moved;
      });
      expect(other?.stageId).not.toBe(built.fresh.openId);
      expect(other?.wonAt).toBeNull();
      expect(other?.lostAt).toBeNull();

      const missing = await withTenantSession(handle, scopeA(), (session) =>
        moveDeal(session, { dealId: noDeal(), stageId: built.fresh.lostId, lossReason: "n/a" }),
      );
      expect(missing).toBeUndefined();
    });

    it("refuses a loss nobody explained, and accepts one with a reason", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Losing board");
        const deal = await newDeal(session, fresh, "Losing deal");
        return { fresh, deal };
      });

      const silent = await refusalFrom((session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: built.fresh.lostId }),
      );
      expect(silent.constraint).toBe("crm_deal_lost_explained");
      expect(silent.reason).toBe("deal_loss_unexplained");

      // Whitespace is the same absence: `stated()` trims before it measures.
      const blank = await refusalFrom((session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: built.fresh.lostId, lossReason: "   " }),
      );
      expect(blank.reason).toBe("deal_loss_unexplained");

      // The refused writes stored nothing, so the deal is still where it was and still open.
      const before = await withTenantSession(handle, scopeA(), (session) => findDeal(session, built.deal.id));
      expect(before?.stageId).toBe(built.fresh.openId);
      expect(before?.lostAt).toBeNull();

      const lost = await withTenantSession(handle, scopeA(), (session) =>
        moveDeal(session, {
          dealId: built.deal.id,
          stageId: built.fresh.lostId,
          lossReason: "No budget until their next fiscal year.",
          at: at(30),
        }),
      );
      expect(lost?.lostAt).toBeInstanceOf(Date);
      expect(lost?.lossReason).toBe("No budget until their next fiscal year.");
      expect(lost?.wonAt).toBeNull();
    });

    it("refuses a reason with no outcome, and an outcome with both stamps", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Contradiction board");
        const deal = await newDeal(session, fresh, "Contradiction deal");
        return { fresh, deal };
      });

      const orphan = await refusalFrom((session) =>
        session.execute("update crm_deal set loss_reason = $2 where id = $1", [
          built.deal.id,
          "Cheaper than we thought.",
        ]),
      );
      expect(orphan.constraint).toBe("crm_deal_reason_needs_outcome");
      expect(orphan.reason).toBe("deal_reason_without_outcome");

      const both = await refusalFrom((session) =>
        session.execute(
          "update crm_deal set won_at = now(), lost_at = now(), loss_reason = $2 where id = $1",
          [built.deal.id, "Both, somehow."],
        ),
      );
      expect(both.constraint).toBe("crm_deal_outcome_exclusive");
      expect(both.reason).toBe("deal_both_outcomes");

      const tooLong = await refusalFrom((session) =>
        session.execute(
          "update crm_deal set lost_at = now(), loss_reason = $2 where id = $1",
          [built.deal.id, "r".repeat(4001)],
        ),
      );
      expect(tooLong.constraint).toBe("crm_deal_loss_reason_within_cap");
      expect(tooLong.reason).toBe("value_too_long");
    });

    it("refuses an outcome that predates the opportunity", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Backdated board");
        const deal = await newDeal(session, fresh, "Backdated deal");
        return { fresh, deal };
      });

      const caught = await refusalFrom((session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: built.fresh.wonId, at: at(-3600) }),
      );
      expect(caught.constraint).toBe("crm_deal_won_after_creation");
      expect(caught.reason).toBe("deal_closed_before_created");
      expect(caught.field).toBe("at");
    });

    it("keeps a closed outcome closed, in this package and at the row", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Closed board");
        const deal = await newDeal(session, fresh, "Closed deal");
        const won = await moveDeal(session, { dealId: deal.id, stageId: fresh.wonId });
        if (won === undefined) throw new Error("the deal vanished during the test");
        return { fresh, deal: won };
      });

      const moved = await ruleRefusalFrom((session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: built.fresh.lostId, lossReason: "Second thoughts" }),
      );
      expect(moved.reason).toBe("already_closed");

      const cleared = await refusalFrom((session) =>
        session.execute("update crm_deal set won_at = null where id = $1", [built.deal.id]),
      );
      const reDated = await refusalFrom((session) =>
        session.execute("update crm_deal set won_at = won_at + interval '1 hour' where id = $1", [
          built.deal.id,
        ]),
      );
      // A policy cannot compare the row it has with the row it is being given, so this rule is a trigger and
      // arrives as `42501`, the same shape as an append-only table's refusal.
      expect(cleared.constraint).toBeUndefined();
      expect(cleared.reason).toBe("write_refused_by_security_rules");
      expect(reDated.reason).toBe("write_refused_by_security_rules");

      const stored = await ownerDealRow(built.deal.id);
      expect(stored?.won_at).toBeInstanceOf(Date);
      expect(stored?.stage_id).toBe(built.fresh.wonId);

      // Money is not an outcome: a figure reported after the fact corrects a total, not whether the deal
      // happened, so it stays editable on a closed row.
      const revalued = await withTenantSession(handle, scopeA(), (session) =>
        setDealValue(session, { dealId: built.deal.id, amountMinorUnits: 120000, currency: "PKR" }),
      );
      expect(revalued?.amountMinorUnits).toBe(120000);
      expect(revalued?.wonAt).toBeInstanceOf(Date);
    });

    it("corrects a mis-stamped outcome only through the admin path", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Correction board");
        const deal = await newDeal(session, fresh, "Correction deal");
        const won = await moveDeal(session, { dealId: deal.id, stageId: fresh.wonId });
        if (won === undefined) throw new Error("the deal vanished during the test");
        return { fresh, deal: won };
      });

      const client = await handle.pool.connect();
      try {
        await client.query("begin");
        await client.query("set local app.crm_mutation = 'on'");
        await client.query("update crm_deal set won_at = null, stage_id = $2 where id = $1", [
          built.deal.id,
          built.fresh.openId,
        ]);
        await client.query("commit");
      } finally {
        client.release();
      }

      const stored = await ownerDealRow(built.deal.id);
      // The gate is both a setting and a role, which is what makes it usable for account erasure later and
      // unusable by the application role. See `audit_event` in migration 0001.
      expect(stored?.won_at).toBeNull();
      expect(stored?.stage_id).toBe(built.fresh.openId);
    });

    it("re-values an open deal and clears a value that was wrong", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const fresh = await newBoard(session, "Revalue board");
        const deal = await openDeal(session, {
          leadId: await newLead(session, "Revalue deal"),
          stageId: fresh.openId,
          amountMinorUnits: 90000,
          currency: "PKR",
          openedByUserId: author.userId,
        });
        return { fresh, deal };
      });
      expect(built.deal.amountMinorUnits).toBe(90000);

      const changed = await withTenantSession(handle, scopeA(), (session) =>
        setDealValue(session, { dealId: built.deal.id, amountMinorUnits: 145000, currency: "USD" }),
      );
      expect(changed?.amountMinorUnits).toBe(145000);
      expect(changed?.currency).toBe("USD");

      const cleared = await withTenantSession(handle, scopeA(), (session) =>
        setDealValue(session, { dealId: built.deal.id, amountMinorUnits: null, currency: null }),
      );
      expect(cleared?.amountMinorUnits).toBeNull();
      expect(cleared?.currency).toBeNull();

      const halfPair = await refusalFrom((session) =>
        setDealValue(session, { dealId: built.deal.id, amountMinorUnits: 100, currency: null }),
      );
      expect(halfPair.reason).toBe("deal_value_incomplete");
    });

    it("refuses a deal moved onto another board's column", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const one = await newBoard(session, "Own board move");
        const two = await newBoard(session, "Other board move");
        const deal = await newDeal(session, one, "Own board deal");
        return { one, two, deal };
      });

      const caught = await ruleRefusalFrom((session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: built.two.openId }),
      );
      // A deal changes board by being opened there, not by being dragged: the board is what the pipeline
      // total is measured against, so quietly switching it would move money between two teams' numbers.
      expect(caught.reason).toBe("different_pipeline");
      expect(await countDeals(built.deal.leadId, built.one.pipelineId)).toBe(1);

      const noStage = await ruleRefusalFrom((session) =>
        moveDeal(session, { dealId: built.deal.id, stageId: noColumn() }),
      );
      expect(noStage.reason).toBe("missing_stage");
    });

    it("reads a board's deals back, newest first and filtered", async () => {
      const built = await withTenantSession(handle, scopeA(), async (session) => {
        const listed = await newBoard(session, "Listing board");
        // A second open column, so one deal can sit somewhere other than the board's first one.
        const extra = await addStage(session, { pipelineId: listed.pipelineId, name: "Second column" });
        return { listed, extraId: extra.id, unused: await newBoard(session, "Unused listing board") };
      });

      // Separate sessions, because `now()` is fixed for the whole transaction: two deals written together
      // share a creation timestamp, and the newest-first order would be decided by uuid instead.
      const older = await withTenantSession(handle, scopeA(), (session) =>
        newDeal(session, built.listed, "Older listing deal"),
      );
      const newer = await withTenantSession(handle, scopeA(), async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Newer listing deal"),
          stageId: built.extraId,
          openedByUserId: author.userId,
          amountMinorUnits: 75000,
          currency: "PKR",
        }),
      );

      const onBoard = await withTenantSession(handle, scopeA(), (session) =>
        listDeals(session, { pipelineId: built.listed.pipelineId }),
      );
      expect(onBoard.map((deal) => deal.id)).toEqual([newer.id, older.id]);
      expect(onBoard.find((deal) => deal.id === newer.id)?.amountMinorUnits).toBe(75000);

      const inColumn = await withTenantSession(handle, scopeA(), (session) =>
        listDeals(session, { stageId: built.listed.openId }),
      );
      expect(inColumn.map((deal) => deal.id)).toEqual([older.id]);

      const forLead = await withTenantSession(handle, scopeA(), (session) =>
        listDeals(session, { leadId: newer.leadId }),
      );
      expect(forLead.map((deal) => deal.id)).toEqual([newer.id]);

      const nowhere = await withTenantSession(handle, scopeA(), (session) =>
        listDeals(session, { pipelineId: built.unused.pipelineId }),
      );
      expect(nowhere).toEqual([]);

      const notFound = await withTenantSession(handle, scopeA(), (session) =>
        findDeal(session, noDeal()),
      );
      expect(notFound).toBeUndefined();
      const missingBoard = await withTenantSession(handle, scopeA(), (session) =>
        findPipeline(session, noBoard()),
      );
      expect(missingBoard).toBeUndefined();
    });
  });

  describe("one workspace's board stays its own", () => {
    it("does not list, find or join another workspace's board", async () => {
      const seen = await withTenantSession(handle, scopeA(), async (session) => ({
        pipelines: await listPipelines(session),
        deal: await findDeal(session, foreign.deal.id),
        columns: await listStages(session, foreign.board.pipelineId),
      }));
      expect(seen.pipelines.map((pipeline) => pipeline.id)).not.toContain(foreign.board.pipelineId);
      expect(seen.deal).toBeUndefined();
      expect(seen.columns).toEqual([]);

      // The stage is invisible rather than foreign: the policy hides the row before the key is consulted,
      // so a probe cannot tell an occupied column from somebody else's board.
      const refused = await ruleRefusalFrom(async (session) =>
        openDeal(session, {
          leadId: await newLead(session, "Cross tenant lead"),
          stageId: foreign.board.openId,
          openedByUserId: author.userId,
        }),
      );
      expect(refused.reason).toBe("missing_stage");
    });

    it("refuses a deal written straight at another tenant's rows", async () => {
      const caught = await refusalFrom(
        (session) =>
          session.execute(
            `insert into crm_deal
               (organization_id, workspace_id, lead_id, pipeline_id, stage_id, opened_by_user_id)
             values ($1,$2,$3,$4,$5,$6)`,
            [
              tenants.orgB,
              tenants.wsB,
              foreign.deal.leadId,
              foreign.board.pipelineId,
              foreign.board.openId,
              foreign.deal.openedByUserId,
            ],
          ),
        "write_refused_by_security_rules",
        undefined,
        scopeA(),
      );
      expect(caught.postgresCode).toBe("42501");
      expect(await countDeals(foreign.deal.leadId)).toBe(1);
    });
  });

  describe("the new tables keep their guarantees", () => {
    const tables = "('crm_pipeline', 'crm_stage', 'crm_deal')";

    it("names every check constraint the three new tables declare", async () => {
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ${tables}
            and c.contype = 'c'
            and c.conname not like '%_notnull'
          order by c.conname`,
      );
      expect(rows.length).toBeGreaterThan(12);
      for (const row of rows) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.conname);
    });

    it("names every foreign key the three new tables declare", async () => {
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ${tables}
            and c.contype = 'f'
          order by c.conname`,
      );
      expect(rows.map((row) => row.conname)).toEqual([
        "crm_deal_lead_fk",
        "crm_deal_opened_by_user_fk",
        "crm_deal_pipeline_fk",
        "crm_deal_scope_fk",
        "crm_deal_stage_fk",
        "crm_pipeline_scope_fk",
        "crm_stage_pipeline_fk",
        "crm_stage_scope_fk",
      ]);
      for (const row of rows) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.conname);
    });

    it("names every uniqueness rule the three new tables declare", async () => {
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ${tables}
            and c.contype = 'u'
          order by c.conname`,
      );
      // The composite keys are reference targets, never violated by a write this layer makes.
      expect(rows.map((row) => row.conname)).toEqual([
        "crm_deal_workspace_id_pair",
        "crm_pipeline_workspace_id_pair",
        "crm_stage_workspace_pipeline_id_key",
      ]);

      // The five index-level rules are what a user collides with, and PostgreSQL reports them by name, so
      // they belong in the tables even though they are not constraints.
      const { rows: indexed } = await handle.pool.query<{ indexname: string }>(
        `select i.indexname from pg_indexes i
           join pg_class t on t.relname = i.tablename
           join pg_index x on x.indexrelid = format('%I.%I', i.schemaname, i.indexname)::regclass
          where x.indisunique
            and t.relname in ${tables}
            and i.indexname not like '%_pkey'
            and i.indexname not like '%_workspace_id_pair'
            and i.indexname <> 'crm_stage_workspace_pipeline_id_key'
          order by i.indexname`,
      );
      expect(indexed.map((row) => row.indexname)).toEqual([
        "crm_deal_one_open_per_lead_within_pipeline",
        "crm_pipeline_name_within_workspace",
        "crm_pipeline_one_default_per_workspace",
        "crm_stage_name_within_pipeline",
        "crm_stage_position_within_pipeline",
      ]);
      for (const row of indexed) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.indexname);
    });

    it("subjects each new table to row-level security and freezes a closed outcome", async () => {
      const { rows } = await handle.pool.query<{ relname: string; relrowsecurity: boolean; policies: string }>(
        `select t.relname, t.relrowsecurity,
                coalesce(string_agg(p.policyname, ',' order by p.policyname), '') as policies
           from pg_class t
           left join pg_policies p on p.tablename = t.relname
          where t.relkind = 'r'
            and t.relname in ${tables}
          group by t.relname, t.relrowsecurity
          order by t.relname`,
      );
      expect(rows.map((row) => [row.relname, row.relrowsecurity, row.policies])).toEqual([
        ["crm_deal", true, "crm_deal_in_scope"],
        ["crm_pipeline", true, "crm_pipeline_in_scope"],
        ["crm_stage", true, "crm_stage_in_scope"],
      ]);

      const { rows: triggers } = await handle.pool.query<{ relname: string; triggers: string }>(
        `select t.relname, coalesce(string_agg(distinct tg.tgname, ',' order by tg.tgname), '') as triggers
           from pg_class t
           left join pg_trigger tg on tg.tgrelid = t.oid and not tg.tgisinternal
          where t.relkind = 'r'
            and t.relname in ${tables}
          group by t.relname
          order by t.relname`,
      );
      // Only the deal has a rule a policy cannot express. The board and its columns are ordinary mutable
      // configuration.
      expect(triggers.map((row) => [row.relname, row.triggers])).toEqual([
        ["crm_deal", "crm_deal_outcome_frozen"],
        ["crm_pipeline", ""],
        ["crm_stage", ""],
      ]);
    });

    it("lets the application role write the board it is shown", async () => {
      const { rows } = await handle.pool.query<{ table_name: string; can_read: boolean; can_write: boolean }>(
        `select table_name,
                has_table_privilege('scalevia_app', table_name, 'select') as can_read,
                has_table_privilege('scalevia_app', table_name, 'insert') and
                has_table_privilege('scalevia_app', table_name, 'update') and
                has_table_privilege('scalevia_app', table_name, 'delete') as can_write
           from information_schema.tables
          where table_schema = 'public'
            and table_name in ('crm_pipeline', 'crm_stage', 'crm_deal')
          order by table_name`,
      );
      // Unlike the score history, a board is edited and a deal is moved, so all four verbs are needed. The
      // freeze on a closed outcome is the trigger's job, not the grant list's.
      expect(rows.map((row) => [row.table_name, row.can_read, row.can_write])).toEqual([
        ["crm_deal", true, true],
        ["crm_pipeline", true, true],
        ["crm_stage", true, true],
      ]);
    });
  });
});

/**
 * The compile-time half of two rules that have no row-level counterpart.
 *
 * A board id cannot be handed to a call expecting a column id, and a caller cannot name the board its deal
 * belongs to — both are stopped by the types rather than by PostgreSQL, so nothing in the live suite would
 * notice them coming back. `tsc` fails on an unused `@ts-expect-error`, which is what makes this a test.
 */
const unrepresentable = (): void => {
  const boardId = noBoard();
  // @ts-expect-error a board id is not a column id, whatever uuid shape they share
  const mistaken: DealStageId = boardId;
  const deal: NewDeal = {
    leadId: asLeadId(randomUUID()),
    stageId: mistaken,
    openedByUserId: author.userId,
    // @ts-expect-error the deal's board is read from its stage, never chosen by the caller
    pipelineId: boardId,
  };
  void [deal, mistaken];
};

