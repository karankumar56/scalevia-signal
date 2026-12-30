import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asCampaignId,
  asOrganizationId,
  asPlanVersionId,
  asWorkspaceId,
  type CampaignId,
  type JobId,
  type PlanVersionId,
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
  approveCampaign,
  CampaignNotApprovableError,
  completeCampaign,
  createCampaign,
  enqueueJob,
  findCampaign,
  findJob,
  findJobByIdempotencyKey,
  findPlanVersion,
  finishJob,
  listCampaigns,
  listPlanVersions,
  listQueryRuns,
  recordPlanVersion,
  recordQueryRun,
  setCampaignSpend,
  sourceCoverage,
  startCampaign,
  startJob,
  type NewCampaign,
  type NewJob,
  type NewPlanVersion,
  type NewQueryRun,
} from "./index";

/**
 * The research execution tables against the real database.
 *
 * These four tables are where the specification's money and honesty rules live: a campaign may not
 * spend before it is approved, may not spend past its cap, may not close short of its target without
 * saying why, and may not report a source as searched when the request never went out. Every one of
 * those is a PostgreSQL refusal asserted here, not a convention in a document.
 */
loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase(
  "execution",
  "the budget, approval, job-replay and searched-or-not rules of the campaign and job tables",
);

const runId = randomUUID().slice(0, 8);
let handle: Database;

/**
 * Test times are offsets from the run, not calendar dates.
 *
 * fixed date ends up ordering itself before its own creation, and the check that fires is the timestamp
 * one rather than the rule the test is about. The schema tolerates 60 seconds of drift between two
 * machines' clocks (`schema/common.ts`); the inversions asserted below are hours wide, so they exercise
 * the rule and not the tolerance.
 */
const at = (offsetSeconds: number): Date => new Date(Date.now() + offsetSeconds * 1000);

const tenants = { orgT: "", wsT: "", orgU: "", wsU: "" };
const approver = { userId: "" };
const createdRuns: string[] = [];
const createdJobs: string[] = [];
const createdPlans: PlanVersionId[] = [];
const createdCampaigns: CampaignId[] = [];

const scopeT = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgT),
  workspaceId: asWorkspaceId(tenants.wsT),
});
const scopeU = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgU),
  workspaceId: asWorkspaceId(tenants.wsU),
});

const campaignFixture = (name: string, extra: Partial<NewCampaign> = {}): NewCampaign => ({
  name,
  requestedCount: 10,
  budgetCurrency: "USD",
  budgetCapMinorUnits: 5000,
  ...extra,
});

const planFixture = (
  campaignId: CampaignId,
  version: number,
  extra: Partial<NewPlanVersion> = {},
): NewPlanVersion => ({
  campaignId,
  version,
  summary: `Reach Karachi agencies under 50 staff, version ${String(version)}`,
  depth: "standard",
  searchQueries: ["marketing agency karachi", "digital agency karachi under 50 staff"],
  maxCompanies: 100,
  maxPages: 400,
  maxIterations: 3,
  estimatedCurrency: "USD",
  estimatedLowMinorUnits: 800,
  estimatedCapMinorUnits: 2400,
  ...extra,
});

const jobFixture = (campaignId: CampaignId, idempotencyKey: string, extra: Partial<NewJob> = {}): NewJob => ({
  campaignId,
  stage: "discover",
  idempotencyKey,
  ...extra,
});

const runFixture = (
  campaignId: CampaignId,
  jobId: JobId,
  extra: Partial<NewQueryRun> = {},
): NewQueryRun => ({
  campaignId,
  jobId,
  connectorId: "brave-search",
  queryText: "marketing agency karachi",
  status: "executed",
  // A search happened in the past, and nothing orders `attempted_at` against a `now()` default, so this
  // one fixture can stay an exact instant for the round-trip assertion below.
  attemptedAt: new Date("2026-12-21T10:00:00.000Z"),
  resultsCount: 20,
  ...extra,
});

/** Opens a campaign and keeps track of it for teardown. */
const newCampaign = async (session: TenantSession, name: string, extra: Partial<NewCampaign> = {}) => {
  const created = await createCampaign(session, campaignFixture(name, extra));
  createdCampaigns.push(created.id);
  return created;
};

/**
 * A campaign with its plan approved, which is the state a real run starts from.
 *
 * The approval is an hour old: `campaign_started_after_creation` compares a start against a row created
 * by `now()`, so a start time has to be in the future for the ordering rules to mean what they say.
 */
const approvedCampaign = async (session: TenantSession, name: string, requestedCount = 10) => {
  const campaign = await newCampaign(session, name, { requestedCount });
  const plan = await recordPlanVersion(session, planFixture(campaign.id, 1));
  createdPlans.push(plan.id);
  const approved = await approveCampaign(session, {
    campaignId: campaign.id,
    planVersionId: plan.id,
    approvedByUserId: approver.userId,
    approvedAt: at(-3600),
  });
  return { campaign: approved, plan };
};

/**
 * Runs one body and returns the refusal it raised.
 *
 * Same contract as in `repositories.test.ts`: the rejection has to leave the session, because a body that
 * catches it trips the commit-tag guard. One violation at a time, so the reported reason means what the
 * test says it means. The statements here include raw SQL that never passes through a repository, so the
 * classification happens in this helper — which is also how a caller outside this package sees them.
 */
const refusalFrom = async (
  body: (session: TenantSession) => Promise<unknown>,
  reason: string,
  field?: string,
  scope: TenantScope = scopeT(),
): Promise<DatabaseConstraintError> => {
  const caught = await withTenantSession(handle, scope, body).then(
    () => undefined,
    (error: unknown) => classifyDatabaseError(error),
  );
  if (!(caught instanceof DatabaseConstraintError)) {
    throw new Error(`expected a named refusal, got ${String(caught)}`);
  }
  expect(caught.reason).toBe(reason);
  if (field !== undefined) expect(caught.field).toBe(field);
  return caught;
};

const countIn = async (table: string, workspaceId: string): Promise<number> => {
  const { rows } = await handle.pool.query<{ total: string }>(
    `select count(*)::text as total from "${table}" where workspace_id = $1`,
    [workspaceId],
  );
  return Number(rows[0]?.total ?? "0");
};

describe.skipIf(!enabled)("campaigns, plans and jobs on the real database", { timeout: 20_000 }, () => {
  beforeAll(async () => {
    handle = createDatabase();
    await applyMigrations(handle);

    tenants.orgT = randomUUID();
    tenants.wsT = randomUUID();
    tenants.orgU = randomUUID();
    tenants.wsU = randomUUID();
    approver.userId = randomUUID();

    await handle.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3), ($4,$5,$6)",
      [
        tenants.orgT, `Execution Test T ${runId}`, `exec-t-${runId}`,
        tenants.orgU, `Execution Test U ${runId}`, `exec-u-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into workspace (id, organization_id, name, slug) values ($1,$2,$3,$4), ($5,$6,$7,$8)",
      [
        tenants.wsT, tenants.orgT, `Workspace T ${runId}`, `workspace-t-${runId}`,
        tenants.wsU, tenants.orgU, `Workspace U ${runId}`, `workspace-u-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into app_user (id, identity_subject, email) values ($1,$2,$3)",
      [approver.userId, `approver-${runId}`, `approver-${runId}@example.test`],
    );
  });

  afterAll(async () => {
    if (handle === undefined) return;
    const client = await handle.pool.connect();
    try {
      await client.query("begin");
      await client.query("delete from source_query_run where id = any($1::uuid[])", [createdRuns]);
      await client.query("delete from research_job where id = any($1::uuid[])", [createdJobs]);
      await client.query("delete from research_plan_version where id = any($1::uuid[])", [createdPlans]);
      await client.query("delete from research_campaign where id = any($1::uuid[])", [createdCampaigns]);
      await client.query("delete from app_user where id = $1", [approver.userId]);
      await client.query("delete from workspace where id = any($1::uuid[])", [[tenants.wsT, tenants.wsU]]);
      await client.query("delete from organization where id = any($1::uuid[])", [[tenants.orgT, tenants.orgU]]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(handle);
    }
  });

  describe("the campaign row", () => {
    it("stores a draft with the defaults the schema promises", async () => {
      const written = await withTenantSession(handle, scopeT(), (session) =>
        newCampaign(session, `Draft Round Trip ${runId}`),
      );

      expect(written.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(written.status).toBe("draft");
      expect(written.qualifiedCount).toBe(0);
      expect(written.spentMinorUnits).toBe(0);
      expect(written.archived).toBe(false);
      expect(written.approvedAt).toBeNull();
      expect(written.completedAt).toBeNull();
      expect(written.createdAt).toBeInstanceOf(Date);
      expect(written.updatedAt).toBeInstanceOf(Date);

      const readBack = await withTenantSession(handle, scopeT(), (session) =>
        findCampaign(session, written.id),
      );
      expect(readBack).toEqual(written);
    });

    it("files the row under the session's tenant, not under anything the caller chose", async () => {
      const written = await withTenantSession(handle, scopeT(), (session) =>
        newCampaign(session, `Scoped Campaign ${runId}`),
      );
      const { rows } = await handle.pool.query<{ organization_id: string; workspace_id: string }>(
        "select organization_id, workspace_id from research_campaign where id = $1",
        [written.id],
      );
      expect(rows[0]).toEqual({
        organization_id: tenants.orgT,
        workspace_id: tenants.wsT,
      });
    });

    it("refuses a currency that is not three uppercase letters", async () => {
      await refusalFrom(
        (session) => newCampaign(session, `Bad Currency ${runId}`, { budgetCurrency: "usd" }),
        "currency_not_iso",
        "budgetCurrency",
      );
    });

    it("refuses a target of zero, which would make every report 0% or infinite", async () => {
      await refusalFrom(
        (session) => newCampaign(session, `No Target ${runId}`, { requestedCount: 0 }),
        "target_count_not_positive",
        "requestedCount",
      );
    });

    it("refuses an approval date with nobody attached to it", async () => {
      await refusalFrom(
        (session) =>
          newCampaign(session, `Unattributed Approval ${runId}`, {
            approvedAt: at(-3600),
          }),
        "approval_unattributed",
        "approvedByUserId",
      );
    });

    it("refuses an approver who does not exist", async () => {
      await refusalFrom(
        (session) =>
          newCampaign(session, `Imaginary Approver ${runId}`, {
            approvedAt: at(-3600),
            approvedByUserId: randomUUID(),
          }),
        "approver_missing",
        "approvedByUserId",
      );
    });

    it("accepts spend up to the cap", async () => {
      const atCap = await withTenantSession(handle, scopeT(), async (session) => {
        const { campaign } = await approvedCampaign(session, `Budget Ceiling ${runId}`);
        await setCampaignSpend(session, { campaignId: campaign.id, spentMinorUnits: 5000 });
        return findCampaign(session, campaign.id);
      });
      expect(atCap?.spentMinorUnits).toBe(5000);
    });

    it("refuses the unit of spend past the cap", async () => {
      await refusalFrom(async (session) => {
        const { campaign } = await approvedCampaign(session, `Over Budget ${runId}`);
        await setCampaignSpend(session, { campaignId: campaign.id, spentMinorUnits: 5001 });
      }, "budget_exceeded", "spentMinorUnits");
    });

    it("refuses to spend before anyone approved", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Unapproved Spend ${runId}`);
        await setCampaignSpend(session, { campaignId: campaign.id, spentMinorUnits: 1 });
      }, "spend_without_approval", "approvedAt");
    });

    it("starts an approved campaign and records when it began", async () => {
      const startedAt = at(1);
      const started = await withTenantSession(handle, scopeT(), async (session) => {
        const { campaign } = await approvedCampaign(session, `Started Campaign ${runId}`);
        return startCampaign(session, { campaignId: campaign.id, startedAt });
      });

      expect(started?.status).toBe("running");
      expect(started?.startedAt?.toISOString()).toBe(startedAt.toISOString());
    });

    it("refuses to start a campaign nobody approved", async () => {
      const untouched = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Unapproved Start ${runId}`);
        const started = await startCampaign(session, { campaignId: campaign.id, startedAt: at(1) });
        const stored = await findCampaign(session, campaign.id);
        return { started, stored };
      });

      // The repository's `where status = 'approved'` matched nothing, so nothing was written.
      expect(untouched.started).toBeUndefined();
      expect(untouched.stored?.status).toBe("draft");
      expect(untouched.stored?.startedAt).toBeNull();
    });

    it("refuses a running status on a campaign that was never approved", async () => {
      // Past the repository this time: a caller that writes the table directly still cannot.
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Self Started ${runId}`);
        await session.execute("update research_campaign set status = 'running' where id = $1", [
          campaign.id,
        ]);
      }, "spend_without_approval", "status");
    });

    it("refuses a start that predates the approval by more than clock drift", async () => {
      // The approval is deliberately in the future so that this row breaks exactly one rule:
      // `campaign_started_after_creation` is still satisfied, so the reason names the approval instead.
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Started Too Early ${runId}`, {
          approvedAt: at(3600),
          approvedByUserId: approver.userId,
        });
        await session.execute(
          "update research_campaign set status = 'running', started_at = $2 where id = $1",
          [campaign.id, at(1)],
        );
      }, "started_before_approved", "startedAt");
    });

    it("will not be marked complete without an end date", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Undated Completion ${runId}`);
        await session.execute("update research_campaign set status = 'cancelled' where id = $1", [
          campaign.id,
        ]);
      }, "completion_without_end_date", "completedAt");
    });

    it("requires a reason when the run fell short of the target", async () => {
      const caught = await refusalFrom(async (session) => {
        const { campaign } = await approvedCampaign(session, `Short Run ${runId}`, 100);
        await completeCampaign(session, {
          campaignId: campaign.id,
          qualifiedCount: 63,
          completedAt: at(60),
        });
      }, "shortfall_unexplained", "shortfallReason");
      // The message names the rule, never the counts or the campaign name.
      expect(caught.message).not.toContain(`Short Run ${runId}`);

      const closed = await withTenantSession(handle, scopeT(), async (session) => {
        const { campaign } = await approvedCampaign(session, `Explained Shortfall ${runId}`, 100);
        return completeCampaign(session, {
          campaignId: campaign.id,
          qualifiedCount: 63,
          completedAt: at(60),
          shortfallReason: "63 businesses matched; the remaining queries returned no new candidates.",
        });
      });
      expect(closed?.qualifiedCount).toBe(63);
      expect(closed?.shortfallReason).toContain("no new candidates");
    });

    it("accepts a blank-looking reason as no reason at all", async () => {
      // Whitespace is what a worker writes when it means to explain and does not, so the rule trims.
      await refusalFrom(async (session) => {
        const { campaign } = await approvedCampaign(session, `Whitespace Shortfall ${runId}`, 100);
        await completeCampaign(session, {
          campaignId: campaign.id,
          qualifiedCount: 63,
          completedAt: at(60),
          shortfallReason: "   ",
        });
      }, "shortfall_unexplained", "shortfallReason");
    });

    it("lists by status, lists every status when not told one, and hides another tenant entirely", async () => {
      const draft = await withTenantSession(handle, scopeT(), (session) =>
        newCampaign(session, `Listed Draft ${runId}`),
      );
      const approved = await withTenantSession(handle, scopeT(), async (session) =>
        (await approvedCampaign(session, `Listed Approved ${runId}`)).campaign,
      );

      const drafts = await withTenantSession(handle, scopeT(), (session) =>
        listCampaigns(session, { status: "draft" }),
      );
      expect(drafts.map((row) => row.id)).toContain(draft.id);
      expect(drafts.map((row) => row.id)).not.toContain(approved.id);
      expect(drafts.length).toBeLessThanOrEqual(100);

      // The unfiltered shape is what the campaigns screen actually asks for, so it has to prove it is not
      // quietly the same query with the filter ignored: both statuses created above must appear.
      const everything = await withTenantSession(handle, scopeT(), (session) => listCampaigns(session));
      const ids = everything.map((row) => row.id);
      expect(ids).toContain(draft.id);
      expect(ids).toContain(approved.id);
      expect(new Set(everything.map((row) => row.status)).size).toBeGreaterThan(1);
      // Newest first, so a mixed listing cannot depend on how the status enum happens to sort.
      const stamps = everything.map((row) => row.createdAt.getTime());
      expect(stamps).toEqual([...stamps].sort((left, right) => right - left));

      const fromOtherTenant = await withTenantSession(handle, scopeU(), (session) =>
        findCampaign(session, draft.id),
      );
      expect(fromOtherTenant).toBeUndefined();
      const otherList = await withTenantSession(handle, scopeU(), (session) =>
        listCampaigns(session, { status: "draft" }),
      );
      expect(otherList.map((row) => row.id)).not.toContain(draft.id);
      const otherEverything = await withTenantSession(handle, scopeU(), (session) => listCampaigns(session));
      const otherIds = otherEverything.map((row) => row.id);
      expect(otherIds).not.toContain(draft.id);
      expect(otherIds).not.toContain(approved.id);
    });
  });

  describe("approving a plan", () => {
    it("stamps the plan and the campaign with the same instant and the same person", async () => {
      const stamp = at(-3600);
      const result = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Approval Pair ${runId}`);
        const plan = await recordPlanVersion(session, planFixture(campaign.id, 1));
        createdPlans.push(plan.id);
        expect(plan.approvedAt).toBeNull();
        const approved = await approveCampaign(session, {
          campaignId: campaign.id,
          planVersionId: plan.id,
          approvedByUserId: approver.userId,
          approvedAt: stamp,
        });
        const storedPlan = await findPlanVersion(session, campaign.id, 1);
        return { campaign: approved, storedPlan };
      });

      expect(result.campaign.status).toBe("approved");
      expect(result.campaign.approvedByUserId).toBe(approver.userId);
      expect(result.storedPlan?.approvedAt?.toISOString()).toBe(stamp.toISOString());
      expect(result.storedPlan?.approvedAt).toEqual(result.campaign.approvedAt);
    });

    it("refuses a second approval instead of rewriting who approved", async () => {
      const first = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Double Approval ${runId}`);
        const plan = await recordPlanVersion(session, planFixture(campaign.id, 1));
        createdPlans.push(plan.id);
        const approved = await approveCampaign(session, {
          campaignId: campaign.id,
          planVersionId: plan.id,
          approvedByUserId: approver.userId,
          approvedAt: at(-3600),
        });
        return { campaignId: campaign.id, planVersionId: plan.id, approvedAt: approved.approvedAt };
      });
      const original = first.approvedAt;
      expect(original).toBeInstanceOf(Date);

      const outcome = await withTenantSession(handle, scopeT(), (session) =>
        approveCampaign(session, {
          campaignId: first.campaignId,
          planVersionId: first.planVersionId,
          approvedByUserId: approver.userId,
          approvedAt: at(-1800),
        }),
      ).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(outcome).toBeInstanceOf(CampaignNotApprovableError);
      const stored = await withTenantSession(handle, scopeT(), (session) =>
        findPlanVersion(session, first.campaignId, 1),
      );
      // The second attempt never landed: the approval on the record is still the original instant.
      expect(stored?.approvedAt).toEqual(original);
      expect(stored?.approvedByUserId).toBe(approver.userId);
    });

    it("keeps a rejected approval from being committed as if it had happened", async () => {
      const before = await countIn("research_campaign", tenants.wsT);
      const outcome = await withTenantSession(handle, scopeT(), async (session) => {
        await newCampaign(session, `Rollback Marker ${runId}`);
        // A refusal with no campaign to approve: the plan belongs to a campaign that does not exist.
        const orphan = asPlanVersionId(randomUUID());
        return approveCampaign(session, {
          campaignId: asCampaignId(randomUUID()),
          planVersionId: orphan,
          approvedByUserId: approver.userId,
          approvedAt: new Date(),
        });
      }).then(
        () => "committed",
        (error: unknown) => (error instanceof CampaignNotApprovableError ? "refused" : String(error)),
      );

      expect(outcome).toBe("refused");
      expect(await countIn("research_campaign", tenants.wsT)).toBe(before);
    });
  });

  describe("the plan version", () => {
    it("stores the query list in order and an omitted limitation list as empty", async () => {
      const written = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Plan Round Trip ${runId}`);
        return recordPlanVersion(session, planFixture(campaign.id, 7));
      });
      createdPlans.push(written.id);

      expect(written.version).toBe(7);
      expect(written.searchQueries).toEqual([
        "marketing agency karachi",
        "digital agency karachi under 50 staff",
      ]);
      expect(written.knownLimitations).toEqual([]);
      expect(written.estimatedLowMinorUnits).toBe(800);
      expect(written.estimatedCapMinorUnits).toBe(2400);
    });

    it("refuses a plan that searches nothing", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Empty Plan ${runId}`);
        await recordPlanVersion(session, planFixture(campaign.id, 1, { searchQueries: [] }));
      }, "plan_without_queries", "searchQueries");
    });

    it("refuses a blank query inside the list", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Blank Query Plan ${runId}`);
        await recordPlanVersion(session, planFixture(campaign.id, 1, { searchQueries: [""] }));
      }, "blank_query_in_plan", "searchQueries");
    });

    it("refuses an estimate whose floor exceeds its ceiling", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Reversed Estimate ${runId}`);
        await recordPlanVersion(
          session,
          planFixture(campaign.id, 1, { estimatedLowMinorUnits: 3000, estimatedCapMinorUnits: 2400 }),
        );
      }, "estimate_bounds_reversed", "estimatedCapMinorUnits");
    });

    it("refuses more refinement passes than the five the contract allows", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Too Many Iterations ${runId}`);
        await recordPlanVersion(session, planFixture(campaign.id, 1, { maxIterations: 6 }));
      }, "iteration_limit_exceeded", "maxIterations");
    });

    it("refuses the same version number twice for one campaign", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Duplicate Version ${runId}`);
        const first = await recordPlanVersion(session, planFixture(campaign.id, 2));
        createdPlans.push(first.id);
        await recordPlanVersion(session, planFixture(campaign.id, 2));
      }, "duplicate_plan_version", "version");
    });

    it("refuses a plan filed against another tenant's campaign", async () => {
      const victimCampaign = await withTenantSession(handle, scopeU(), (session) =>
        newCampaign(session, `Victim Campaign ${runId}`),
      );
      // The row's own tenant columns are the attacker's, so the policy lets it through and the
      // composite (workspace_id, campaign_id) key is what stops it.
      await refusalFrom(async (session) => {
        await recordPlanVersion(session, planFixture(victimCampaign.id, 1));
      }, "campaign_missing", "campaignId");
    });

    it("reports a version that was never recorded as absent", async () => {
      const campaign = await withTenantSession(handle, scopeT(), (session) =>
        newCampaign(session, `No Version Nine ${runId}`),
      );
      const missing = await withTenantSession(handle, scopeT(), (session) =>
        findPlanVersion(session, campaign.id, 9),
      );
      expect(missing).toBeUndefined();
    });

    // The approval route asks a caller for a version number, so the numbers have to be listable — otherwise the
    // only way to approve is to guess, and a guessed version that exists approves a plan nobody was shown.
    it("lists a campaign's plans newest version first, and no others", async () => {
      const campaign = await withTenantSession(handle, scopeT(), async (session) => {
        const opened = await newCampaign(session, `Plan Listing ${runId}`);
        for (const version of [1, 2, 3]) {
          createdPlans.push((await recordPlanVersion(session, planFixture(opened.id, version))).id);
        }
        return opened;
      });
      const other = await withTenantSession(handle, scopeT(), (session) =>
        newCampaign(session, `Unplanned Campaign ${runId}`),
      );

      const listed = await withTenantSession(handle, scopeT(), (session) => listPlanVersions(session, campaign.id));
      expect(listed.map((plan) => plan.version)).toEqual([3, 2, 1]);
      expect(listed.map((plan) => plan.campaignId)).toEqual([campaign.id, campaign.id, campaign.id]);

      expect(await withTenantSession(handle, scopeT(), (session) => listPlanVersions(session, other.id))).toEqual([]);

      // A session in another tenant cannot see the plans even knowing the campaign id, which is the same answer
      // the single read gives: absent, not refused.
      expect(await withTenantSession(handle, scopeU(), (session) => listPlanVersions(session, campaign.id))).toEqual(
        [],
      );
    });
  });

  describe("jobs", () => {
    it("queues an attempt with the counters the worker has not moved yet", async () => {
      const job = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Job Round Trip ${runId}`);
        const queued = await enqueueJob(session, jobFixture(campaign.id, `${runId}:discover:1`));
        createdJobs.push(queued.id);
        return queued;
      });

      expect(job.status).toBe("queued");
      expect(job.attempt).toBe(1);
      expect(job.processed).toBe(0);
      expect(job.total).toBeNull();
      expect(job.message).toBe("");
      expect(job.startedAt).toBeNull();
      expect(job.finishedAt).toBeNull();
      expect(job.queuedAt).toBeInstanceOf(Date);

      const readBack = await withTenantSession(handle, scopeT(), (session) => findJob(session, job.id));
      expect(readBack).toEqual(job);
    });

    it("refuses a replayed message at the same attempt and accepts a real retry", async () => {
      const key = `${runId}:replay`;
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Replayed Job ${runId}`);
        const first = await enqueueJob(session, jobFixture(campaign.id, key));
        createdJobs.push(first.id);
        await enqueueJob(session, jobFixture(campaign.id, key));
      }, "duplicate_job_attempt", "idempotencyKey");

      const second = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Retried Job ${runId}`);
        const first = await enqueueJob(session, jobFixture(campaign.id, `${runId}:retry`, { attempt: 1 }));
        createdJobs.push(first.id);
        const again = await enqueueJob(session, jobFixture(campaign.id, `${runId}:retry`, { attempt: 2 }));
        createdJobs.push(again.id);
        const latest = await findJobByIdempotencyKey(session, {
          campaignId: campaign.id,
          idempotencyKey: `${runId}:retry`,
        });
        return { again, latest };
      });
      expect(second.again.attempt).toBe(2);
      expect(second.latest?.id).toBe(second.again.id);
    });

    it("refuses an attempt number below one", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Attempt Zero ${runId}`);
        await enqueueJob(session, jobFixture(campaign.id, `${runId}:zero`, { attempt: 0 }));
      }, "attempt_not_positive", "attempt");
    });

    it("moves a job from queued to running to finished and keeps the order of its timestamps", async () => {
      const startedAt = at(1);
      const finishedAt = at(30);
      const finished = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Job Lifecycle ${runId}`);
        const queued = await enqueueJob(session, jobFixture(campaign.id, `${runId}:lifecycle`, { total: 40 }));
        createdJobs.push(queued.id);

        // A job that was never started cannot finish: the guard is `status = 'queued'` on the update.
        const skipped = await finishJob(session, {
          jobId: queued.id,
          status: "succeeded",
          finishedAt,
        });
        expect(skipped).toBeUndefined();

        const running = await startJob(session, {
          jobId: queued.id,
          startedAt,
          message: "crawling candidate sites",
        });
        expect(running?.status).toBe("running");

        return finishJob(session, {
          jobId: queued.id,
          status: "succeeded",
          finishedAt,
          processed: 40,
        });
      });

      expect(finished?.status).toBe("succeeded");
      expect(finished?.processed).toBe(40);
      expect(finished?.total).toBe(40);
      expect(finished?.message).toBe("crawling candidate sites");
      expect(finished?.startedAt?.toISOString()).toBe(startedAt.toISOString());
      expect(finished?.finishedAt?.toISOString()).toBe(finishedAt.toISOString());
    });

    it("accepts a worker whose clock is a few seconds behind the queue", async () => {
      // The API stamps `queued_at`, a worker stamps `started_at`, and on a real deployment those are
      // different machines. A few seconds of drift is not a contradiction, so it is not refused.
      const started = await withTenantSession(handle, scopeT(), async (session) => {
        const campaign = await newCampaign(session, `Skewed Worker ${runId}`);
        const queued = await enqueueJob(session, jobFixture(campaign.id, `${runId}:skew`));
        createdJobs.push(queued.id);
        return startJob(session, { jobId: queued.id, startedAt: at(-20) });
      });
      expect(started?.status).toBe("running");
    });

    it("refuses a job that started an hour before it was queued", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Time Traveller ${runId}`);
        const queued = await enqueueJob(session, jobFixture(campaign.id, `${runId}:traveller`));
        createdJobs.push(queued.id);
        await startJob(session, { jobId: queued.id, startedAt: at(-3600) });
      }, "started_before_queued", "startedAt");
    });

    it("refuses progress beyond what the stage knew about", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Impossible Progress ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:progress`, { total: 10 }));
        createdJobs.push(job.id);
        await startJob(session, { jobId: job.id, startedAt: at(1) });
        await finishJob(session, {
          jobId: job.id,
          status: "succeeded",
          finishedAt: at(30),
          processed: 11,
        });
      }, "progress_exceeds_total", "processed");
    });

    it("refuses a failure that does not say what failed", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Silent Failure ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:silent`));
        createdJobs.push(job.id);
        await startJob(session, { jobId: job.id, startedAt: at(1) });
        await finishJob(session, {
          jobId: job.id,
          status: "failed",
          finishedAt: at(300),
        });
      }, "failure_unexplained", "error");
    });

    it("refuses a partial result that does not say what is missing", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Silent Partial ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:partial`));
        createdJobs.push(job.id);
        await startJob(session, { jobId: job.id, startedAt: at(1) });
        await finishJob(session, {
          jobId: job.id,
          status: "partial",
          finishedAt: at(300),
          processed: 4,
        });
      }, "failure_unexplained", "error");
    });

    it("refuses a succeeded job with no finish time", async () => {
      await refusalFrom(async (session) => {
        const campaign = await newCampaign(session, `Unfinished Success ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:nofinish`));
        createdJobs.push(job.id);
        await startJob(session, { jobId: job.id, startedAt: at(1) });
        await session.execute("update research_job set status = 'succeeded' where id = $1", [job.id]);
      }, "job_state_time_mismatch", "finishedAt");
    });

    it("refuses a job attached to a campaign the workspace does not own", async () => {
      const foreignCampaign = await withTenantSession(handle, scopeU(), (session) =>
        newCampaign(session, `Foreign Campaign ${runId}`),
      );
      await refusalFrom(async (session) => {
        await enqueueJob(session, jobFixture(foreignCampaign.id, `${runId}:foreign`));
      }, "campaign_missing", "campaignId");
    });
  });

  describe("what was actually searched", () => {
    it("records an executed query with its result count", async () => {
      const run = await withTenantSession(handle, scopeT(), async (session) => {
        const { campaign } = await approvedCampaign(session, `Run Round Trip ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:run`));
        createdJobs.push(job.id);
        const stored = await recordQueryRun(session, runFixture(campaign.id, job.id));
        createdRuns.push(stored.id);
        return stored;
      });

      expect(run.status).toBe("executed");
      expect(run.resultsCount).toBe(20);
      expect(run.reason).toBeNull();
      expect(run.attemptedAt.toISOString()).toBe("2026-12-21T10:00:00.000Z");

      const listed = await withTenantSession(handle, scopeT(), (session) =>
        listQueryRuns(session, run.campaignId),
      );
      expect(listed.map((row) => row.id)).toEqual([run.id]);
    });

    it("refuses a result count for a search that never happened", async () => {
      await refusalFrom(async (session) => {
        const { campaign } = await approvedCampaign(session, `Invented Count ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:invented`));
        createdJobs.push(job.id);
        await recordQueryRun(
          session,
          runFixture(campaign.id, job.id, { status: "refused", reason: "source disabled by policy" }),
        );
      }, "results_for_unexecuted_search", "resultsCount");
    });

    it("refuses an executed search that reports no count", async () => {
      await refusalFrom(async (session) => {
        const { campaign } = await approvedCampaign(session, `Countless Search ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:countless`));
        createdJobs.push(job.id);
        // Removed rather than set to undefined: the column's absence is the illegal shape.
        const { resultsCount, ...withoutCount } = runFixture(campaign.id, job.id);
        void resultsCount;
        await recordQueryRun(session, withoutCount);
      }, "missing_result_count", "resultsCount");
    });

    it("refuses a refusal without a reason", async () => {
      await refusalFrom(async (session) => {
        const { campaign } = await approvedCampaign(session, `Unexplained Refusal ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:unexplained`));
        createdJobs.push(job.id);
        const { resultsCount, ...refusedWithoutReason } = runFixture(campaign.id, job.id, {
          status: "refused",
        });
        void resultsCount;
        await recordQueryRun(session, refusedWithoutReason);
      }, "refusal_unexplained", "reason");
    });

    it("shows a blocked connector in coverage instead of dropping it from the report", async () => {
      const coverage = await withTenantSession(handle, scopeT(), async (session) => {
        const { campaign } = await approvedCampaign(session, `Coverage Report ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:coverage`));
        createdJobs.push(job.id);
        const executed = await recordQueryRun(session, runFixture(campaign.id, job.id, { resultsCount: 5 }));
        createdRuns.push(executed.id);
        // A refused search has no count to carry, which is the point: it found nothing because it ran
        // nowhere. The row still appears in coverage, which is what makes the gap visible.
        const { resultsCount, ...refusedFixture } = runFixture(campaign.id, job.id, {
          connectorId: "business-directories",
          queryText: "karachi agencies directory",
          status: "refused",
          reason: "robots rules forbid the listing page",
        });
        void resultsCount;
        const refused = await recordQueryRun(session, refusedFixture);
        createdRuns.push(refused.id);
        return sourceCoverage(session, campaign.id);
      });

      expect(coverage).toEqual([
        { connectorId: "brave-search", executed: 1, refused: 0, failed: 0, results: 5 },
        { connectorId: "business-directories", executed: 0, refused: 1, failed: 0, results: 0 },
      ]);
    });

    it("cannot be edited afterwards by the application role", async () => {
      const target = await withTenantSession(handle, scopeT(), async (session) => {
        const { campaign } = await approvedCampaign(session, `Immutable Run ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:immutable`));
        createdJobs.push(job.id);
        const run = await recordQueryRun(session, runFixture(campaign.id, job.id));
        createdRuns.push(run.id);
        return run;
      });

      const caught = await withTenantSession(handle, scopeT(), (session) =>
        session.execute("update source_query_run set results_count = 999999 where id = $1", [target.id]),
      ).then(
        () => undefined,
        (error: unknown) => classifyDatabaseError(error),
      );
      if (!(caught instanceof DatabaseConstraintError)) {
        throw new Error(`expected the write to be refused, got ${String(caught)}`);
      }
      expect(caught.reason).toBe("write_refused_by_security_rules");
      // No edit landed, and the original count is what a later report will read.
      expect((await listQueryRunsInOwner(target.campaignId))[0]?.resultsCount).toBe(20);
    });

    it("is invisible to another tenant", async () => {
      const run = await withTenantSession(handle, scopeT(), async (session) => {
        const { campaign } = await approvedCampaign(session, `Private Runs ${runId}`);
        const job = await enqueueJob(session, jobFixture(campaign.id, `${runId}:private`));
        createdJobs.push(job.id);
        const stored = await recordQueryRun(session, runFixture(campaign.id, job.id));
        createdRuns.push(stored.id);
        return stored;
      });

      const fromOther = await withTenantSession(handle, scopeU(), (session) =>
        listQueryRuns(session, run.campaignId),
      );
      expect(fromOther).toEqual([]);
      const coverageFromOther = await withTenantSession(handle, scopeU(), (session) =>
        sourceCoverage(session, run.campaignId),
      );
      expect(coverageFromOther).toEqual([]);
    });
  });

  describe("the new tables keep their guarantees", () => {
    it("names every check constraint the four new tables declare", async () => {
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ('research_campaign', 'research_plan_version', 'research_job', 'source_query_run')
            and c.contype = 'c'
          order by c.conname`,
      );
      expect(rows.length).toBeGreaterThan(30);
      for (const row of rows) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.conname);
    });

    it("subjects each new table to row-level security", async () => {
      const { rows } = await handle.pool.query<{ relname: string; relrowsecurity: boolean; policies: string }>(
        `select t.relname, t.relrowsecurity,
                coalesce(string_agg(p.policyname, ',' order by p.policyname), '') as policies
           from pg_class t
           left join pg_policies p on p.tablename = t.relname
          where t.relkind = 'r'
            and t.relname in ('research_campaign', 'research_plan_version', 'research_job', 'source_query_run')
          group by t.relname, t.relrowsecurity
          order by t.relname`,
      );
      // Named rather than counted: `source_query_run` deliberately has no update or delete policy, and a
      // test that only checked for "some policy" would not notice if one were added back.
      expect(rows.map((row) => [row.relname, row.relrowsecurity, row.policies])).toEqual([
        ["research_campaign", true, "research_campaign_in_scope"],
        ["research_job", true, "research_job_in_scope"],
        ["research_plan_version", true, "research_plan_version_in_scope"],
        [
          "source_query_run",
          true,
          "source_query_run_insert_in_scope,source_query_run_read_in_scope",
        ],
      ]);
    });

    it("grants the application role no way to rewrite or delete a query run", async () => {
      const { rows } = await handle.pool.query<{ can_update: boolean; can_delete: boolean }>(
        `select has_table_privilege('scalevia_app', 'source_query_run', 'update') as can_update,
                has_table_privilege('scalevia_app', 'source_query_run', 'delete') as can_delete`,
      );
      expect(rows[0]).toEqual({ can_update: false, can_delete: false });

      // The campaign and job rows do move, so their absence of privilege would be a deployment fault.
      const { rows: mutable } = await handle.pool.query<{ can_update: boolean }>(
        `select has_table_privilege('scalevia_app', 'research_job', 'update') as can_update`,
      );
      expect(mutable[0]?.can_update).toBe(true);
    });

    it("rejects a campaign row filed in another tenant's workspace at the policy", async () => {
      const before = await countIn("research_campaign", tenants.wsU);
      const caught = await withTenantSession(handle, scopeT(), (session) =>
        session.execute(
          `insert into research_campaign
             (organization_id, workspace_id, name, requested_count, budget_currency, budget_cap_minor_units)
           values ($1,$2,$3,10,'USD',1000)`,
          [tenants.orgU, tenants.wsU, `Cross Tenant Insert ${runId}`],
        ),
      ).then(
        () => undefined,
        (error: unknown) => classifyDatabaseError(error),
      );
      expect(caught).toBeInstanceOf(DatabaseConstraintError);
      expect((caught as DatabaseConstraintError).reason).toBe("write_refused_by_security_rules");
      expect(await countIn("research_campaign", tenants.wsU)).toBe(before);
    });
  });
});

/** Reads a run back through the owning connection, where the application role's grants do not apply. */
const listQueryRunsInOwner = async (campaignId: CampaignId): Promise<readonly { resultsCount: number | null }[]> => {
  const { rows } = await handle.pool.query<{ results_count: number | null }>(
    "select results_count from source_query_run where campaign_id = $1",
    [campaignId],
  );
  return rows.map((row) => ({ resultsCount: row.results_count }));
};
