import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asOrganizationId, asUserId, asWorkspaceId, type TenantScope } from "@scalevia/shared";
import { applyMigrations, closeDatabase, createDatabase, type Database } from "../client";
import {
  classifyDatabaseError,
  DatabaseConstraintError,
  KNOWN_CONSTRAINT_NAMES,
} from "../constraint-errors";
import { withTenantSession, type TenantSession } from "../session";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "../test-support";
import { listAuditEvents, recordAuditEvent, type AuditEventRow } from "./index";

/**
 * The audit trail, against the real database.
 *
 * `tenant-isolation.test.ts` already proves the two properties the *table* has — that the owner connection
 * cannot rewrite an entry without the retention flag, and that the policy hides another workspace's rows. What
 * this suite adds is the writer: that `recordAuditEvent` files an entry under the session's tenant pair rather
 * than under anything a caller passed, that a session with no user leaves the actor null instead of inventing
 * one, and that a refusal arrives named rather than as a driver error. Those are the properties a route depends
 * on, and none of them are visible from the schema.
 *
 * Every case runs inside `withTenantSession`, so it runs as `scalevia_app` under row-level security. Nothing
 * here takes a shortcut through the owner role, because a trail written on the owner connection is a trail the
 * product never actually writes.
 */
loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase("audit", "the append-only trail an approved campaign owes and the tenant pair it is filed under");

const runId = randomUUID().slice(0, 8);
let handle: Database;

const tenants = { orgA: "", wsA: "", wsBulk: "", orgB: "", wsB: "", actor: "", stranger: "" };

const scopeA = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgA),
  workspaceId: asWorkspaceId(tenants.wsA),
  userId: asUserId(tenants.actor),
});
/** The same organization with no user claim, which is how a worker run reaches the table. */
const scopeNoUser = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgA),
  workspaceId: asWorkspaceId(tenants.wsA),
});
const scopeBulk = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgA),
  workspaceId: asWorkspaceId(tenants.wsBulk),
});
const scopeB = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgB),
  workspaceId: asWorkspaceId(tenants.wsB),
  userId: asUserId(tenants.stranger),
});

/**
 * A raw insert, for the cases the repository will not produce (a foreign tenant pair, a made-up actor).
 *
 * The column list is a literal at each call site and the values are always parameters, so the interpolation
 * carries nothing a test read from outside this file.
 */
const insertRaw = async (
  session: TenantSession,
  columns: string,
  params: readonly unknown[],
): Promise<unknown> => {
  try {
    return await session.query(
      `insert into audit_event (${columns}) values ($1,$2,$3,$4,$5) returning id`,
      params,
    );
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

const refusalFrom = async (
  body: (session: TenantSession) => Promise<unknown>,
  reason: string,
  field: string | undefined,
  scope: TenantScope,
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

const countFor = async (workspaceId: string): Promise<number> => {
  const { rows } = await handle.pool.query<{ total: string }>(
    "select count(*)::text as total from audit_event where workspace_id = $1",
    [workspaceId],
  );
  return Number(rows[0]?.total ?? "0");
};

describe.skipIf(!enabled)("the audit trail on the real database", { timeout: 20_000 }, () => {
  beforeAll(async () => {
    handle = createDatabase();
    await applyMigrations(handle);

    tenants.orgA = randomUUID();
    tenants.wsA = randomUUID();
    tenants.wsBulk = randomUUID();
    tenants.orgB = randomUUID();
    tenants.wsB = randomUUID();
    tenants.actor = randomUUID();
    tenants.stranger = randomUUID();

    await handle.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3), ($4,$5,$6)",
      [
        tenants.orgA, `Audit Test A ${runId}`, `audit-a-${runId}`,
        tenants.orgB, `Audit Test B ${runId}`, `audit-b-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into workspace (id, organization_id, name, slug) values ($1,$2,$3,$4), ($5,$6,$7,$8), ($9,$10,$11,$12)",
      [
        tenants.wsA, tenants.orgA, `Workspace A ${runId}`, `audit-ws-a-${runId}`,
        tenants.wsBulk, tenants.orgA, `Workspace Bulk ${runId}`, `audit-ws-bulk-${runId}`,
        tenants.wsB, tenants.orgB, `Workspace B ${runId}`, `audit-ws-b-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into app_user (id, identity_subject, email) values ($1,$2,$3), ($4,$5,$6)",
      [
        tenants.actor, `audit-actor-${runId}`, `audit-actor-${runId}@example.test`,
        tenants.stranger, `audit-stranger-${runId}`, `audit-stranger-${runId}@example.test`,
      ],
    );
  });

  afterAll(async () => {
    if (handle === undefined) return;
    const client = await handle.pool.connect();
    try {
      // The trail refuses a delete from the application role, and from the owner role too unless the
      // retention flag is set for the transaction. Teardown is exactly the case that flag exists for.
      await client.query("begin");
      await client.query("set local app.audit_mutation = 'on'");
      await client.query("delete from audit_event where workspace_id = any($1::uuid[])", [
        [tenants.wsA, tenants.wsBulk, tenants.wsB],
      ]);
      await client.query("delete from workspace where id = any($1::uuid[])", [
        [tenants.wsA, tenants.wsBulk, tenants.wsB],
      ]);
      await client.query("delete from app_user where id = any($1::uuid[])", [
        [tenants.actor, tenants.stranger],
      ]);
      await client.query("delete from organization where id = any($1::uuid[])", [
        [tenants.orgA, tenants.orgB],
      ]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(handle);
    }
  });

  describe("writing an entry", () => {
    it("files the row under the session's tenant and actor, not under anything the caller chose", async () => {
      const written = await withTenantSession(handle, scopeA(), (session) =>
        recordAuditEvent(session, {
          action: "campaign.approved",
          targetType: "campaign",
          targetId: randomUUID(),
          detail: '{"budgetCapMinorUnits":5000}',
          requestId: `audit-req-${runId}`,
        }),
      );

      expect(written.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(written.action).toBe("campaign.approved");
      expect(written.createdAt).toBeInstanceOf(Date);

      const { rows } = await handle.pool.query<{
        organization_id: string;
        workspace_id: string;
        actor_user_id: string | null;
        action: string;
        target_type: string;
        detail: string | null;
        request_id: string | null;
        actor_ip: string | null;
      }>("select * from audit_event where id = $1", [written.id]);
      expect(rows[0]).toMatchObject({
        organization_id: tenants.orgA,
        workspace_id: tenants.wsA,
        actor_user_id: tenants.actor,
        target_type: "campaign",
        // Stored exactly as given: the writer does not reformat what a dispute will be read back from.
        detail: '{"budgetCapMinorUnits":5000}',
        request_id: `audit-req-${runId}`,
      });
      // The column this product declines to fill, asserted empty rather than trusted to stay that way.
      expect(rows[0]?.actor_ip).toBeNull();
    });

    it("leaves the actor null when the session has no user, instead of naming somebody", async () => {
      const written = await withTenantSession(handle, scopeNoUser(), (session) =>
        recordAuditEvent(session, { action: "export.generated", targetType: "export" }),
      );

      expect(written.actorUserId).toBeNull();
      expect(written.targetId).toBeNull();
      expect(written.detail).toBeNull();
      expect(written.requestId).toBeNull();

      const { rows } = await handle.pool.query<{ actor_user_id: string | null; target_id: string | null }>(
        "select actor_user_id, target_id from audit_event where id = $1",
        [written.id],
      );
      expect(rows[0]).toEqual({ actor_user_id: null, target_id: null });
    });

    it("refuses an action that is blank, because an entry nobody can search is no entry", async () => {
      await refusalFrom(
        (session) => recordAuditEvent(session, { action: "   ", targetType: "campaign" }),
        "audit_action_blank",
        "action",
        scopeA(),
      );
    });

    it("refuses an actor the identity table has never heard of", async () => {
      // Reachable only through a statement that bypasses the repository — which is precisely the shape a
      // future bug arrives in, so the named reason matters more than the path.
      const caught = await refusalFrom(
        (session) =>
          insertRaw(session, "organization_id, workspace_id, actor_user_id, action, target_type", [
            tenants.orgA,
            tenants.wsA,
            randomUUID(),
            "campaign.approved",
            "campaign",
          ]),
        "audit_actor_missing",
        "actorUserId",
        scopeA(),
      );
      expect(caught.postgresCode).toBe("23503");
    });

    it("refuses an entry aimed at another workspace, and files nothing", async () => {
      const caught = await refusalFrom(
        (session) =>
          insertRaw(session, "organization_id, workspace_id, actor_user_id, action, target_type", [
            tenants.orgB,
            tenants.wsB,
            tenants.actor,
            "campaign.approved",
            "campaign",
          ]),
        "write_refused_by_security_rules",
        undefined,
        scopeA(),
      );
      // The insert policy answers before the composite foreign key can, so the refusal is a permission one and
      // not a "that workspace does not exist" — which is also why a probe cannot tell the two apart.
      expect(caught.postgresCode).toBe("42501");
      expect(await countFor(tenants.wsB)).toBe(0);
    });

    it("cannot rewrite or remove an entry it just wrote", async () => {
      const written = await withTenantSession(handle, scopeA(), (session) =>
        recordAuditEvent(session, { action: "campaign.approved", targetType: "campaign", targetId: "keep-me" }),
      );

      for (const statement of [
        { sql: "update audit_event set detail = 'edited' where id = $1", params: [written.id] },
        { sql: "delete from audit_event where id = $1", params: [written.id] },
      ]) {
        const caught = await refusalFrom(
          (session) => session.query(statement.sql, statement.params),
          "write_refused_by_security_rules",
          undefined,
          scopeA(),
        );
        expect(caught.postgresCode).toBe("42501");
      }

      const { rows } = await handle.pool.query<{ action: string }>(
        "select action from audit_event where id = $1",
        [written.id],
      );
      expect(rows[0]?.action).toBe("campaign.approved");
    });
  });

  describe("reading the trail back", () => {
    let earlier: AuditEventRow;
    let later: AuditEventRow;
    const campaignTarget = randomUUID();

    beforeAll(async () => {
      earlier = await withTenantSession(handle, scopeA(), (session) =>
        recordAuditEvent(session, { action: "campaign.approved", targetType: "campaign", targetId: campaignTarget }),
      );
      await withTenantSession(handle, scopeA(), (session) =>
        recordAuditEvent(session, { action: "export.generated", targetType: "export", targetId: "report-7" }),
      );
      later = await withTenantSession(handle, scopeA(), (session) =>
        recordAuditEvent(session, { action: "campaign.started", targetType: "campaign", targetId: campaignTarget }),
      );
    });

    it("returns this workspace's entries newest first", async () => {
      const listed = await withTenantSession(handle, scopeA(), (session) => listAuditEvents(session));
      const ids = listed.map((row) => row.id);
      expect(ids.indexOf(later.id)).toBeLessThan(ids.indexOf(earlier.id));
      expect(listed[0]).toMatchObject({ action: "campaign.started" });
      // A read is a read: the row it returns carries the same columns the insert returned.
      expect(listed.find((row) => row.id === earlier.id)).toEqual(earlier);
    });

    it("narrows to one target and to one kind of target", async () => {
      const byTarget = await withTenantSession(handle, scopeA(), (session) =>
        listAuditEvents(session, { targetId: campaignTarget }),
      );
      expect(byTarget.map((row) => row.action).sort()).toEqual(["campaign.approved", "campaign.started"]);

      const byKind = await withTenantSession(handle, scopeA(), (session) =>
        listAuditEvents(session, { targetType: "export" }),
      );
      // Asserted as "nothing outside the kind", not as an exact set: the writing cases above put their own
      // export entry in this workspace, and a test that depends on the rows its neighbours created is a test
      // that breaks when somebody adds one.
      expect(byKind.map((row) => row.action).every((action) => action === "export.generated")).toBe(true);
      expect(byKind.map((row) => row.targetId)).toContain("report-7");

      // Both keys at once, and the combination is the narrower answer rather than either half.
      const both = await withTenantSession(handle, scopeA(), (session) =>
        listAuditEvents(session, { targetType: "export", targetId: campaignTarget }),
      );
      expect(both).toEqual([]);
    });

    it("shows another tenant nothing at all", async () => {
      const asStranger = await withTenantSession(handle, scopeB(), (session) => listAuditEvents(session));
      expect(asStranger).toEqual([]);
      const byId = await withTenantSession(handle, scopeB(), (session) =>
        listAuditEvents(session, { targetId: campaignTarget }),
      );
      expect(byId).toEqual([]);
    });

    it("stops at a hundred entries rather than returning the whole history", async () => {
      await withTenantSession(handle, scopeBulk(), (session) =>
        session.query(
          `insert into audit_event (organization_id, workspace_id, action, target_type)
           select $1, $2, 'bulk.probe', 'bulk' from generate_series(1, 105)`,
          [tenants.orgA, tenants.wsBulk],
        ),
      );

      const listed = await withTenantSession(handle, scopeBulk(), (session) => listAuditEvents(session));
      expect(listed).toHaveLength(100);
      // The cap is a read limit, not a filter that hides the rest of the table from a count.
      expect(await countFor(tenants.wsBulk)).toBe(105);
    });
  });

  describe("the table keeps its guarantees", () => {
    it("names every constraint the audit table declares", async () => {
      const { rows } = await handle.pool.query<{ conname: string; contype: string }>(
        `select c.conname, c.contype from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname = 'audit_event'
            and c.contype in ('c', 'f')
            and c.conname not like '%_notnull'
          order by c.conname`,
      );
      expect(rows.map((row) => row.conname)).toEqual([
        "audit_event_action_not_blank",
        "audit_event_actor_user_id_app_user_id_fk",
        "audit_event_scope_fk",
      ]);
      for (const row of rows) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.conname);
    });

    it("gives the application role no way to rewrite or delete an entry", async () => {
      const { rows } = await handle.pool.query<{ insert: string; update: string; delete: string }>(
        `select has_column_privilege('scalevia_app', 'audit_event', 'action', 'INSERT')::text as insert,
                has_table_privilege('scalevia_app', 'audit_event', 'UPDATE')::text as update,
                has_table_privilege('scalevia_app', 'audit_event', 'DELETE')::text as delete`,
      );
      expect(rows[0]).toEqual({ insert: "true", update: "false", delete: "false" });
    });
  });
});
