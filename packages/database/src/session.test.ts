import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asOrganizationId, asUserId, asWorkspaceId, type TenantScope } from "@scalevia/shared";
import { applyMigrations, closeDatabase, createDatabase, type Database } from "./client";
import {
  assertTenantScope,
  TENANT_ROLE,
  TenantScopeError,
  withTenantSession,
  type TenantSession,
} from "./session";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "./test-support";

/**
 * Behaviour of the session layer that every repository call will go through.
 *
 * `tenant-isolation.test.ts` proves the database enforces the policies. This file proves the *code*
 * reaches them: that a commit is a commit, a throw is a rollback, the connection really changes role,
 * and — the one that would be a catastrophic bug rather than a test failure — that no tenant claim
 * survives on a pooled connection for the next borrower.
 */
loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase(
  "tenant-session",
  "the commit, rollback and claim-carryover behaviour of the session layer",
);

const runId = randomUUID().slice(0, 8);
let handle: Database;

const tenants = { orgC: "", wsC: "", orgD: "", wsD: "" };
/** Hoisted because the claim-carryover test has to name the identity it put into the session. */
const userC = randomUUID();
const createdEvidence: string[] = [];
const createdUsers: string[] = [];
const createdWorkspaces: string[] = [];
const createdOrganizations: string[] = [];

/** Builds a scope without the brand checks, so the boundary validation itself is what gets tested. */
const scopeOf = (organizationId: unknown, workspaceId: unknown): TenantScope =>
  ({ organizationId, workspaceId }) as unknown as TenantScope;

const scopeC = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgC),
  workspaceId: asWorkspaceId(tenants.wsC),
});
const scopeD = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgD),
  workspaceId: asWorkspaceId(tenants.wsD),
});
/** The same scope with an identity attached, for proving the third claim behaves like the other two. */
const scopeCAs = (): TenantScope => ({ ...scopeC(), userId: asUserId(userC) });

const evidenceInsert =
  `insert into evidence_record
     (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at,
      excerpt, field_name, data_status, confidence_bps)
   values ($1,$2,$3,$4,'Session test fixture','crawl',now(),$5,'website','confirmed',8000)
   returning id`;

const addEvidenceThroughSession = async (
  session: TenantSession,
  slug: string,
  excerpt: string,
): Promise<string> => {
  const rows = await session.query<{ id: string }>(evidenceInsert, [
    session.scope.organizationId,
    session.scope.workspaceId,
    `https://${slug}-${runId}.example.test/page`,
    `${slug}-${runId}.example.test`,
    excerpt,
  ]);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("insert returned no id");
  createdEvidence.push(id);
  return id;
};

const excerptCount = async (excerpt: string): Promise<number> => {
  const { rows } = await handle.pool.query(
    "select id from evidence_record where excerpt = $1",
    [excerpt],
  );
  return (rows as { id: string }[]).length;
};

describe("tenant scope validation", () => {
  it("accepts a well-formed pair", () => {
    expect(() => assertTenantScope(scopeOf(randomUUID(), randomUUID()))).not.toThrow();
  });

  it("refuses a name where an organization id is expected", () => {
    expect(() => assertTenantScope(scopeOf("acme", randomUUID()))).toThrow(/organizationId/);
  });

  it("refuses an empty workspace id", () => {
    expect(() => assertTenantScope(scopeOf(randomUUID(), ""))).toThrow(TenantScopeError);
  });

  it("refuses a value that is not a string at all", () => {
    expect(() => assertTenantScope(scopeOf(randomUUID(), 42))).toThrow(/workspaceId/);
  });

  it("refuses the opaque-but-not-UUID form the shared brand would allow", () => {
    expect(() => assertTenantScope(scopeOf("user_acme_1", "user_acme_1"))).toThrow(TenantScopeError);
  });

  it("refuses an identity claim that is not a UUID, while an absent one stays legal", () => {
    // Migration 0008 keys the membership policies on this claim. A caller-chosen string reaching
    // set_config would turn a broken authorisation into a session that reads somebody else's access map.
    expect(() =>
      assertTenantScope({
        ...scopeOf(randomUUID(), randomUUID()),
        userId: "user_acme_1",
      } as unknown as TenantScope),
    ).toThrow(/userId/);
    expect(() =>
      assertTenantScope({
        organizationId: asOrganizationId(randomUUID()),
        workspaceId: asWorkspaceId(randomUUID()),
        userId: asUserId(randomUUID()),
      }),
    ).not.toThrow();
  });
});

describe.skipIf(!enabled)("tenant sessions on the real database", { timeout: 20_000 }, () => {
  beforeAll(async () => {
    handle = createDatabase();
    await applyMigrations(handle);

    tenants.orgC = randomUUID();
    tenants.wsC = randomUUID();
    tenants.orgD = randomUUID();
    tenants.wsD = randomUUID();
    createdOrganizations.push(tenants.orgC, tenants.orgD);
    createdWorkspaces.push(tenants.wsC, tenants.wsD);
    createdUsers.push(userC);

    await handle.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3), ($4,$5,$6)",
      [
        tenants.orgC,
        `Session Test C ${runId}`,
        `session-c-${runId}`,
        tenants.orgD,
        `Session Test D ${runId}`,
        `session-d-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into workspace (id, organization_id, name, slug, is_default) values ($1,$2,$3,$4,true), ($5,$6,$7,$8,true)",
      [
        tenants.wsC,
        tenants.orgC,
        `Workspace C ${runId}`,
        `workspace-c-${runId}`,
        tenants.wsD,
        tenants.orgD,
        `Workspace D ${runId}`,
        `workspace-d-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into app_user (id, identity_subject, email, status) values ($1,$2,$3,'active')",
      [userC, `session-c-${runId}@subject.test`, `session-c-${runId}@example.test`],
    );
    await handle.pool.query(
      "insert into membership (organization_id, user_id, role) values ($1,$2,'owner')",
      [tenants.orgC, userC],
    );
  });

  afterAll(async () => {
    if (handle === undefined) return;
    const client = await handle.pool.connect();
    try {
      await client.query("begin");
      await client.query("set local app.audit_mutation = 'on'");
      await client.query("delete from evidence_record where id = any($1::uuid[])", [createdEvidence]);
      await client.query("delete from membership where organization_id = any($1::uuid[])", [
        [tenants.orgC, tenants.orgD],
      ]);
      await client.query("delete from app_user where id = any($1::uuid[])", [createdUsers]);
      await client.query("delete from workspace where id = any($1::uuid[])", [createdWorkspaces]);
      await client.query("delete from organization where id = any($1::uuid[])", [createdOrganizations]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(handle);
    }
  });

  it("commits what the body wrote, so a later session reads it", async () => {
    const excerpt = `Committed by session ${runId}`;
    await withTenantSession(handle, scopeC(), async (session) => {
      await addEvidenceThroughSession(session, "committed", excerpt);
    });

    expect(await excerptCount(excerpt)).toBe(1);

    const readable = await withTenantSession(handle, scopeC(), (session) =>
      session.query<{ excerpt: string }>("select excerpt from evidence_record"),
    );
    expect(readable.map((row) => row.excerpt)).toContain(excerpt);
  });

  it("rolls back a body that throws, and the original error still surfaces", async () => {
    const excerpt = `Rolled back by session ${runId}`;
    await expect(
      withTenantSession(handle, scopeC(), async (session) => {
        await addEvidenceThroughSession(session, "rolled-back", excerpt);
        throw new Error("the body failed on purpose");
      }),
    ).rejects.toThrow("the body failed on purpose");

    expect(await excerptCount(excerpt)).toBe(0);
  });

  it("switches to the restricted role while keeping the original login recorded", async () => {
    const view = await withTenantSession(handle, scopeC(), (session) =>
      session.query<{ login: string; session_login: string; superuser: boolean; org: string | null; ws: string | null }>(
        "select current_user as login, session_user as session_login, " +
          "exists (select 1 from pg_roles where rolname = current_user and rolsuper) as superuser, " +
          "public.current_organization_id()::text as org, public.current_workspace_id()::text as ws",
      ),
    );
    const claim = view[0];
    expect(claim?.login).toBe(TENANT_ROLE);
    expect(claim?.session_login).not.toBe(TENANT_ROLE);
    // If this were false the policies would not be running at all, and every assertion below
    // would pass for the wrong reason.
    expect(claim?.superuser).toBe(false);
    expect(claim?.org).toBe(tenants.orgC);
    expect(claim?.ws).toBe(tenants.wsC);
  });

  it("hides another tenant's committed rows from a scoped session", async () => {
    const privateToC = `Private to C ${runId}`;
    await withTenantSession(handle, scopeC(), async (session) => {
      await addEvidenceThroughSession(session, "private-c", privateToC);
    });

    const seenByD = await withTenantSession(handle, scopeD(), (session) =>
      session.query<{ excerpt: string; organization_id: string; workspace_id: string }>(
        "select excerpt, organization_id, workspace_id from evidence_record",
      ),
    );
    expect(seenByD.map((row) => row.excerpt)).not.toContain(privateToC);
    for (const row of seenByD) {
      expect(row.organization_id).toBe(tenants.orgD);
      expect(row.workspace_id).toBe(tenants.wsD);
    }
  });

  it("returns nothing for a scope that mixes an organization with another organization's workspace", async () => {
    const rows = await withTenantSession(
      handle,
      scopeOf(tenants.orgC, tenants.wsD),
      (session) => session.query("select id from evidence_record"),
    );
    expect(rows).toHaveLength(0);
  });

  it("refuses a forged write and leaves the pool usable afterwards", async () => {
    const forged = `Forged into D ${runId}`;
    await expect(
      withTenantSession(handle, scopeC(), (session) =>
        session.query(evidenceInsert, [
          tenants.orgD,
          tenants.wsD,
          `https://forged-${runId}.example.test/page`,
          `forged-${runId}.example.test`,
          forged,
        ]),
      ),
    ).rejects.toThrow();

    expect(await excerptCount(forged)).toBe(0);

    const recovered = await withTenantSession(handle, scopeC(), (session) =>
      session.query<{ one: number }>("select 1 as one"),
    );
    expect(recovered[0]?.one).toBe(1);
  });

  it("refuses a statement issued after the session ended", async () => {
    let escaped: TenantSession | undefined;
    await withTenantSession(handle, scopeC(), async (session) => {
      escaped = session;
    });
    if (escaped === undefined) throw new Error("the session was never captured");
    await expect(escaped.query("select 1")).rejects.toThrow(/already closed/);
  });

  it("does not carry a tenant claim into the next borrower of the connection", async () => {
    await withTenantSession(handle, scopeCAs(), async (session) => {
      await addEvidenceThroughSession(session, "leak-probe", `Leak probe ${runId}`);
    });

    // Every connection the pool is willing to hand out is inspected, so the one that ran the tenant
    // transaction is included regardless of which idle client is returned first.
    for (let attempt = 0; attempt < handle.config.poolMax + 2; attempt += 1) {
      const client = await handle.pool.connect();
      try {
        const { rows } = await client.query<{
          login: string;
          org: string | null;
          ws: string | null;
          user: string | null;
        }>(
          "select current_user as login, current_setting('app.organization_id', true) as org, " +
            "current_setting('app.workspace_id', true) as ws, " +
            "current_setting('app.user_id', true) as user",
        );
        const state = rows[0];
        expect(state?.org ?? "").not.toBe(tenants.orgC);
        expect(state?.ws ?? "").not.toBe(tenants.wsC);
        // A leaked identity claim is worse than a leaked tenant: the membership policies from migration
        // 0008 are keyed on it alone, so the next borrower would read a stranger's access map.
        expect(state?.user ?? "").not.toBe(userC);
        expect(state?.login).not.toBe(TENANT_ROLE);
      } finally {
        client.release();
      }
    }
  });

  it("settles the identity claim to an empty string when the caller has none", async () => {
    // A worker session has no user. `current_user_id()` must read NULL rather than inherit whatever the
    // provider's role settings or a previous statement established, or the identity policies would widen.
    const view = await withTenantSession(handle, scopeC(), (session) =>
      session.query<{ user: string | null; resolved: string | null }>(
        "select current_setting('app.user_id', true) as user, " +
          "public.current_user_id()::text as resolved",
      ),
    );
    expect(view[0]?.user).toBe("");
    expect(view[0]?.resolved).toBeNull();

    const claimed = await withTenantSession(handle, scopeCAs(), (session) =>
      session.query<{ user: string | null; resolved: string | null }>(
        "select current_setting('app.user_id', true) as user, " +
          "public.current_user_id()::text as resolved",
      ),
    );
    expect(claimed[0]?.user).toBe(userC);
    expect(claimed[0]?.resolved).toBe(userC);
  });
});
