import { randomUUID } from "node:crypto";
import { closeDatabase, createDatabase, type Database } from "@scalevia/database";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "@scalevia/database/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiApp } from "../bootstrap";
import { loadApiConfig, type ApiConfig } from "../config/api-config";
import { accessToken, testVerifier } from "../test-support";

/**
 * The first tenant-scoped business routes, over real sockets against the real database.
 *
 * The unit suite can show what `WorkspaceGuard` decides; it cannot show that the decision is the thing the
 * query was built from. Everything here goes through the whole chain — token, `app_user` row, membership
 * lookup, `set_config` of all three claims, the row-level-security policy, the insert — and then reads the
 * table back on the privileged connection to see which tenant pair was actually stored.
 *
 * The acceptance rule this suite exists for is a sentence from the spec: a person may read a workspace they
 * belong to and may not change it if their role says so, and neither answer may depend on the client telling
 * the server which workspace it meant.
 */

loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase("api-leads", "the tenant grant, the role refusal, and the leads a workspace can read");

const runId = randomUUID().slice(0, 8);
const ORIGIN = "http://localhost:5173";

const config = (): ApiConfig =>
  loadApiConfig({
    NODE_ENV: "test",
    API_LOG_LEVEL: "silent",
    API_PORT: "0",
    API_HOST: "127.0.0.1",
    // A named origin rather than the empty default, so the preflight case below can assert that a CORS request
    // is answered before any guard sees it.
    API_ALLOWED_ORIGINS: ORIGIN,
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

describe.skipIf(!enabled)("leads routes over http", { timeout: 20_000 }, () => {
  let database: Database;
  let base = "";
  let stop: () => Promise<void>;

  const orgs = { a: randomUUID(), b: randomUUID() };
  const workspaces = { a1: randomUUID(), b1: randomUUID() };
  const users = { manager: randomUUID(), viewer: randomUUID(), stranger: randomUUID() };
  const subjects = { manager: randomUUID(), viewer: randomUUID(), stranger: randomUUID() };
  // Three companies in tenant A: one that already has a lead, one to file by hand, and one kept spare for the
  // duplicate case, which has to be the second write against its entity rather than the first.
  const entities = { filedA1: randomUUID(), freshA1: randomUUID(), dupeA1: randomUUID(), inB1: randomUUID() };
  const leads = { inA1: randomUUID(), inB1: randomUUID() };
  const emails = {
    manager: `leads-manager-${runId}@example.test`,
    viewer: `leads-viewer-${runId}@example.test`,
    stranger: `leads-stranger-${runId}@example.test`,
  };
  const tokens = { manager: "", viewer: "", stranger: "" };

  const call = async (
    method: string,
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json; error: Envelope; headers: Headers }> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await response.json()) as Json;
    return { status: response.status, json, error: json.error as Envelope, headers: response.headers };
  };

  // `workspace: string` rather than letting the default decide: `randomUUID()` is typed as a UUID template
  // literal, and an inferred parameter type from it would refuse the malformed ids these tests need.
  const list = (token: string, query = "", workspace: string = workspaces.a1) =>
    call("GET", `/workspaces/${workspace}/leads${query}`, token);
  const add = (token: string, body: unknown, workspace: string = workspaces.a1) =>
    call("POST", `/workspaces/${workspace}/leads`, token, body);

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
      [orgs.a, `Leads Test A ${runId}`, `leads-a-${runId}`, orgs.b, `Leads Test B ${runId}`, `leads-b-${runId}`],
    );
    await database.pool.query(
      "insert into workspace (id, organization_id, name, slug, is_default) values " +
        "($1,$2,$3,$4,true),($5,$6,$7,$8,false)",
      [
        workspaces.a1, orgs.a, `Workspace A1 ${runId}`, `leads-a1-${runId}`,
        workspaces.b1, orgs.b, `Workspace B1 ${runId}`, `leads-b1-${runId}`,
      ],
    );
    // A manager and a viewer in tenant A, and a member of tenant B who holds nothing in A. The viewer's role is
    // the point of the fixture: a real membership row with a real role, not a state invented for the test.
    await database.pool.query(
      "insert into membership (id, organization_id, user_id, role) values " +
        "($1,$2,$3,'manager'),($4,$2,$5,'viewer'),($6,$7,$8,'owner')",
      [randomUUID(), orgs.a, users.manager, randomUUID(), users.viewer, randomUUID(), orgs.b, users.stranger],
    );
    await database.pool.query(
      "insert into workspace_member (organization_id, workspace_id, user_id) values ($1,$2,$3),($1,$2,$4),($5,$6,$7)",
      [orgs.a, workspaces.a1, users.manager, users.viewer, orgs.b, workspaces.b1, users.stranger],
    );
    await database.pool.query(
      "insert into business_entity (id, organization_id, workspace_id, display_name, normalized_name) values " +
        "($1,$2,$3,$4,$5),($6,$7,$8,$9,$10),($11,$12,$13,$14,$15),($16,$17,$18,$19,$20)",
      [
        entities.filedA1, orgs.a, workspaces.a1, `Already Filed ${runId}`, `already filed ${runId}`,
        entities.freshA1, orgs.a, workspaces.a1, `Hand Added ${runId}`, `hand added ${runId}`,
        entities.dupeA1, orgs.a, workspaces.a1, `Filed Twice ${runId}`, `filed twice ${runId}`,
        entities.inB1, orgs.b, workspaces.b1, `Other Tenant ${runId}`, `other tenant ${runId}`,
      ],
    );
    // Both rows are `discovered`: the status below is not the interesting part, and a ranked status would need
    // a score version, which is a different table's story.
    await database.pool.query(
      "insert into lead (id, organization_id, workspace_id, entity_id, origin, status, added_by_user_id) values " +
        "($1,$2,$3,$4,'manual','discovered',$5),($6,$7,$8,$9,'manual','discovered',$10)",
      [
        leads.inA1, orgs.a, workspaces.a1, entities.filedA1, users.manager,
        leads.inB1, orgs.b, workspaces.b1, entities.inB1, users.stranger,
      ],
    );

    tokens.manager = accessToken({ sub: subjects.manager, email: emails.manager });
    tokens.viewer = accessToken({ sub: subjects.viewer, email: emails.viewer });
    tokens.stranger = accessToken({ sub: subjects.stranger, email: emails.stranger });
  });

  afterAll(async () => {
    await stop?.();
    if (database === undefined) return;
    try {
      // Children first: `lead` and `business_entity` both hold an `ON DELETE restrict` scope key into
      // `workspace`, and `lead` restricts on its entity too.
      await database.pool.query("delete from lead where workspace_id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1],
      ]);
      await database.pool.query("delete from business_entity where workspace_id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1],
      ]);
      await database.pool.query("delete from workspace_member where workspace_id = any($1::uuid[])", [
        [workspaces.a1, workspaces.b1],
      ]);
      await database.pool.query("delete from membership where organization_id = any($1::uuid[])", [
        [orgs.a, orgs.b],
      ]);
      await database.pool.query("delete from workspace where organization_id = any($1::uuid[])", [[orgs.a, orgs.b]]);
      await database.pool.query("delete from organization where id = any($1::uuid[])", [[orgs.a, orgs.b]]);
      await database.pool.query("delete from app_user where id = any($1::uuid[]) or lower(email) like $2", [
        [users.manager, users.viewer, users.stranger],
        `%${runId}%`,
      ]);
    } finally {
      await closeDatabase(database);
    }
  });

  const idsOf = (json: Json): readonly string[] => (json.leads as Json[]).map((row) => String(row.id));

  describe("a request with no session", () => {
    it.each(["GET", "POST"])("%s on a tenant route is refused before the workspace is resolved", async (method) => {
      const { status, error } = await call(method, `/workspaces/${workspaces.a1}/leads`);
      expect(status).toBe(401);
      // `token_missing` is the *session* guard's code. If the workspace guard ever ran first it would answer the
      // same status with a different message and no details, which reads identically to a client and tells an
      // operator nothing about which layer refused.
      expect(error.code).toBe("unauthorized");
      expect(error.details).toEqual([{ path: "authorization", issue: "token_missing" }]);
    });

    it("answers a CORS preflight without a session and without a guard", async () => {
      const response = await fetch(`${base}/workspaces/${workspaces.a1}/leads`, {
        method: "OPTIONS",
        headers: {
          origin: ORIGIN,
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization,content-type",
        },
      });
      // 204 from the CORS middleware rather than 401 from the chain. A browser sends a preflight with no
      // credentials at all, so a guard that saw it would make every write from the web client impossible.
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(response.headers.get("access-control-allow-headers")).toContain("authorization");
      await response.arrayBuffer();
    });
  });

  describe("reading a granted workspace", () => {
    it("returns the workspace's own leads, and nothing else", async () => {
      const { status, json, headers } = await list(tokens.manager);
      expect(status).toBe(200);
      expect(idsOf(json)).toEqual([leads.inA1]);
      expect(json.leads).toEqual([
        {
          id: leads.inA1,
          entityId: entities.filedA1,
          campaignId: null,
          createdByJobId: null,
          origin: "manual",
          status: "discovered",
          addedByUserId: users.manager,
          scoreVersionId: null,
          duplicateOfLeadId: null,
          decidedByUserId: null,
          decisionReason: null,
          decidedAt: null,
          firstContactedAt: null,
          convertedAt: null,
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
        },
      ]);
      // An ISO string rather than whatever `JSON.stringify` decides about a Date object.
      expect(Number.isNaN(Date.parse(String((json.leads as Json[])[0]?.createdAt)))).toBe(false);
      expect(headers.get("cache-control")).toContain("no-store");
    });

    it("filters by status", async () => {
      const matching = await list(tokens.manager, "?status=discovered");
      expect(matching.status).toBe(200);
      expect(idsOf(matching.json)).toEqual([leads.inA1]);

      const empty = await list(tokens.manager, "?status=nurture");
      expect(empty.status).toBe(200);
      expect(idsOf(empty.json)).toEqual([]);
    });

    it("refuses a status the product does not have", async () => {
      const typo = await list(tokens.manager, "?status=qualified_ish");
      expect(typo.status).toBe(422);
      expect(typo.error.code).toBe("validation_failed");
      // Named by path and rule, and the submitted value is not repeated back. A filter typo has to be loud: an
      // empty page that means "no such status" reads to a user as "nobody is in that state yet".
      expect(typo.error.details).toEqual([{ path: "status", issue: "invalid_value" }]);
      expect(JSON.stringify(typo.json)).not.toContain("qualified_ish");
    });

    it("refuses a query parameter the route does not implement", async () => {
      const response = await list(tokens.manager, "?limit=1");
      expect(response.status).toBe(422);
      // The unknown key is reported *as the key*, which is what expanding Zod's `unrecognized_keys` issue into
      // one detail per field is for. Ignoring `limit` would return up to 100 rows and let a client believe it
      // had fetched the first page of something.
      expect(response.error.details).toEqual([{ path: "limit", issue: "unrecognized_keys" }]);
    });

    it("shows each tenant its own rows only", async () => {
      const asManager = await list(tokens.manager);
      const asStranger = await list(tokens.stranger, "", workspaces.b1);
      expect(idsOf(asManager.json)).toEqual([leads.inA1]);
      expect(idsOf(asStranger.json)).toEqual([leads.inB1]);
    });

    it("refuses a member of one tenant on another tenant's workspace, exactly like a nonexistent one", async () => {
      const notMine = await list(tokens.manager, "", workspaces.b1);
      const neverExisted = await list(tokens.manager, "", randomUUID());
      expect(notMine.status).toBe(404);
      expect(neverExisted.status).toBe(404);
      expect(notMine.error.code).toBe("not_found");
      // Same sentence, so a caller probing ids cannot tell the two apart and build a list of workspaces.
      expect(notMine.error.message).toBe(neverExisted.error.message);
    });

    it("refuses a workspace id that is not an id", async () => {
      const { status, error } = await list(tokens.manager, "", "not-a-uuid");
      expect(status).toBe(404);
      expect(error.code).toBe("not_found");
    });

    it("lets a viewer read what it may not change", async () => {
      // The other half of the acceptance rule, and easy to get wrong by accident: if this answered 403 or 404,
      // the 403 below would prove nothing about roles.
      const response = await list(tokens.viewer);
      expect(response.status).toBe(200);
      expect(idsOf(response.json)).toEqual([leads.inA1]);
    });
  });

  describe("writing a granted workspace", () => {
    it("files a manual lead authored by the session, under the granted tenant pair", async () => {
      const { status, json, headers } = await add(tokens.manager, { entityId: entities.freshA1 });
      expect(status).toBe(201);
      expect(json).toMatchObject({
        entityId: entities.freshA1,
        origin: "manual",
        status: "discovered",
        addedByUserId: users.manager,
        campaignId: null,
        createdByJobId: null,
      });
      expect(headers.get("cache-control")).toContain("no-store");

      // Read back on the privileged connection: the tenant pair the row was filed under came from the grant,
      // and nothing in this request named either of them.
      const stored = await database.pool.query(
        "select organization_id, workspace_id, added_by_user_id, origin, campaign_id from lead where id = $1",
        [String(json.id)],
      );
      expect(stored.rows[0]).toEqual({
        organization_id: orgs.a,
        workspace_id: workspaces.a1,
        added_by_user_id: users.manager,
        origin: "manual",
        campaign_id: null,
      });

      // And the new row is in the listing without the client asking for it by tenant.
      const after = await list(tokens.manager);
      expect(idsOf(after.json)).toEqual([String(json.id), leads.inA1]);
    });

    it("refuses the viewer's write with 403, naming the role rather than hiding the workspace", async () => {
      const { status, error } = await add(tokens.viewer, { entityId: entities.dupeA1 });
      expect(status).toBe(403);
      expect(error.code).toBe("forbidden");
      expect(error.message).toContain('The "viewer" role may not write');
      expect(error.retryable).toBe(false);
      // A 404 here would be the wrong lie: this caller is a member, so the workspace's existence was never a
      // secret from them. Only the stranger gets the indistinguishable 404.

      const stored = await database.pool.query("select count(*)::int as count from lead where entity_id = $1", [
        entities.dupeA1,
      ]);
      expect(stored.rows[0]?.count).toBe(0);
    });

    it("refuses a body that tries to choose its own tenant, origin, or author", async () => {
      const response = await add(tokens.manager, {
        entityId: entities.dupeA1,
        workspaceId: workspaces.b1,
        organizationId: orgs.b,
        origin: "research",
        addedByUserId: users.stranger,
      });
      expect(response.status).toBe(422);
      expect(response.error.code).toBe("validation_failed");
      expect(response.error.details?.map((detail) => detail.path).sort()).toEqual([
        "addedByUserId",
        "organizationId",
        "origin",
        "workspaceId",
      ]);

      // Nothing was written, and nothing was written under the tenant the body named.
      const stored = await database.pool.query(
        "select count(*)::int as count from lead where workspace_id = any($1::uuid[]) and entity_id = $2",
        [[workspaces.a1, workspaces.b1], entities.dupeA1],
      );
      expect(stored.rows[0]?.count).toBe(0);
    });

    it("refuses a company that lives in another workspace, as a conflict rather than a leak", async () => {
      // `lead_entity_fk` is composite on (workspace_id, entity_id), so tenant B's company simply is not
      // referenceable from tenant A's session. The caller learns the entity is unusable here, not that it
      // exists somewhere else.
      const { status, error } = await add(tokens.manager, { entityId: entities.inB1 });
      expect(status).toBe(409);
      expect(error.code).toBe("conflict");
      expect(error.details).toEqual([{ path: "entityId", issue: "company_missing" }]);
      // A PostgreSQL constraint name is this deployment's schema, and a response body is not where it belongs.
      expect(JSON.stringify(error)).not.toContain("lead_entity_fk");
    });

    it("refuses to file the same company twice, because the first row is the record", async () => {
      const first = await add(tokens.manager, { entityId: entities.dupeA1 });
      expect(first.status).toBe(201);
      const second = await add(tokens.manager, { entityId: entities.dupeA1 });
      expect(second.status).toBe(409);
      expect(second.error.code).toBe("conflict");
      expect(second.error.details).toEqual([{ path: "entityId", issue: "duplicate_lead_in_workspace" }]);

      const count = await database.pool.query(
        "select count(*)::int as count from lead where entity_id = $1 and workspace_id = $2",
        [entities.dupeA1, workspaces.a1],
      );
      expect(count.rows[0]?.count).toBe(1);
    });

    it("refuses an entity id that is not an id", async () => {
      const { status, error } = await add(tokens.manager, { entityId: "not-a-uuid" });
      expect(status).toBe(422);
      expect(error.details).toEqual([{ path: "entityId", issue: "invalid_format" }]);
    });

    it("refuses a body that is not an object, at the parser rather than at the schema", async () => {
      const { status, error, json } = await add(tokens.manager, "just a string");
      // `"just a string"` is valid JSON, so it is body-parser's strict root check that refuses it, before the
      // route and therefore before the grant is ever consulted for a *body* reason. 400 `invalid_json` is the
      // honest answer and it is the same answer a syntactically broken body gets; asserting 422 here would be
      // asserting that the controller ran when nothing did.
      expect(status).toBe(400);
      expect(error.code).toBe("invalid_json");
      expect(JSON.stringify(json)).not.toContain("just a string");
    });
  });
});
