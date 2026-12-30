import { randomUUID } from "node:crypto";
import { closeDatabase, createDatabase, type Database } from "@scalevia/database";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "@scalevia/database/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiApp } from "../bootstrap";
import { loadApiConfig, type ApiConfig } from "../config/api-config";
import { accessToken, testVerifier } from "../test-support";

/**
 * Campaign reads and the approval over real sockets, against the real database.
 *
 * The unit suites can show that `WorkspaceGuard` refuses a role and an archived board; they cannot show that an
 * approval which *passes* the guard writes what it claims to have written. Everything asserted here goes
 * through the whole chain and then checks the tables: the campaign's status, who the database recorded as the
 * approver, whether the plan version that was named is the one that got stamped, and whether the trail row
 * exists — including the cases where it must not, because the approval underneath it failed.
 *
 * The sentence these tests exist for is the one in the specification: a person may read a campaign and not
 * approve one. A viewer reading the same URL a manager reads, and a viewer refused on the same URL, is the whole
 * product promise about roles; the double-approval case below is the promise about money.
 */

loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase(
  "api-campaigns",
  "the campaign reads, the role refusal on approval, and the audit entry an approval owes",
);

const runId = randomUUID().slice(0, 8);
const REQUEST_PREFIX = `campaigns-${runId}`;

const config = (): ApiConfig =>
  loadApiConfig({
    NODE_ENV: "test",
    API_LOG_LEVEL: "silent",
    API_PORT: "0",
    API_HOST: "127.0.0.1",
  });

type Json = Record<string, unknown>;
type Envelope = {
  code: string;
  message: string;
  status: number;
  requestId: string;
  retryable: boolean;
  details?: { path: string; issue: string }[];
};

describe.skipIf(!enabled)("campaign routes over http", { timeout: 20_000 }, () => {
  let database: Database;
  let base = "";
  let stop: () => Promise<void>;

  const orgs = { a: randomUUID(), b: randomUUID() };
  const workspaces = { a1: randomUUID(), b1: randomUUID(), archived: randomUUID() };
  const users = { manager: randomUUID(), viewer: randomUUID(), stranger: randomUUID() };
  const subjects = { manager: randomUUID(), viewer: randomUUID(), stranger: randomUUID() };
  const campaigns = { draft: randomUUID(), approved: randomUUID(), inB1: randomUUID(), inArchived: randomUUID() };
  const plans = { draftV1: randomUUID(), draftV2: randomUUID(), approvedV1: randomUUID() };
  const emails = {
    manager: `camp-manager-${runId}@example.test`,
    viewer: `camp-viewer-${runId}@example.test`,
    stranger: `camp-stranger-${runId}@example.test`,
  };
  const tokens = { manager: "", viewer: "", stranger: "" };

  const call = async (
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    requestId?: string,
  ): Promise<{ status: number; json: Json; error: Envelope; headers: Headers; requestId: string }> => {
    const correlation = requestId ?? `${REQUEST_PREFIX}-${randomUUID().slice(0, 8)}`;
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        // Sent on every call so an audit row can be matched to the response that created it.
        "x-request-id": correlation,
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await response.json()) as Json;
    return { status: response.status, json, error: json.error as Envelope, headers: response.headers, requestId: correlation };
  };

  const list = (token: string, query = "", workspace: string = workspaces.a1) =>
    call("GET", `/workspaces/${workspace}/campaigns${query}`, token);
  const detail = (token: string, campaignId: string, workspace: string = workspaces.a1) =>
    call("GET", `/workspaces/${workspace}/campaigns/${campaignId}`, token);
  const approve = (token: string, campaignId: string, body: unknown, workspace: string = workspaces.a1) =>
    call("POST", `/workspaces/${workspace}/campaigns/${campaignId}/approvals`, token, body);

  /** The audit entries recorded against one target, read back on the owner connection. */
  const auditRows = (targetId: string) =>
    database.pool.query<{
      action: string;
      target_type: string;
      actor_user_id: string | null;
      detail: string | null;
      request_id: string | null;
    }>(
      "select action, target_type, actor_user_id, detail, request_id from audit_event where target_id = $1",
      [targetId],
    );

  const campaignState = async (id: string) => {
    const { rows } = await database.pool.query<{
      status: string;
      approved_at: Date | null;
      approved_by_user_id: string | null;
    }>("select status, approved_at, approved_by_user_id from research_campaign where id = $1", [id]);
    return rows[0];
  };

  const planState = async (id: string) => {
    const { rows } = await database.pool.query<{
      version: number;
      approved_at: Date | null;
      approved_by_user_id: string | null;
    }>("select version, approved_at, approved_by_user_id from research_plan_version where id = $1", [id]);
    return rows[0];
  };

  beforeAll(async () => {
    database = createDatabase();
    const app = await createApiApp({
      config: config(),
      probes: [],
      verifier: testVerifier(),
      database,
    });
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
    stop = () => app.close();

    await database.pool.query(
      "insert into app_user (id, identity_subject, email, status, deleted_at) values " +
        "($1,$2,$3,'active',null),($4,$5,$6,'active',null),($7,$8,$9,'active',null)",
      [
        users.manager, subjects.manager, emails.manager,
        users.viewer, subjects.viewer, emails.viewer,
        users.stranger, subjects.stranger, emails.stranger,
      ],
    );
    await database.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3),($4,$5,$6)",
      [
        orgs.a, `Campaigns Test A ${runId}`, `camp-a-${runId}`,
        orgs.b, `Campaigns Test B ${runId}`, `camp-b-${runId}`,
      ],
    );
    // The third workspace is archived, which is a column on the row rather than a role: the manager is a member
    // of it and could write to it if it were open.
    await database.pool.query(
      "insert into workspace (id, organization_id, name, slug, archived_at) values " +
        "($1,$2,$3,$4,null),($5,$6,$7,$8,null),($9,$10,$11,$12,now())",
      [
        workspaces.a1, orgs.a, `Campaigns A1 ${runId}`, `camp-a1-${runId}`,
        workspaces.b1, orgs.b, `Campaigns B1 ${runId}`, `camp-b1-${runId}`,
        workspaces.archived, orgs.a, `Campaigns Archived ${runId}`, `camp-arch-${runId}`,
      ],
    );
    await database.pool.query(
      "insert into membership (id, organization_id, user_id, role) values " +
        "($1,$2,$3,'manager'),($4,$2,$5,'viewer'),($6,$7,$8,'owner')",
      [randomUUID(), orgs.a, users.manager, randomUUID(), users.viewer, randomUUID(), orgs.b, users.stranger],
    );
    await database.pool.query(
      "insert into workspace_member (organization_id, workspace_id, user_id) values " +
        "($1,$2,$3),($4,$5,$6),($7,$8,$9),($10,$11,$12)",
      [
        orgs.a, workspaces.a1, users.manager,
        orgs.a, workspaces.a1, users.viewer,
        orgs.a, workspaces.archived, users.manager,
        orgs.b, workspaces.b1, users.stranger,
      ],
    );
    // Two campaigns in A1 — a draft, and one already approved so a status filter has something to exclude — plus
    // one in each other board. `approved_at` and `approved_by_user_id` move together or the CHECK refuses the row.
    await database.pool.query(
      "insert into research_campaign (id, organization_id, workspace_id, name, status, requested_count, " +
        "budget_currency, budget_cap_minor_units, approved_at, approved_by_user_id) values " +
        "($1,$2,$3,$4,'draft',10,'USD',5000,null,null)," +
        "($5,$2,$3,$6,'approved',20,'USD',9000,now(),$7)," +
        "($8,$2,$9,$10,'draft',5,'USD',1500,null,null)," +
        "($11,$12,$13,$14,'draft',5,'USD',1500,null,null)",
      [
        campaigns.draft, orgs.a, workspaces.a1, `Draft Plan ${runId}`,
        campaigns.approved, `Approved Plan ${runId}`, users.manager,
        campaigns.inArchived, workspaces.archived, `Archived Draft ${runId}`,
        campaigns.inB1, orgs.b, workspaces.b1, `Other Tenant Campaign ${runId}`,
      ],
    );
    await database.pool.query(
      "insert into research_plan_version (id, organization_id, workspace_id, campaign_id, version, summary, " +
        "depth, search_queries, max_companies, max_pages, max_iterations, estimated_currency, " +
        "estimated_low_minor_units, estimated_cap_minor_units, approved_at, approved_by_user_id) values " +
        "($1,$2,$3,$4,1,$5,'standard',array[$6],100,400,3,'USD',800,2400,null,null)," +
        "($7,$2,$3,$4,2,$8,'deep',array[$6,$9],150,600,4,'USD',1200,3600,null,null)," +
        "($10,$2,$3,$11,1,$12,'standard',array[$6],100,400,3,'USD',900,2700,now(),$13)",
      [
        plans.draftV1, orgs.a, workspaces.a1, campaigns.draft, `Plan v1 ${runId}`, "marketing agency karachi",
        plans.draftV2, `Plan v2 ${runId}`, "digital agency karachi",
        plans.approvedV1, campaigns.approved, `Already approved ${runId}`, users.manager,
      ],
    );

    tokens.manager = accessToken({ sub: subjects.manager, email: emails.manager });
    tokens.viewer = accessToken({ sub: subjects.viewer, email: emails.viewer });
    tokens.stranger = accessToken({ sub: subjects.stranger, email: emails.stranger });
  });

  afterAll(async () => {
    await stop?.();
    if (database === undefined) return;
    const client = await database.pool.connect();
    try {
      // The trail refuses a delete until the retention flag is set for the transaction, so teardown is where
      // that escape gets exercised — no route in the product uses it.
      await client.query("begin");
      await client.query("set local app.audit_mutation = 'on'");
      await client.query("delete from audit_event where workspace_id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1, workspaces.archived],
      ]);
      await client.query("delete from research_plan_version where workspace_id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1, workspaces.archived],
      ]);
      await client.query("delete from research_campaign where workspace_id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1, workspaces.archived],
      ]);
      await client.query("delete from workspace_member where workspace_id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1, workspaces.archived],
      ]);
      await client.query("delete from membership where organization_id = any($1::uuid[])", [[orgs.a, orgs.b]]);
      await client.query("delete from workspace where id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1, workspaces.archived],
      ]);
      await client.query("delete from organization where id = any($1::uuid[])", [[orgs.a, orgs.b]]);
      await client.query("delete from app_user where id = any($1::uuid[]) or lower(email) like $2", [
        [users.manager, users.viewer, users.stranger],
        `%${runId}%`,
      ]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(database);
    }
  });

  const idsOf = (json: Json): readonly string[] => (json.campaigns as Json[]).map((row) => String(row.id));
  const plansOf = (json: Json): readonly Json[] => json.plans as Json[];

  describe("a request with no session", () => {
    it.each([
      { method: "GET", run: () => call("GET", `/workspaces/${workspaces.a1}/campaigns`) },
      {
        method: "POST",
        run: () =>
          call("POST", `/workspaces/${workspaces.a1}/campaigns/${campaigns.draft}/approvals`, undefined, { version: 1 }),
      },
    ])("$method on a campaign route is refused before the campaign is looked up", async ({ run }) => {
      const { status, error, headers } = await run();
      expect(status).toBe(401);
      expect(error.code).toBe("unauthorized");
      // `token_missing` is the *session* guard's code: the workspace was never resolved and nothing was queried.
      expect(error.details).toEqual([{ path: "authorization", issue: "token_missing" }]);
      // And the refusal is uncacheable, which no handler set: this body comes from the exception filter, and an
      // intermediary keeping it would leave a signed-in caller looking at somebody else's absence of data.
      expect(headers.get("cache-control")).toContain("no-store");
    });
  });

  describe("listing a granted workspace", () => {
    it("returns this workspace's campaigns and no others", async () => {
      const { status, json, headers } = await list(tokens.manager);
      expect(status).toBe(200);
      expect(new Set(idsOf(json))).toEqual(new Set([campaigns.draft, campaigns.approved]));
      // Tenant B's campaign is not there, and neither is the archived board's — the scope claim is a workspace
      // pair, not an organization-wide one.
      expect(idsOf(json)).not.toContain(campaigns.inB1);
      expect(idsOf(json)).not.toContain(campaigns.inArchived);
      expect(headers.get("cache-control")).toContain("no-store");

      const row = (json.campaigns as Json[]).find((entry) => entry.id === campaigns.approved) as Json;
      expect(row).toMatchObject({
        status: "approved",
        requestedCount: 20,
        qualifiedCount: 0,
        budgetCurrency: "USD",
        budgetCapMinorUnits: 9000,
        spentMinorUnits: 0,
        approvedByUserId: users.manager,
        archived: false,
        shortfallReason: null,
      });
      expect(Number.isNaN(Date.parse(String(row.createdAt)))).toBe(false);
      // A list is not a place to publish a plan: no queries, no summary, no estimates.
      expect(JSON.stringify(json)).not.toContain("marketing agency karachi");
    });

    it("filters by status", async () => {
      const drafts = await list(tokens.manager, "?status=draft");
      expect(drafts.status).toBe(200);
      expect(idsOf(drafts.json)).toEqual([campaigns.draft]);

      const completed = await list(tokens.manager, "?status=completed");
      expect(completed.status).toBe(200);
      expect(idsOf(completed.json)).toEqual([]);
    });

    it("refuses a status the product does not have", async () => {
      const { status, error } = await list(tokens.manager, "?status=awaiting-review");
      expect(status).toBe(422);
      expect(error.code).toBe("validation_failed");
      expect(error.details).toEqual([{ path: "status", issue: "invalid_value" }]);
      expect(JSON.stringify(error)).not.toContain("awaiting-review");
    });

    it("refuses a query parameter the route does not implement", async () => {
      const { status, error } = await list(tokens.manager, "?limit=1");
      expect(status).toBe(422);
      // Silently ignoring `limit` would return up to 100 rows and let a client believe it had page one.
      expect(error.details).toEqual([{ path: "limit", issue: "unrecognized_keys" }]);
    });

    it("lets a viewer read the list it may not write", async () => {
      const { status } = await list(tokens.viewer);
      expect(status).toBe(200);
    });

    it("answers another tenant's workspace exactly like one that never existed", async () => {
      const notMine = await list(tokens.manager, "", workspaces.b1);
      const never = await list(tokens.manager, "", randomUUID());
      expect(notMine.status).toBe(404);
      expect(never.status).toBe(404);
      expect(notMine.error.message).toBe(never.error.message);
    });
  });

  describe("reading one campaign", () => {
    it("returns the campaign with the plan versions it can be approved against", async () => {
      const { status, json, headers } = await detail(tokens.manager, campaigns.draft);
      expect(status).toBe(200);
      expect(headers.get("cache-control")).toContain("no-store");
      expect(json.campaign).toMatchObject({ id: campaigns.draft, status: "draft", budgetCapMinorUnits: 5000 });

      const listed = plansOf(json);
      // Newest first, so the version awaiting a decision is at the top — and the numbers here are the ones a
      // later approval is allowed to name.
      expect(listed.map((plan) => plan.version)).toEqual([2, 1]);
      expect(listed[0]).toMatchObject({
        id: plans.draftV2,
        depth: "deep",
        searchQueries: ["marketing agency karachi", "digital agency karachi"],
        maxIterations: 4,
        estimatedLowMinorUnits: 1200,
        estimatedCapMinorUnits: 3600,
        approvedAt: null,
        approvedByUserId: null,
      });
      // An absent limitation list reads as empty rather than missing: the approval screen has to show what the
      // research cannot do, and a blank field there is indistinguishable from "nothing to disclose".
      expect(listed[0]?.knownLimitations).toEqual([]);
    });

    it("refuses a campaign in another workspace with the same 404 as a typo", async () => {
      const foreign = await detail(tokens.manager, campaigns.inB1);
      const malformed = await detail(tokens.manager, "not-a-uuid");
      const never = await detail(tokens.manager, randomUUID());
      expect(foreign.status).toBe(404);
      expect(foreign.error.code).toBe("not_found");
      expect(malformed.status).toBe(404);
      expect(never.status).toBe(404);
      expect(foreign.error.message).toBe(malformed.error.message);
      expect(foreign.error.message).toBe(never.error.message);
      // The driver is never asked to parse a non-uuid, so a deep-link typo logs no query failure.
      expect(JSON.stringify(malformed.json)).not.toContain("uuid");
    });

    it("lets a viewer read the campaign detail", async () => {
      const { status } = await detail(tokens.viewer, campaigns.draft);
      expect(status).toBe(200);
    });
  });

  describe("approving a plan", () => {
    it("refuses the viewer, naming the role rather than hiding the campaign", async () => {
      const { status, error } = await approve(tokens.viewer, campaigns.draft, { version: 1 });
      expect(status).toBe(403);
      expect(error.code).toBe("forbidden");
      expect(error.message).toContain('The "viewer" role may not write');

      expect((await campaignState(campaigns.draft))?.status).toBe("draft");
      expect((await planState(plans.draftV1))?.approved_at).toBeNull();
      expect((await auditRows(campaigns.draft)).rows).toHaveLength(0);
    });

    it("approves the named version and records the decision against the session", async () => {
      const { status, json, requestId } = await approve(tokens.manager, campaigns.draft, { version: 1 });
      expect(status).toBe(201);
      expect(json.campaign).toMatchObject({ id: campaigns.draft, status: "approved" });
      expect(json.plan).toMatchObject({ id: plans.draftV1, version: 1 });
      expect(json.approval).toMatchObject({ action: "campaign.approved" });
      expect(String((json.approval as Json).id)).toMatch(/^[0-9a-f-]{36}$/);

      // Read back on the owner connection: the approver is the account the token belonged to and the instant is
      // the server's. Neither could have been supplied by this request.
      const stored = await campaignState(campaigns.draft);
      expect(stored?.status).toBe("approved");
      expect(stored?.approved_by_user_id).toBe(users.manager);
      expect(stored?.approved_at).toBeInstanceOf(Date);

      const first = await planState(plans.draftV1);
      expect(first?.approved_by_user_id).toBe(users.manager);
      expect(first?.approved_at).toBeInstanceOf(Date);
      // One stamp per approval: the version that was not named stays untouched, so the record of what was agreed
      // points at exactly one plan.
      expect((await planState(plans.draftV2))?.approved_at).toBeNull();

      // The trail row: who, what, which campaign, which correlation id, and what was agreed.
      const { rows } = await auditRows(campaigns.draft);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: "campaign.approved",
        target_type: "campaign",
        actor_user_id: users.manager,
        request_id: requestId,
      });
      expect(JSON.parse(String(rows[0]?.detail))).toEqual({
        planVersion: 1,
        requestedCount: 10,
        budgetCurrency: "USD",
        budgetCapMinorUnits: 5000,
      });

      // And the listing reflects it without the client naming a tenant.
      const after = await list(tokens.manager, "?status=approved");
      expect(idsOf(after.json)).toContain(campaigns.draft);
    });

    it("refuses a second approval of the same campaign, and unwinds what it had already written", async () => {
      // The campaign is approved; version 2 of its plan is not. The plan is stamped *first* inside the
      // transaction, so this is the case that proves the rollback: a partial approval would leave a plan marked
      // approved on a campaign that was already past approval, plus a trail row for a decision nobody made.
      const { status, error } = await approve(tokens.manager, campaigns.draft, { version: 2 });
      expect(status).toBe(409);
      expect(error.code).toBe("conflict");
      expect(error.retryable).toBe(false);
      expect(error.details).toEqual([{ path: "version", issue: "not_approvable" }]);

      expect((await planState(plans.draftV2))?.approved_at).toBeNull();
      expect((await planState(plans.draftV2))?.approved_by_user_id).toBeNull();
      expect((await campaignState(campaigns.draft))?.status).toBe("approved");
      expect((await auditRows(campaigns.draft)).rows).toHaveLength(1);
    });

    it("refuses a second approval of a campaign approved before this request, without a second trail row", async () => {
      // `campaigns.approved` had its plan stamped in the fixture, so nothing in this test's own writes can be
      // what the refusal is about.
      const { status, error } = await approve(tokens.manager, campaigns.approved, { version: 1 });
      expect(status).toBe(409);
      expect(error.details).toEqual([{ path: "version", issue: "not_approvable" }]);
      expect((await planState(plans.approvedV1))?.approved_by_user_id).toBe(users.manager);
      expect((await auditRows(campaigns.approved)).rows).toHaveLength(0);
    });

    it("refuses to approve a campaign the caller cannot see, as the same 404 as a typo", async () => {
      const foreign = await approve(tokens.manager, campaigns.inB1, { version: 1 });
      const malformed = await approve(tokens.manager, "not-a-uuid", { version: 1 });
      expect(foreign.status).toBe(404);
      expect(malformed.status).toBe(404);
      expect(foreign.error.message).toBe(malformed.error.message);
      expect((await auditRows(campaigns.inB1)).rows).toHaveLength(0);
    });

    it("refuses a version the campaign never had, without saying which ones it does", async () => {
      const { status, error } = await approve(tokens.manager, campaigns.approved, { version: 9 });
      expect(status).toBe(404);
      expect(error.code).toBe("not_found");
      expect(error.message).toContain("no plan with that version number");
      // A message that listed the valid versions would turn a typo into a way to read a campaign's plans through
      // an error string instead of the detail route.
      expect(error.message).not.toMatch(/\d/);
      expect((await auditRows(campaigns.approved)).rows).toHaveLength(0);
    });

    it("refuses a body that tries to approve its own budget or name its own approver", async () => {
      const tampered = await approve(tokens.manager, campaigns.draft, {
        version: 1,
        budgetCapMinorUnits: 999999,
        approvedByUserId: users.stranger,
        status: "running",
        spentMinorUnits: 4000,
      });
      expect(tampered.status).toBe(422);
      expect(tampered.error.code).toBe("validation_failed");
      expect(tampered.error.details?.map((detail) => detail.path).sort()).toEqual([
        "approvedByUserId",
        "budgetCapMinorUnits",
        "spentMinorUnits",
        "status",
      ]);

      const cap = await database.pool.query<{ budget_cap_minor_units: number; status: string }>(
        "select budget_cap_minor_units, status from research_campaign where id = $1",
        [campaigns.draft],
      );
      expect(cap.rows[0]).toEqual({ budget_cap_minor_units: 5000, status: "approved" });
    });

    it("refuses a body with no version in it", async () => {
      const { status, error } = await approve(tokens.manager, campaigns.draft, {});
      expect(status).toBe(422);
      expect(error.details).toEqual([{ path: "version", issue: "invalid_type" }]);
    });

    it("refuses a version that is not a whole positive number", async () => {
      for (const body of [{ version: 0 }, { version: 1.5 }, { version: "1" }, { version: null }]) {
        const { status, error } = await approve(tokens.manager, campaigns.draft, body);
        expect(status).toBe(422);
        expect(error.details?.map((detail) => detail.path)).toEqual(["version"]);
      }
    });

    it("refuses a body that is not an object at all", async () => {
      const { status, error } = await approve(tokens.manager, campaigns.draft, "approve it");
      expect(status).toBe(400);
      expect(error.code).toBe("invalid_json");
      expect(JSON.stringify(error)).not.toContain("approve it");
    });
  });

  describe("an archived workspace", () => {
    it("still reads", async () => {
      const listed = await list(tokens.manager, "", workspaces.archived);
      expect(listed.status).toBe(200);
      expect(idsOf(listed.json)).toEqual([campaigns.inArchived]);

      const one = await detail(tokens.manager, campaigns.inArchived, workspaces.archived);
      expect(one.status).toBe(200);
      expect(plansOf(one.json)).toEqual([]);
    });

    it("refuses a write with 409, and files nothing", async () => {
      // The archived campaign has no plan version at all, so 409 can only have come from the grant check — a
      // route that ran first would have answered 404.
      const { status, error } = await approve(tokens.manager, campaigns.inArchived, { version: 1 }, workspaces.archived);
      expect(status).toBe(409);
      expect(error.code).toBe("conflict");
      expect(error.message).toContain("archived");
      // Not 403: this caller's role is fine, and the refusal ends the moment somebody reopens the board.
      expect((await campaignState(campaigns.inArchived))?.status).toBe("draft");
      expect((await auditRows(campaigns.inArchived)).rows).toHaveLength(0);
    });

    it("refuses a caller with no membership there as a missing workspace, not an archived one", async () => {
      // The viewer is a member of A1 but not of the archived board, so it never reaches the archive rule. If it
      // did, an outsider would learn that the workspace exists and is archived — which is the enumeration answer
      // the guard already refuses to give.
      const { status, error } = await approve(tokens.viewer, campaigns.inArchived, { version: 1 }, workspaces.archived);
      expect(status).toBe(404);
      expect(error.message).toContain("No workspace has that identifier");
    });
  });
});
