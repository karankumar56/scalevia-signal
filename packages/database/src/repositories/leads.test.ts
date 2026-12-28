import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asCompanyId,
  asLeadId,
  asOrganizationId,
  asWorkspaceId,
  type CampaignId,
  type CompanyId,
  type EvidenceId,
  type JobId,
  type LeadId,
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
  createCampaign,
  createLead,
  deleteLead,
  enqueueJob,
  findCurrentLeadScore,
  findLead,
  LeadStatusTransitionError,
  listLeadScoreVersions,
  listLeads,
  moveLeadStatus,
  recordCompany,
  recordEvidence,
  recordLeadScore,
  type LeadRecord,
  type NewCompany,
  type NewLead,
  type NewLeadScore,
} from "./index";

/**
 * The lead table and its scoring history, against the real database.
 *
 * These rows are the product's answer to "why is this company at the top of my list", so the rules here
 * are the ones a user would notice if they were missing: a lead has to say where it came from, a status
 * has to be reachable from the previous one, a decision has to say who made it and why, and a score has
 * to arrive with the explanation attached. Each is asserted as a PostgreSQL refusal rather than as a
 * convention in a document — including for the shapes the TypeScript cannot express, which are written
 * with raw SQL on purpose.
 */
loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase(
  "leads",
  "the provenance, status-debt, deduplication and explain-the-score rules of the lead and scoring tables",
);

const runId = randomUUID().slice(0, 8);
let handle: Database;

/** Offsets from the run, so a timestamp never orders itself before its own creation. See execution.test.ts. */
const at = (offsetSeconds: number): Date => new Date(Date.now() + offsetSeconds * 1000);

const tenants = { orgL: "", wsL: "", orgM: "", wsM: "" };
const author = { userId: "" };
const createdJobs: JobId[] = [];
const createdCampaigns: CampaignId[] = [];
const createdCompanies: CompanyId[] = [];
const createdEvidence: EvidenceId[] = [];

const scopeL = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgL),
  workspaceId: asWorkspaceId(tenants.wsL),
});
const scopeM = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgM),
  workspaceId: asWorkspaceId(tenants.wsM),
});

const companyFixture = (displayName: string): NewCompany => ({
  displayName,
  normalizedName: displayName.toLowerCase(),
  domain: { status: "unknown" },
});

/** A company in the session's workspace, which is what a lead's `entity_id` has to be. */
const newCompany = async (session: TenantSession, tag: string): Promise<CompanyId> => {
  const stored = await recordCompany(session, companyFixture(`${tag} ${runId}`));
  createdCompanies.push(stored.id);
  return stored.id;
};

const newEvidence = async (session: TenantSession, url: string): Promise<EvidenceId> => {
  const stored = await recordEvidence(session, {
    url,
    domain: "leads-fixture.example.test",
    sourceName: "Lead fixture",
    sourceKind: "crawl",
    retrievedAt: new Date("2026-12-20T09:00:00.000Z"),
    excerpt: "The company lists a Karachi office and a team of twelve on its about page.",
    fieldName: "company_size",
    dataStatus: "confirmed",
    confidenceBps: 9000,
  });
  createdEvidence.push(stored.id);
  return stored.id;
};

/** A campaign with a queued job, which is the pair a researched lead traces itself to. */
const newTrace = async (
  session: TenantSession,
  tag: string,
): Promise<{ campaignId: CampaignId; jobId: JobId }> => {
  const campaign = await createCampaign(session, {
    name: `${tag} ${runId}`,
    requestedCount: 10,
    budgetCurrency: "USD",
    budgetCapMinorUnits: 5000,
  });
  createdCampaigns.push(campaign.id);
  const job = await enqueueJob(session, {
    campaignId: campaign.id,
    stage: "discover",
    idempotencyKey: `${runId}:${tag}`,
  });
  createdJobs.push(job.id);
  return { campaignId: campaign.id, jobId: job.id };
};

/**
 * A lead in `discovered`, added by hand.
 *
 * Manual rather than researched because only `manual` and `import` can exist without a campaign, which
 * keeps the tests about one rule at a time. `origin: "research"` cases build their own trace.
 */
const newLead = async (
  session: TenantSession,
  tag: string,
  extra: Partial<NewLead> = {},
): Promise<LeadRecord> =>
  createLead(session, {
    entityId: await newCompany(session, tag),
    origin: "manual",
    addedByUserId: author.userId,
    ...extra,
  });

/** A complete, explainable score. Each test overrides the one field it is about. */
const scoreFixture = (leadId: LeadId, extra: Partial<NewLeadScore> = {}): NewLeadScore => ({
  leadId,
  algorithmVersion: "gap-weighted-v1",
  weights: { icpFit: 3500, evidenceConfidence: 2500, opportunity: 2000, contactability: 2000 },
  // 73.5 points, so the stored display integer proves the rounding agrees with the database's own.
  valueTenths: 735,
  coverageBps: 9000,
  minCoverageBps: 5000,
  threshold: 60,
  dimensions: { icp_fit: 800, evidence_confidence: 700, opportunity: 600, contactability: null },
  reasons: [
    {
      factor: "ICP fit",
      contributionTenths: 280,
      detail: "Agency in Karachi under 50 staff, which is the profile the campaign asked for.",
      dimension: "icp_fit",
    },
    {
      factor: "contactability",
      contributionTenths: 0,
      detail: "No contact route was found, so this dimension stayed unknown rather than scoring zero.",
      dimension: "contactability",
    },
  ],
  ...extra,
});

/**
 * A lead that has actually been contacted, built the way the machine allows.
 *
 * Four statements, so the tests that need a contacted row do not each have to know the path — and the
 * contact is stamped `now()` rather than in the past, because `lead_contacted_after_creation` refuses a
 * contact that predates the lead by more than the clock-skew allowance.
 */
const contactedLead = async (session: TenantSession, tag: string): Promise<LeadRecord> => {
  const lead = await newLead(session, tag);
  const researched = await moveLeadStatus(session, { leadId: lead.id, to: "researching" });
  if (researched === undefined) throw new Error("the lead vanished during the test");
  await recordLeadScore(session, scoreFixture(lead.id));
  await moveLeadStatus(session, { leadId: lead.id, to: "qualified" });
  const contacted = await moveLeadStatus(session, { leadId: lead.id, to: "contacted", at: at(0) });
  if (contacted === undefined) throw new Error("the lead vanished during the test");
  return contacted;
};

/**
 * Runs one body and returns the refusal it raised.
 *
 * One violation at a time, so the reported reason means what the test says it means. Statements here
 * include raw SQL that never passes through a repository, which is how a caller outside this package
 * sees a rejection: classification happens in this helper, not inside the write path.
 */
const refusalFrom = async (
  body: (session: TenantSession) => Promise<unknown>,
  reason: string,
  field?: string,
  scope: TenantScope = scopeL(),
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

/** The same, for a refusal that is this package's own error rather than the database's. */
const rejectionFrom = async (
  body: (session: TenantSession) => Promise<unknown>,
  scope: TenantScope = scopeL(),
): Promise<unknown> =>
  withTenantSession(handle, scope, body).then(
    () => undefined,
    (error: unknown) => error,
  );

/**
 * A score version written with raw SQL, for the shapes `recordLeadScore` refuses to produce.
 *
 * The three child-list rules (a dimension twice, a reason position twice, a blank explanation) cannot be
 * reached through the repository at all, so they are reached the way a future bug would: straight at the
 * table. The defaults satisfy every constraint, so a test that names one reason violated exactly one.
 */
const rawVersion = async (
  session: TenantSession,
  leadId: LeadId,
  over: Partial<{
    algorithm: string;
    icpFit: number;
    evidenceConfidence: number;
    opportunity: number;
    contactability: number;
    value: number | null;
    display: number | null;
    coverage: number;
    minCoverage: number;
    threshold: number;
    met: boolean | null;
    notRankable: string | null;
  }> = {},
): Promise<string> => {
  const values = {
    algorithm: "raw-v1",
    icpFit: 3500,
    evidenceConfidence: 2500,
    opportunity: 2000,
    contactability: 2000,
    value: 800,
    display: 80,
    coverage: 9000,
    minCoverage: 5000,
    threshold: 60,
    met: true,
    notRankable: null,
    ...over,
  };
  const rows = await session.query<{ id: string }>(
    `insert into lead_score_version
       (organization_id, workspace_id, lead_id, algorithm_version, weight_icp_fit_bps,
        weight_evidence_confidence_bps, weight_opportunity_bps, weight_contactability_bps,
        value_tenths, display_value, coverage_bps, min_coverage_bps, threshold, threshold_met,
        not_rankable_reason)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     returning id`,
    [
      session.scope.organizationId,
      session.scope.workspaceId,
      leadId,
      values.algorithm,
      values.icpFit,
      values.evidenceConfidence,
      values.opportunity,
      values.contactability,
      values.value,
      values.display,
      values.coverage,
      values.minCoverage,
      values.threshold,
      values.met,
      values.notRankable,
    ],
  );
  const inserted = rows[0];
  if (inserted === undefined) throw new Error("lead_score_version returned no row");
  return inserted.id;
};

const rawDimension = async (
  session: TenantSession,
  versionId: string,
  dimension = "icp_fit",
  valueTenths: number | null = 700,
): Promise<void> => {
  await session.execute(
    `insert into lead_score_dimension
       (organization_id, workspace_id, score_version_id, dimension, value_tenths)
     values ($1,$2,$3,$4,$5)`,
    [session.scope.organizationId, session.scope.workspaceId, versionId, dimension, valueTenths],
  );
};

const rawReason = async (
  session: TenantSession,
  versionId: string,
  over: Partial<{
    dimension: string | null;
    factor: string;
    contribution: number;
    detail: string;
    evidenceId: string | null;
    position: number;
  }> = {},
): Promise<void> => {
  const values = {
    dimension: "icp_fit",
    factor: "icp fit",
    contribution: 280,
    detail: "Agency under 50 staff in the target city.",
    evidenceId: null,
    position: 0,
    ...over,
  };
  await session.execute(
    `insert into lead_score_reason
       (organization_id, workspace_id, score_version_id, dimension, factor, contribution_tenths,
        detail, evidence_id, position)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      session.scope.organizationId,
      session.scope.workspaceId,
      versionId,
      values.dimension,
      values.factor,
      values.contribution,
      values.detail,
      values.evidenceId,
      values.position,
    ],
  );
};

/** Reads a scoring row through the owning connection, where the application role's grants do not apply. */
const ownerScoreRow = async (versionId: string): Promise<{ display: number | null } | undefined> => {
  const { rows } = await handle.pool.query<{ display_value: number | null }>(
    "select display_value from lead_score_version where id = $1",
    [versionId],
  );
  const row = rows[0];
  return row === undefined ? undefined : { display: row.display_value };
};

// Twenty seconds rather than Vitest's default five. Everything here is a real statement against a
// Postgres on the other side of the world, and the fixture a single test needs is several statements.
/** Counts leads across both tenants' workspaces, from the owner connection where policies do not apply. */
const countLeads = async (workspaceId: string): Promise<number> => {
  const { rows } = await handle.pool.query<{ total: string }>(
    "select count(*)::text as total from lead where workspace_id = $1",
    [workspaceId],
  );
  return Number(rows[0]?.total ?? "0");
};

describe.skipIf(!enabled)("leads and their scores on the real database", { timeout: 20_000 }, () => {
  beforeAll(async () => {
    handle = createDatabase();
    await applyMigrations(handle);

    tenants.orgL = randomUUID();
    tenants.wsL = randomUUID();
    tenants.orgM = randomUUID();
    tenants.wsM = randomUUID();
    author.userId = randomUUID();

    await handle.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3), ($4,$5,$6)",
      [
        tenants.orgL, `Lead Test L ${runId}`, `lead-l-${runId}`,
        tenants.orgM, `Lead Test M ${runId}`, `lead-m-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into workspace (id, organization_id, name, slug) values ($1,$2,$3,$4), ($5,$6,$7,$8)",
      [
        tenants.wsL, tenants.orgL, `Workspace L ${runId}`, `workspace-l-${runId}`,
        tenants.wsM, tenants.orgM, `Workspace M ${runId}`, `workspace-m-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into app_user (id, identity_subject, email) values ($1,$2,$3)",
      [author.userId, `lead-author-${runId}`, `lead-author-${runId}@example.test`],
    );
  });

  afterAll(async () => {
    if (handle === undefined) return;
    const client = await handle.pool.connect();
    try {
      await client.query("begin");
      // Leads first: their score history cascades, and both reference companies and evidence that
      // restrict. Deleting the leads is what makes the rest of this order legal. By workspace rather
      // than by tracked id, because a test that dies halfway through never gets to record its row.
      await client.query("delete from lead where workspace_id = any($1::uuid[])", [
        [tenants.wsL, tenants.wsM],
      ]);
      await client.query("delete from research_job where id = any($1::uuid[])", [createdJobs]);
      await client.query("delete from research_campaign where id = any($1::uuid[])", [createdCampaigns]);
      await client.query("delete from evidence_record where id = any($1::uuid[])", [createdEvidence]);
      await client.query("delete from business_entity where id = any($1::uuid[])", [createdCompanies]);
      await client.query("delete from app_user where id = $1", [author.userId]);
      await client.query("delete from workspace where id = any($1::uuid[])", [[tenants.wsL, tenants.wsM]]);
      await client.query("delete from organization where id = any($1::uuid[])", [[tenants.orgL, tenants.orgM]]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(handle);
    }
  });

  describe("where a lead came from", () => {
    it("stores a manual lead with the defaults the schema promises", async () => {
      const written = await withTenantSession(handle, scopeL(), (session) =>
        newLead(session, `Defaults ${runId}`),
      );

      expect(written.status).toBe("discovered");
      expect(written.origin).toBe("manual");
      expect(written.campaignId).toBeNull();
      expect(written.createdByJobId).toBeNull();
      expect(written.scoreVersionId).toBeNull();
      expect(written.duplicateOfLeadId).toBeNull();
      expect(written.decidedAt).toBeNull();
      expect(written.firstContactedAt).toBeNull();
      expect(written.convertedAt).toBeNull();
      expect(written.createdAt).toBeInstanceOf(Date);

      const readBack = await withTenantSession(handle, scopeL(), (session) =>
        findLead(session, written.id),
      );
      expect(readBack).toEqual(written);
    });

    it("files the row under the session's tenant, not under anything the caller chose", async () => {
      const written = await withTenantSession(handle, scopeL(), (session) =>
        newLead(session, `Scoped ${runId}`),
      );
      const { rows } = await handle.pool.query<{ organization_id: string; workspace_id: string }>(
        "select organization_id, workspace_id from lead where id = $1",
        [written.id],
      );
      expect(rows[0]).toEqual({ organization_id: tenants.orgL, workspace_id: tenants.wsL });
    });

    it("refuses a researched lead that does not say which campaign it came from", async () => {
      await refusalFrom(async (session) => {
        const entityId = await newCompany(session, `No Campaign`);
        return createLead(session, { entityId, origin: "research" });
      }, "research_lead_without_campaign", "campaignId");
    });

    it("refuses a researched lead that names a campaign but not the job that searched", async () => {
      await refusalFrom(async (session) => {
        const { campaignId } = await newTrace(session, `No Job`);
        return createLead(session, {
          entityId: await newCompany(session, `No Job Lead`),
          origin: "research",
          campaignId,
        });
      }, "research_lead_untraced", "createdByJobId");
    });

    it("stores a researched lead that names both, which is what the audit question needs", async () => {
      const written = await withTenantSession(handle, scopeL(), async (session) => {
        const { campaignId, jobId } = await newTrace(session, `Traced`);
        return createLead(session, {
          entityId: await newCompany(session, `Traced Lead`),
          origin: "research",
          campaignId,
          createdByJobId: jobId,
        });
      });

      expect(written.origin).toBe("research");
      expect(written.campaignId).not.toBeNull();
      expect(written.createdByJobId).not.toBeNull();
    });

    it("refuses a hand-added lead with nobody attached to it", async () => {
      await refusalFrom(async (session) => {
        const entityId = await newCompany(session, `Unauthored`);
        return createLead(session, { entityId, origin: "manual" });
      }, "manual_lead_author_missing", "addedByUserId");
    });

    it("refuses a lead for a company the workspace does not have", async () => {
      const foreign = await withTenantSession(handle, scopeM(), (session) =>
        newCompany(session, `Foreign Company ${runId}`),
      );
      await refusalFrom(
        (session) =>
          createLead(session, {
            entityId: foreign,
            origin: "manual",
            addedByUserId: author.userId,
          }),
        "company_missing",
        "entityId",
      );
    });

    it("refuses a lead filed against another tenant's campaign", async () => {
      const other = await withTenantSession(handle, scopeM(), (session) =>
        newTrace(session, `Other Tenant`),
      );
      await refusalFrom(async (session) => {
        const { jobId } = await newTrace(session, `Own Job`);
        return createLead(session, {
          entityId: await newCompany(session, `Cross Campaign`),
          origin: "research",
          campaignId: other.campaignId,
          createdByJobId: jobId,
        });
      }, "campaign_missing", "campaignId");
    });

    it("refuses a lead authored by a user who does not exist", async () => {
      await refusalFrom(async (session) => {
        const entityId = await newCompany(session, `Ghost Author`);
        return createLead(session, { entityId, origin: "import", addedByUserId: randomUUID() });
      }, "lead_author_missing", "addedByUserId");
    });
  });

  describe("one lead per company", () => {
    it("refuses the same company twice inside one campaign", async () => {
      await refusalFrom(async (session) => {
        const { campaignId, jobId } = await newTrace(session, `Dup Campaign`);
        const entityId = await newCompany(session, `Twice`);
        // The first row is not captured: this test only needs it to exist when the second one collides.
        await createLead(session, {
          entityId,
          origin: "research",
          campaignId,
          createdByJobId: jobId,
        });
        return createLead(session, {
          entityId,
          origin: "research",
          campaignId,
          createdByJobId: jobId,
        });
      }, "duplicate_lead_in_campaign", "entityId");
    });

    it("refuses the same company twice with no campaign at all", async () => {
      await refusalFrom(async (session) => {
        const entityId = await newCompany(session, `Twice Unassigned`);
        await newLead(session, `Unassigned One`, { entityId });
        return createLead(session, {
          entityId,
          origin: "manual",
          addedByUserId: author.userId,
        });
      }, "duplicate_lead_in_workspace", "entityId");
    });

    it("allows one company in two campaigns, because those are two different claims to keep", async () => {
      const written = await withTenantSession(handle, scopeL(), async (session) => {
        const first = await newTrace(session, `Campaign A`);
        const second = await newTrace(session, `Campaign B`);
        const entityId = await newCompany(session, `Shared Company`);
        const a = await createLead(session, {
          entityId,
          origin: "research",
          campaignId: first.campaignId,
          createdByJobId: first.jobId,
        });
        const b = await createLead(session, {
          entityId,
          origin: "research",
          campaignId: second.campaignId,
          createdByJobId: second.jobId,
        });
        return [a, b];
      });

      expect(written[0]?.id).not.toBe(written[1]?.id);
      expect(written[0]?.entityId).toBe(written[1]?.entityId);
    });
  });

  describe("moving a lead through its statuses", () => {
    it("refuses a status the machine cannot reach, and says what was available", async () => {
      const leadId = await withTenantSession(handle, scopeL(), async (session) => {
        const stored = await newLead(session, `Skip To Contact`);
        return stored.id;
      });

      const caught = await rejectionFrom((session) =>
        moveLeadStatus(session, { leadId, to: "contacted", decidedByUserId: author.userId }),
      );
      if (!(caught instanceof LeadStatusTransitionError)) {
        throw new Error(`expected the machine to refuse, got ${String(caught)}`);
      }
      expect(caught.from).toBe("discovered");
      expect(caught.to).toBe("contacted");
      expect(caught.allowed).toEqual(["researching", "duplicate", "disqualified"]);

      // The refusal left the row alone, which is the part a caught error would hide.
      const unchanged = await withTenantSession(handle, scopeL(), (session) => findLead(session, leadId));
      expect(unchanged?.status).toBe("discovered");
    });

    it("walks the whole path and stamps each stage as it goes", async () => {
      const final = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Full Path`);
        const researching = await moveLeadStatus(session, { leadId: lead.id, to: "researching" });
        expect(researching?.status).toBe("researching");
        await recordLeadScore(session, scoreFixture(lead.id));
        const qualified = await moveLeadStatus(session, { leadId: lead.id, to: "qualified" });
        expect(qualified?.scoreVersionId).not.toBeNull();
        const contacted = await moveLeadStatus(session, {
          leadId: lead.id,
          to: "contacted",
          at: at(0),
        });
        expect(contacted?.firstContactedAt).toBeInstanceOf(Date);
        return moveLeadStatus(session, { leadId: lead.id, to: "converted", at: at(5) });
      });

      expect(final?.status).toBe("converted");
      const contactedAt = final?.firstContactedAt instanceof Date ? final.firstContactedAt.getTime() : 0;
      const convertedAt = final?.convertedAt instanceof Date ? final.convertedAt.getTime() : 0;
      expect(contactedAt).toBeGreaterThan(0);
      expect(convertedAt).toBeGreaterThan(contactedAt);
      expect(final?.decidedAt).toBeNull();
    });

    it("refuses a ranked status for a lead that was never scored", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Unsourced Qualified`);
        await moveLeadStatus(session, { leadId: lead.id, to: "researching" });
        return moveLeadStatus(session, { leadId: lead.id, to: "qualified" });
      }, "ranked_lead_unscored", "status");
    });

    it("refuses a contacted lead that arrives without a time, whoever wrote the row", async () => {
      // `createLead` does not run the machine — an imported list may legitimately arrive already
      // researched — so the table is what stops a starting status that owes something it cannot show.
      await refusalFrom(async (session) => {
        const entityId = await newCompany(session, `Imported Contacted`);
        return createLead(session, {
          entityId,
          origin: "import",
          addedByUserId: author.userId,
          status: "contacted",
        });
      }, "contact_undated", "at");
    });

    it("refuses a disqualification that does not say why", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Silent No`);
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "disqualified",
          decidedByUserId: author.userId,
        });
      }, "disqualification_unexplained", "reason");
    });

    it("treats a reason of spaces as no reason at all", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Blank No`);
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "disqualified",
          reason: "   ",
          decidedByUserId: author.userId,
        });
      }, "disqualification_unexplained", "reason");
    });

    it("refuses a decision with neither a person nor a job behind it", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Anonymous No`);
        return moveLeadStatus(session, { leadId: lead.id, to: "disqualified", reason: "Out of scope." });
      }, "decision_unattributed", "decidedByUserId");
    });

    it("accepts a decision made by a worker, attributed to the job rather than to a person", async () => {
      const written = await withTenantSession(handle, scopeL(), async (session) => {
        const { campaignId, jobId } = await newTrace(session, `Worker Decision`);
        const lead = await createLead(session, {
          entityId: await newCompany(session, `Worker Lead`),
          origin: "research",
          campaignId,
          createdByJobId: jobId,
        });
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "disqualified",
          reason: "Sells to consumers, not businesses.",
          // Thirty seconds behind the API's clock. Every timestamp comparison in the schema allows a minute
          // of drift between two machines, and a worker reporting a decision it just made is that case.
          at: at(-30),
        });
      });

      expect(written?.status).toBe("disqualified");
      expect(written?.decidedByUserId).toBeNull();
      expect(written?.decidedAt).toBeInstanceOf(Date);
    });

    it("refuses a decision dated before the lead existed", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Time Traveller`);
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "disqualified",
          reason: "Wrong city.",
          decidedByUserId: author.userId,
          at: at(-7200),
        });
      }, "decided_before_created", "at");
    });

    it("refuses a conversion that predates the first contact", async () => {
      await refusalFrom(async (session) => {
        const lead = await contactedLead(session, `Converted Early`);
        return moveLeadStatus(session, { leadId: lead.id, to: "converted", at: at(-7200) });
      }, "converted_before_contact", "at");
    });

    it("refuses a duplicate that does not name the lead it duplicates", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Duplicate Lost`);
        // Attributed to a person on purpose: without it `lead_decision_attributed` breaks in the same
        // statement, and PostgreSQL reports whichever check it happens to evaluate first.
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "duplicate",
          decidedByUserId: author.userId,
        });
      }, "duplicate_without_survivor", "duplicateOfLeadId");
    });

    it("refuses a lead marked as the duplicate of itself", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Self Duplicate`);
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "duplicate",
          duplicateOfLeadId: lead.id,
          decidedByUserId: author.userId,
        });
      }, "duplicate_of_itself", "duplicateOfLeadId");
    });

    it("refuses a duplicate pointing at a lead in another workspace", async () => {
      const survivor = await withTenantSession(handle, scopeM(), (session) =>
        newLead(session, `Survivor Elsewhere ${runId}`),
      );
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Wrong Workspace Duplicate`);
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "duplicate",
          duplicateOfLeadId: survivor.id,
          decidedByUserId: author.userId,
        });
      }, "duplicate_survivor_missing", "duplicateOfLeadId");
    });

    it("keeps the decision reason inside its cap", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Long Reason`);
        return moveLeadStatus(session, {
          leadId: lead.id,
          to: "disqualified",
          reason: "n".repeat(4001),
          decidedByUserId: author.userId,
        });
      }, "value_too_long", "reason");
    });

    it("refuses a contacted lead whose contact time was removed underneath it", async () => {
      await refusalFrom(async (session) => {
        const lead = await contactedLead(session, `Contacted Then Erased`);
        return session.execute("update lead set first_contacted_at = null where id = $1", [lead.id]);
      }, "contact_undated", "at");
    });

    it("refuses a converted row written straight at the table without a contact", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Converted Directly`);
        await recordLeadScore(session, scoreFixture(lead.id));
        return session.execute(
          `update lead set status = 'converted', converted_at = now() where id = $1`,
          [lead.id],
        );
      }, "conversion_without_contact", "status");
    });

    it("reports a lead that is not there as absent rather than as a failure", async () => {
      const missing = await withTenantSession(handle, scopeL(), (session) =>
        findLead(session, asLeadId(randomUUID())),
      );
      expect(missing).toBeUndefined();

      const moved = await withTenantSession(handle, scopeL(), (session) =>
        moveLeadStatus(session, { leadId: asLeadId(randomUUID()), to: "researching" }),
      );
      expect(moved).toBeUndefined();

      const removed = await withTenantSession(handle, scopeL(), (session) =>
        deleteLead(session, asLeadId(randomUUID())),
      );
      expect(removed).toBe(false);
    });

    it("lists by status and hides another tenant's leads entirely", async () => {
      const mine = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Listed Researching`);
        const moved = await moveLeadStatus(session, { leadId: lead.id, to: "researching" });
        return moved;
      });
      const theirs = await withTenantSession(handle, scopeM(), (session) =>
        newLead(session, `Their Lead ${runId}`),
      );

      const visible = await withTenantSession(handle, scopeL(), (session) =>
        listLeads(session, { status: "researching" }),
      );
      expect(visible.map((lead) => lead.id)).toContain(mine?.id);
      expect(visible.map((lead) => lead.id)).not.toContain(theirs.id);

      // The other tenant sees its own rows and none of these, whatever else it holds.
      const fromThere = await withTenantSession(handle, scopeM(), (session) => listLeads(session));
      expect(fromThere.map((lead) => lead.id)).toContain(theirs.id);
      for (const lead of visible) expect(fromThere.map((row) => row.id)).not.toContain(lead.id);
    });
  });

  describe("a stored score and what it says about itself", () => {
    it("writes the version, the four dimensions and the reasons together", async () => {
      const stored = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Scored Once`);
        const evidenceId = await newEvidence(session, "https://scores.example.test/about");
        return recordLeadScore(session, {
          ...scoreFixture(lead.id),
          reasons: [
            {
              factor: "ICP fit",
              contributionTenths: 280,
              detail: "Agency in Karachi under 50 staff.",
              dimension: "icp_fit",
              evidenceId,
            },
          ],
        });
      });

      expect(stored.version.valueTenths).toBe(735);
      // 73.5 → 74, the same half-up rounding the column's own check demands.
      expect(stored.version.displayValue).toBe(74);
      expect(stored.version.thresholdMet).toBe(true);
      expect(stored.dimensions.map((row) => row.dimension)).toEqual([
        "icp_fit",
        "evidence_confidence",
        "opportunity",
        "contactability",
      ]);
      expect(stored.dimensions[3]?.valueTenths).toBeNull();
      expect(stored.reasons[0]?.evidenceId).not.toBeNull();
      expect(stored.reasons[0]?.position).toBe(0);

      const current = await withTenantSession(handle, scopeL(), (session) =>
        findCurrentLeadScore(session, stored.version.leadId),
      );
      expect(current?.version.id).toBe(stored.version.id);
      expect(current?.reasons).toEqual(stored.reasons);
    });

    it("keeps every score the lead has had and points at the newest", async () => {
      const leadId = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Scored Twice`);
        await recordLeadScore(session, scoreFixture(lead.id, { algorithmVersion: "gap-weighted-v1" }));
        return lead.id;
      });
      // A second session, so the two versions carry different `computed_at` values: inside one transaction
      // `now()` is fixed, and "newest first" would be decided by a random uuid instead.
      const second = await withTenantSession(handle, scopeL(), (session) =>
        recordLeadScore(
          session,
          scoreFixture(leadId, { algorithmVersion: "gap-weighted-v2", valueTenths: 610 }),
        ),
      );
      const listed = await withTenantSession(handle, scopeL(), async (session) => ({
        versions: await listLeadScoreVersions(session, leadId),
        lead: await findLead(session, leadId),
      }));

      expect(listed.versions.map((version) => version.algorithmVersion)).toEqual([
        "gap-weighted-v2",
        "gap-weighted-v1",
      ]);
      expect(listed.lead?.scoreVersionId).toBe(second.version.id);
      // The superseded version keeps its own number, which is what "we changed the weighting" has to show.
      expect(listed.versions[1]?.valueTenths).toBe(735);
    });

    it("refuses a weighting that does not add up to the config it came from", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Bad Weights`);
        return recordLeadScore(session, {
          ...scoreFixture(lead.id),
          weights: { icpFit: 2000, evidenceConfidence: 2000, opportunity: 2000, contactability: 2000 },
        });
      }, "score_weights_incomplete", "weights");
    });

    it("refuses a weighting so lopsided it cannot be a share", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Impossible Weights`);
        return recordLeadScore(session, {
          ...scoreFixture(lead.id),
          weights: { icpFit: 12000, evidenceConfidence: 2000, opportunity: -4000, contactability: 0 },
        });
      }, "score_weight_out_of_range", "weights");
    });

    it("refuses a number outside the scale it claims to be on", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Over a Hundred`);
        // 100.1 displays as 100, so only the range rule is broken here and the refusal names one thing.
        return recordLeadScore(session, scoreFixture(lead.id, { valueTenths: 1001 }));
      }, "score_value_out_of_range", "valueTenths");
    });

    it("refuses a score confident enough to rank on evidence that did not cover it", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Thin Coverage`);
        return recordLeadScore(
          session,
          scoreFixture(lead.id, { coverageBps: 3000, minCoverageBps: 5000 }),
        );
      }, "scored_below_coverage_floor", "valueTenths");
    });

    it("accepts thin coverage when the version says it could not rank", async () => {
      const stored = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Honestly Unranked`);
        return recordLeadScore(
          session,
          scoreFixture(lead.id, {
            valueTenths: null,
            coverageBps: 3000,
            minCoverageBps: 5000,
            notRankableReason: "Only one evidence record, covering 30% of the weighting.",
            reasons: [
              {
                factor: "insufficient_coverage",
                contributionTenths: 0,
                detail: "30% of the weighting was evidenced, below the required 50%.",
              },
            ],
          }),
        );
      });

      expect(stored.version.valueTenths).toBeNull();
      expect(stored.version.displayValue).toBeNull();
      expect(stored.version.thresholdMet).toBeNull();
      expect(stored.version.notRankableReason).toContain("30%");
    });

    it("refuses an unrankable version that does not say why", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Unranked Silence`);
        return recordLeadScore(
          session,
          scoreFixture(lead.id, { valueTenths: null, notRankableReason: "  " }),
        );
      }, "unranked_lead_unexplained", "notRankableReason");
    });

    it("refuses an algorithm version that is blank, which would make the history uncomparable", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Nameless Algorithm`);
        return recordLeadScore(session, scoreFixture(lead.id, { algorithmVersion: "  " }));
      }, "score_algorithm_blank", "algorithmVersion");
    });

    it("refuses a threshold that is not on the displayed scale", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Impossible Threshold`);
        return recordLeadScore(session, scoreFixture(lead.id, { threshold: 140 }));
      }, "score_threshold_out_of_range", "threshold");
    });

    it("refuses a score filed against a lead that does not exist", async () => {
      await refusalFrom((session) => recordLeadScore(session, scoreFixture(asLeadId(randomUUID()))), "lead_missing", "leadId");
    });

    it("refuses a version whose current pointer is pulled out from under it", async () => {
      const versionId = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Pinned Version`);
        const stored = await recordLeadScore(session, scoreFixture(lead.id));
        return stored.version.id;
      });

      // The application role cannot delete a version at all, so this is the owner path — the retention
      // job and the migration runner — where a pinned row has to refuse to leave.
      const caught = await handle.pool
        .query("delete from lead_score_version where id = $1", [versionId])
        .then(
          () => undefined,
          (error: unknown) => classifyDatabaseError(error),
        );
      expect(caught).toBeInstanceOf(DatabaseConstraintError);
      expect((caught as DatabaseConstraintError).reason).toBe("score_version_missing");
      expect((caught as DatabaseConstraintError).postgresCode).toBe("23503");
    });
  });

  describe("the rows that explain a score", () => {
    it("refuses the same dimension twice on one version", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Dimension Twice`);
        const version = await rawVersion(session, lead.id);
        await rawDimension(session, version, "icp_fit");
        return rawDimension(session, version, "icp_fit", 600);
      }, "duplicate_score_dimension", "dimensions");
    });

    it("refuses a dimension outside the scale", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Dimension Range`);
        const version = await rawVersion(session, lead.id);
        return rawDimension(session, version, "opportunity", 1001);
      }, "score_value_out_of_range", "dimensions");
    });

    it("refuses a reason line with no factor to name", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Factorless Reason`);
        const version = await rawVersion(session, lead.id);
        return rawReason(session, version, { factor: " " });
      }, "score_factor_blank", "reasons");
    });

    it("refuses a reason line that states nothing", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Empty Reason`);
        const version = await rawVersion(session, lead.id);
        return rawReason(session, version, { detail: "" });
      }, "score_detail_blank", "reasons");
    });

    it("refuses a contribution larger than the whole scale", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Huge Contribution`);
        const version = await rawVersion(session, lead.id);
        return rawReason(session, version, { contribution: 1001 });
      }, "score_contribution_out_of_range", "reasons");
    });

    it("refuses a negative position, which the ordering of the explanation depends on", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Negative Position`);
        const version = await rawVersion(session, lead.id);
        return rawReason(session, version, { position: -1 });
      }, "score_reason_position_negative", "reasons");
    });

    it("refuses two reasons claiming the same position", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Same Position`);
        const version = await rawVersion(session, lead.id);
        await rawReason(session, version, { factor: "first" });
        return rawReason(session, version, { factor: "second" });
      }, "duplicate_reason_position", "reasons");
    });

    it("refuses a reason citing evidence from another workspace", async () => {
      const foreignEvidence = await withTenantSession(handle, scopeM(), (session) =>
        newEvidence(session, "https://elsewhere.example.test/about"),
      );
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Borrowed Citation`);
        const version = await rawVersion(session, lead.id);
        return rawReason(session, version, { evidenceId: foreignEvidence });
      }, "evidence_from_another_workspace", "evidenceId");
    });

    it("refuses an explanation belonging to a version nobody wrote", async () => {
      await refusalFrom(async (session) => {
        const lead = await newLead(session, `Orphan Explanation`);
        return rawDimension(session, lead.id, "icp_fit");
      }, "score_version_missing", "scoreVersionId");
    });
  });

  describe("removing a lead", () => {
    it("takes its whole scoring history with it", async () => {
      const leadId = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Deleted Whole`);
        await recordLeadScore(session, scoreFixture(lead.id));
        await recordLeadScore(session, scoreFixture(lead.id, { valueTenths: 500 }));
        return lead.id;
      });
      const { rows: before } = await handle.pool.query<{ total: string }>(
        `select (select count(*) from lead_score_version where lead_id = $1) +
                (select count(*) from lead_score_dimension d
                   join lead_score_version v on v.id = d.score_version_id where v.lead_id = $1) +
                (select count(*) from lead_score_reason r
                   join lead_score_version v on v.id = r.score_version_id where v.lead_id = $1) as total`,
        [leadId],
      );
      expect(Number(before[0]?.total ?? "0")).toBeGreaterThan(0);

      const removed = await withTenantSession(handle, scopeL(), (session) => deleteLead(session, leadId));
      expect(removed).toBe(true);

      const { rows: after } = await handle.pool.query<{ leads: string; versions: string }>(
        `select (select count(*)::text from lead where id = $1) as leads,
                (select count(*)::text from lead_score_version where lead_id = $1) as versions`,
        [leadId],
      );
      expect(after[0]).toEqual({ leads: "0", versions: "0" });
    });

    it("refuses to take a company with it while a lead still needs that company", async () => {
      const entityId = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Company Kept`);
        return lead.entityId;
      });
      const caught = await handle.pool
        .query("delete from business_entity where id = $1", [entityId])
        .then(
          () => undefined,
          (error: unknown) => classifyDatabaseError(error),
        );
      expect(caught).toBeInstanceOf(DatabaseConstraintError);
      expect((caught as DatabaseConstraintError).reason).toBe("company_missing");
    });
  });

  describe("the new tables keep their guarantees", () => {
    it("names every check constraint the four new tables declare", async () => {
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ('lead', 'lead_score_version', 'lead_score_dimension', 'lead_score_reason')
            and c.contype = 'c'
            and c.conname not like '%_notnull'
          order by c.conname`,
      );
      expect(rows.length).toBeGreaterThan(30);
      for (const row of rows) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.conname);
    });

    it("names every foreign key and uniqueness rule the four new tables declare", async () => {
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ('lead', 'lead_score_version', 'lead_score_dimension', 'lead_score_reason')
            and c.contype in ('f', 'u')
            -- The composite pair keys are referenced, never violated by a write this layer makes.
            and c.conname not like '%_workspace_id_pair'
          order by c.conname`,
      );
      // Fifteen today, all of them foreign keys: the bound is a tripwire for the query, not a specification.
      expect(rows.length).toBeGreaterThan(12);
      for (const row of rows) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.conname);

      // The two partial indexes carry the deduplication rule and are reported by name on a collision,
      // so they belong in the tables even though PostgreSQL lists them as indexes rather than constraints.
      const { rows: indexed } = await handle.pool.query<{ indexname: string }>(
        `select i.indexname from pg_indexes i
           join pg_class t on t.relname = i.tablename
           join pg_index x on x.indexrelid = format('%I.%I', i.schemaname, i.indexname)::regclass
          where x.indisunique
            and t.relname in ('lead', 'lead_score_version', 'lead_score_dimension', 'lead_score_reason')
            and i.indexname not like '%_pkey'
            -- A table-level unique constraint gets an index of its own, and the pair keys are already
            -- accounted for by the constraint query above.
            and i.indexname not like '%_workspace_id_pair'
          order by i.indexname`,
      );
      expect(indexed.map((row) => row.indexname)).toEqual([
        "lead_entity_within_campaign",
        "lead_entity_without_campaign",
        "lead_score_dimension_once_per_version",
        "lead_score_reason_position_once",
      ]);
    });

    it("subjects each new table to row-level security with exactly these policies", async () => {
      const { rows } = await handle.pool.query<{ relname: string; relrowsecurity: boolean; policies: string }>(
        `select t.relname, t.relrowsecurity,
                coalesce(string_agg(p.policyname, ',' order by p.policyname), '') as policies
           from pg_class t
           left join pg_policies p on p.tablename = t.relname
          where t.relkind = 'r'
            and t.relname in ('lead', 'lead_score_version', 'lead_score_dimension', 'lead_score_reason')
          group by t.relname, t.relrowsecurity
          order by t.relname`,
      );
      expect(rows.map((row) => [row.relname, row.relrowsecurity, row.policies])).toEqual([
        ["lead", true, "lead_in_scope"],
        [
          "lead_score_dimension",
          true,
          "lead_score_dimension_insert_in_scope,lead_score_dimension_read_in_scope",
        ],
        [
          "lead_score_reason",
          true,
          "lead_score_reason_insert_in_scope,lead_score_reason_read_in_scope",
        ],
        [
          "lead_score_version",
          true,
          "lead_score_version_insert_in_scope,lead_score_version_read_in_scope",
        ],
      ]);
    });

    it("grants the application role no way to rewrite a stored score", async () => {
      const { rows } = await handle.pool.query<{ can_update: boolean; can_delete: boolean }>(
        `select has_table_privilege('scalevia_app', 'lead_score_version', 'update') as can_update,
                has_table_privilege('scalevia_app', 'lead_score_version', 'delete') as can_delete`,
      );
      expect(rows[0]).toEqual({ can_update: false, can_delete: false });

      // The lead itself moves, so an absent grant there would be a deployment fault.
      const { rows: mutable } = await handle.pool.query<{ can_update: boolean; can_delete: boolean }>(
        `select has_table_privilege('scalevia_app', 'lead', 'update') as can_update,
                has_table_privilege('scalevia_app', 'lead', 'delete') as can_delete`,
      );
      expect(mutable[0]).toEqual({ can_update: true, can_delete: true });
    });

    it("cannot be edited after it was told to a user", async () => {
      const versionId = await withTenantSession(handle, scopeL(), async (session) => {
        const lead = await newLead(session, `Immutable Score`);
        const stored = await recordLeadScore(session, scoreFixture(lead.id));
        return stored.version.id;
      });

      const caught = await withTenantSession(handle, scopeL(), (session) =>
        session.execute("update lead_score_version set display_value = 99 where id = $1", [versionId]),
      ).then(
        () => undefined,
        (error: unknown) => classifyDatabaseError(error),
      );
      expect(caught).toBeInstanceOf(DatabaseConstraintError);
      expect((caught as DatabaseConstraintError).reason).toBe("write_refused_by_security_rules");

      const deleted = await withTenantSession(handle, scopeL(), (session) =>
        session.execute("delete from lead_score_dimension where score_version_id = $1", [versionId]),
      ).then(
        () => undefined,
        (error: unknown) => classifyDatabaseError(error),
      );
      expect(deleted).toBeInstanceOf(DatabaseConstraintError);

      // Nothing landed: the number the user was shown is still the number stored.
      expect(await ownerScoreRow(versionId)).toEqual({ display: 74 });
    });

    it("rejects a lead filed in another tenant's workspace at the policy", async () => {
      const entityId = await withTenantSession(handle, scopeM(), (session) =>
        newCompany(session, `Policy Target ${runId}`),
      );
      const before = await countLeads(tenants.wsM);
      const caught = await withTenantSession(handle, scopeL(), (session) =>
        session.execute(
          `insert into lead (organization_id, workspace_id, entity_id, origin, status, added_by_user_id)
           values ($1,$2,$3,'manual','discovered',$4)`,
          [tenants.orgM, tenants.wsM, entityId, author.userId],
        ),
      ).then(
        () => undefined,
        (error: unknown) => classifyDatabaseError(error),
      );
      expect(caught).toBeInstanceOf(DatabaseConstraintError);
      expect((caught as DatabaseConstraintError).reason).toBe("write_refused_by_security_rules");
      expect(await countLeads(tenants.wsM)).toBe(before);
    });

    it("keeps a version written for another tenant's lead out of reach", async () => {
      const foreign = await withTenantSession(handle, scopeM(), async (session) => {
        const lead = await newLead(session, `Foreign Scored ${runId}`);
        const stored = await recordLeadScore(session, scoreFixture(lead.id));
        return stored.version.id;
      });
      const fromHere = await withTenantSession(handle, scopeL(), (session) =>
        session.query<{ id: string }>("select id from lead_score_version where id = $1", [foreign]),
      );
      expect(fromHere).toEqual([]);
    });
  });
});

/**
 * The compile-time half of two rules that have no row-level counterpart.
 *
 * A score with no written explanation, and a caller that picks its own workspace, are both refused by the
 * types rather than by PostgreSQL, so nothing in the live suite can notice them coming back. `tsc` fails on
 * an unused `@ts-expect-error`, which is what makes this block a test.
 */
const unrepresentable = (): void => {
  // @ts-expect-error a stored score arrives with at least one written reason
  const bare: NewLeadScore = scoreFixture(asLeadId(randomUUID()), { reasons: [] });
  const selfFiled: NewLead = {
    entityId: asCompanyId(randomUUID()),
    origin: "manual",
    // @ts-expect-error the tenant columns belong to the session, never to the caller
    workspaceId: tenants.wsL,
  };
  void [bare, selfFiled];
};
