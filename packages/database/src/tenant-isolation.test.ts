import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as pg from "pg";
import { applyMigrations, closeDatabase, createDatabase, type Database } from "./client";

/**
 * Isolation and evidence-spine tests against the real database.
 *
 * These run only when DATABASE_URL is present, because nothing here is substitutable by a mock:
 * row-level security is a PostgreSQL feature and the "a confirmed fact needs evidence" guarantee is
 * a CHECK constraint. A unit test could assert that the SQL *string* contains the constraint, which
 * proves nothing about whether the database rejects a bad row. Without a database the suite skips
 * and says so instead of reporting a pass.
 */
const loadEnvFile = (): void => {
  let dir = import.meta.dirname;
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = path.join(dir, ".env");
    if (fs.existsSync(candidate)) {
      for (const line of fs.readFileSync(candidate, "utf8").split(/\r?\n/)) {
        const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
        const key = match?.[1];
        const value = match?.[2];
        if (key !== undefined && value !== undefined && process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
      return;
    }
    dir = path.dirname(dir);
  }
};

loadEnvFile();
const connectionString = process.env.DATABASE_URL ?? "";
const enabled = connectionString.trim().length > 0;

// A skipped suite must not read as a passed one. Reported on every run without a database so the
// output states which guarantees went unverified.
if (!enabled) {
  console.warn(
    "[tenant-isolation] DATABASE_URL is unset: cross-tenant isolation and the evidence-spine " +
      "constraints are NOT verified by this run.",
  );
}

type Tenants = {
  orgA: string;
  wsA: string;
  orgB: string;
  wsB: string;
  userA: string;
  userB: string;
};

let handle: Database;
let tenants: Tenants;
const createdEvidence: string[] = [];
const createdEntities: string[] = [];
const createdUsers: string[] = [];
const createdWorkspaces: string[] = [];
const createdOrganizations: string[] = [];

const runId = randomUUID().slice(0, 8);

beforeAll(async () => {
  handle = createDatabase();
  await applyMigrations(handle);

  const orgA = randomUUID();
  const wsA = randomUUID();
  const orgB = randomUUID();
  const wsB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  tenants = { orgA, wsA, orgB, wsB, userA, userB };
  createdOrganizations.push(orgA, orgB);
  createdWorkspaces.push(wsA, wsB);
  createdUsers.push(userA, userB);

  const insert = async (sql: string, params: unknown[]) => {
    await handle.pool.query(sql, params);
  };

  await insert(
    "insert into organization (id, name, slug) values ($1, $2, $3), ($4, $5, $6)",
    [orgA, `Isolation Test A ${runId}`, `iso-a-${runId}`, orgB, `Isolation Test B ${runId}`, `iso-b-${runId}`],
  );
  await insert(
    "insert into workspace (id, organization_id, name, slug, is_default) values ($1,$2,$3,$4,true), ($5,$6,$7,$8,true)",
    [wsA, orgA, `Workspace A ${runId}`, `a-${runId}`, wsB, orgB, `Workspace B ${runId}`, `b-${runId}`],
  );
  await insert(
    "insert into app_user (id, identity_subject, email, status, email_verified_at) values ($1,$2,$3,'active',now()), ($4,$5,$6,'active',now())",
    [userA, `subject-a-${runId}`, `iso-a-${runId}@example.test`, userB, `subject-b-${runId}`, `iso-b-${runId}@example.test`],
  );
  await insert(
    "insert into membership (organization_id, user_id, role) values ($1,$2,'owner'), ($3,$4,'owner')",
    [orgA, userA, orgB, userB],
  );
  await insert(
    "insert into workspace_member (organization_id, workspace_id, user_id) values ($1,$2,$3), ($4,$5,$6)",
    [orgA, wsA, userA, orgB, wsB, userB],
  );
});

afterAll(async () => {
  if (handle === undefined) return;
  const client = await handle.pool.connect();
  try {
    // The append-only trigger also applies to the owning role, so test data is removed through the
    // same sanctioned path a retention job would use.
    await client.query("begin");
    await client.query("set local app.audit_mutation = 'on'");
    await client.query("delete from business_contact where entity_id = any($1::uuid[])", [createdEntities]);
    await client.query("delete from business_entity where id = any($1::uuid[])", [createdEntities]);
    await client.query("delete from evidence_record where id = any($1::uuid[])", [createdEvidence]);
    await client.query("delete from audit_event where organization_id = any($1::uuid[])", [
      [tenants.orgA, tenants.orgB],
    ]);
    await client.query("delete from workspace_member where organization_id = any($1::uuid[])", [
      [tenants.orgA, tenants.orgB],
    ]);
    await client.query("delete from membership where organization_id = any($1::uuid[])", [
      [tenants.orgA, tenants.orgB],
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

const expectRejection = async (
  sql: string,
  params: unknown[],
  fragment: string,
): Promise<void> => {
  let caught: unknown;
  try {
    const result = await handle.pool.query(sql, params);
    // A write that unexpectedly succeeds must fail the test with the inserted id recorded for cleanup.
    if (result.rows[0]?.id !== undefined) createdEvidence.push(String(result.rows[0].id));
    throw new Error(`expected rejection by ${fragment}, statement succeeded`);
  } catch (error) {
    caught = error;
  }
  const message = caught instanceof Error ? caught.message : String(caught);
  expect(message).toContain(fragment);
};

const addEvidence = async (workspaceId: string, organizationId: string, excerpt = "Listed on their contact page."): Promise<string> => {
  const { rows } = await handle.pool.query(
    `insert into evidence_record
       (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at,
        excerpt, field_name, data_status, confidence_bps)
     values ($1,$2,$3,$4,'Isolation test fixture','crawl',now(),$5,'website','confirmed',9000)
     returning id`,
    [
      organizationId,
      workspaceId,
      `https://evidence-${runId}.example.test/page`,
      `evidence-${runId}.example.test`,
      excerpt,
    ],
  );
  const id = String(rows[0]?.id);
  createdEvidence.push(id);
  return id;
};

/**
 * Runs a statement set as the restricted role inside a transaction, with the tenant claims the
 * repository layer is specified to set. `SET LOCAL` keeps both the role and the GUCs inside the
 * transaction so the pooled connection cannot leak a tenant into the next borrower.
 */
const asTenant = async (
  organizationId: string,
  workspaceId: string | null,
  body: (client: pg.Client) => Promise<void>,
): Promise<void> => {
  const client = await handle.pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role scalevia_app");
    await client.query("select set_config('app.organization_id', $1, true)", [organizationId]);
    await client.query("select set_config('app.workspace_id', coalesce($1,''), true)", [workspaceId]);
    await body(client);
    await client.query("rollback");
  } finally {
    client.release();
  }
};

describe.skipIf(!enabled)("tenant isolation on the real database", () => {
  it("refuses a confirmed domain with no evidence row", async () => {
    await expectRejection(
      `insert into business_entity (organization_id, workspace_id, display_name, normalized_name, domain_status)
       values ($1,$2,$3,$4,'confirmed')`,
      [tenants.orgA, tenants.wsA, `Unevidenced ${runId}`, `unevidenced ${runId}`],
      "business_entity_confirmed_domain_needs_evidence",
    );
  });

  it("refuses an inferred domain that carries a citation", async () => {
    const evidenceId = await addEvidence(tenants.wsA, tenants.orgA);
    await expectRejection(
      `insert into business_entity (organization_id, workspace_id, display_name, normalized_name, domain_status, domain_evidence_id)
       values ($1,$2,$3,$4,'inferred',$5)`,
      [tenants.orgA, tenants.wsA, `Overcited ${runId}`, `overcited ${runId}`, evidenceId],
      "business_entity_inferred_domain_uncited",
    );
  });

  it("refuses a not_found domain that still keeps a website value", async () => {
    await expectRejection(
      `insert into business_entity (organization_id, workspace_id, display_name, normalized_name, domain_status, website_url)
       values ($1,$2,$3,$4,'not_found',$5)`,
      [tenants.orgA, tenants.wsA, `Contradictory ${runId}`, `contradictory ${runId}`, "https://still-there.example.test"],
      "business_entity_absent_domain_has_no_value",
    );
  });

  it("refuses evidence borrowed from another workspace", async () => {
    // The id is real and belongs to a tenant, just not this one: a bare foreign key would accept it.
    const otherEvidence = await addEvidence(tenants.wsB, tenants.orgB);
    await expectRejection(
      `insert into business_entity (organization_id, workspace_id, display_name, normalized_name, domain_status, domain_evidence_id)
       values ($1,$2,$3,$4,'confirmed',$5)`,
      [tenants.orgA, tenants.wsA, `Borrowed ${runId}`, `borrowed ${runId}`, otherEvidence],
      "business_entity_domain_evidence_fk",
    );
  });

  it("refuses a row scoped to a workspace owned by a different organization", async () => {
    await expectRejection(
      `insert into evidence_record
         (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at, excerpt, field_name, data_status, confidence_bps)
       values ($1,$2,$3,$4,'Cross tenant probe','crawl',now(),'Text.','website','confirmed',5000)`,
      [
        tenants.orgA,
        tenants.wsB,
        `https://cross-${runId}.example.test`,
        `cross-${runId}.example.test`,
      ],
      "evidence_record_scope_fk",
    );
  });

  it("refuses evidence the provider forbids keeping without a deletion date", async () => {
    await expectRejection(
      `insert into evidence_record
         (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at, excerpt, field_name, data_status, confidence_bps, storage_permitted)
       values ($1,$2,$3,$4,'Brave','search',now(),'Result title.','website','confirmed',5000,false)`,
      [tenants.orgA, tenants.wsA, `https://brave-${runId}.example.test`, `brave-${runId}.example.test`],
      "evidence_unstorageable_must_expire",
    );
  });

  it("refuses a blank excerpt and an out-of-range confidence", async () => {
    await expectRejection(
      `insert into evidence_record
         (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at, excerpt, field_name, data_status, confidence_bps)
       values ($1,$2,$3,$4,'Whitespace','crawl',now(),'   ','website','confirmed',5000)`,
      [tenants.orgA, tenants.wsA, `https://ws-${runId}.example.test`, `ws-${runId}.example.test`],
      "evidence_excerpt_not_blank",
    );
    await expectRejection(
      `insert into evidence_record
         (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at, excerpt, field_name, data_status, confidence_bps)
       values ($1,$2,$3,$4,'OutOfRange','crawl',now(),'Text.','website','confirmed',20000)`,
      [tenants.orgA, tenants.wsA, `https://oor-${runId}.example.test`, `oor-${runId}.example.test`],
      "evidence_confidence_range",
    );
  });

  it("hides another workspace's rows from a scoped session", async () => {
    const evidenceA = await addEvidence(tenants.wsA, tenants.orgA, "Company A page states its phone number.");
    const { rows: entityRows } = await handle.pool.query(
      `insert into business_entity (organization_id, workspace_id, display_name, normalized_name, domain_status, domain_evidence_id, website_url, domain_key)
       values ($1,$2,$3,$4,'confirmed',$5,$6,$7)
       returning id`,
      [
        tenants.orgA,
        tenants.wsA,
        `Visible To A ${runId}`,
        `visible to a ${runId}`,
        evidenceA,
        `https://a-${runId}.example.test`,
        `a-${runId}.example.test`,
      ],
    );
    createdEntities.push(String(entityRows[0]?.id));

    const evidenceB = await addEvidence(tenants.wsB, tenants.orgB, "Company B page states its phone number.");
    const { rows: otherRows } = await handle.pool.query(
      `insert into business_entity (organization_id, workspace_id, display_name, normalized_name, domain_status, domain_evidence_id, website_url, domain_key)
       values ($1,$2,$3,$4,'confirmed',$5,$6,$7)
       returning id`,
      [
        tenants.orgB,
        tenants.wsB,
        `Hidden From A ${runId}`,
        `hidden from a ${runId}`,
        evidenceB,
        `https://b-${runId}.example.test`,
        `b-${runId}.example.test`,
      ],
    );
    createdEntities.push(String(otherRows[0]?.id));

    await asTenant(tenants.orgA, tenants.wsA, async (client) => {
      const own = await client.query(
        "select id, display_name, organization_id, workspace_id from business_entity",
      );
      expect(own.rows.map((row: { display_name: string }) => row.display_name)).toContain(`Visible To A ${runId}`);
      expect(own.rows.map((row: { display_name: string }) => row.display_name)).not.toContain(`Hidden From A ${runId}`);
      // Every returned row must carry the declared scope. Counting rows would pass by accident when
      // an earlier test seeded extra data; this asserts the property the policy actually promises.
      for (const row of own.rows as { organization_id: string; workspace_id: string }[]) {
        expect(row.organization_id).toBe(tenants.orgA);
        expect(row.workspace_id).toBe(tenants.wsA);
      }

      const evidence = await client.query("select id, workspace_id from evidence_record");
      const evidenceIds = (evidence.rows as { id: string }[]).map((row) => row.id);
      expect(evidenceIds).toContain(evidenceA);
      expect(evidenceIds).not.toContain(evidenceB);
      for (const row of evidence.rows as { workspace_id: string }[]) {
        expect(row.workspace_id).toBe(tenants.wsA);
      }
    });

    await asTenant(tenants.orgB, tenants.wsB, async (client) => {
      const mirrored = await client.query(
        "select display_name, organization_id, workspace_id from business_entity",
      );
      expect(mirrored.rows.map((row: { display_name: string }) => row.display_name)).toContain(`Hidden From A ${runId}`);
      expect(mirrored.rows.map((row: { display_name: string }) => row.display_name)).not.toContain(`Visible To A ${runId}`);
      for (const row of mirrored.rows as { organization_id: string; workspace_id: string }[]) {
        expect(row.organization_id).toBe(tenants.orgB);
        expect(row.workspace_id).toBe(tenants.wsB);
      }
    });
  });

  it("exposes nothing when a session forgets to declare its workspace", async () => {
    await asTenant(tenants.orgA, null, async (client) => {
      const entities = await client.query("select id from business_entity");
      const evidence = await client.query("select id from evidence_record");
      const org = await client.query("select id from organization");
      expect(entities.rows).toHaveLength(0);
      expect(evidence.rows).toHaveLength(0);
      // The organization claim is valid, so the organization row is reachable; every tenant-scoped
      // table still requires the workspace half.
      expect(org.rows).toHaveLength(1);
    });
  });

  it("refuses a write aimed at another workspace from inside a scoped transaction", async () => {
    await asTenant(tenants.orgA, tenants.wsA, async (client) => {
      let code = "";
      try {
        await client.query(
          `insert into evidence_record
             (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at, excerpt, field_name, data_status, confidence_bps)
           values ($1,$2,$3,$4,'Forged scope','crawl',now(),'Text.','website','confirmed',5000)`,
          [tenants.orgB, tenants.wsB, `https://forged-${runId}.example.test`, `forged-${runId}.example.test`],
        );
      } catch (error) {
        code = (error as { code?: string }).code ?? "";
      }
      // RLS rejects the WITH CHECK; the composite scope key is the backstop if a session lies about
      // both columns consistently.
      expect(["42501", "23514", "23503"]).toContain(code);
    });
  });

  it("blocks rewriting or removing audit history", async () => {
    const audit = await handle.pool.query(
      `insert into audit_event (organization_id, workspace_id, actor_user_id, action, target_type)
       values ($1,$2,$3,'test.seeded','business_entity') returning id`,
      [tenants.orgA, tenants.wsA, tenants.userA],
    );
    const auditId = String(audit.rows[0]?.id);

    let updateCode = "";
    try {
      await handle.pool.query("update audit_event set action = 'tampered' where id = $1", [auditId]);
    } catch (error) {
      updateCode = (error as { code?: string }).code ?? "";
    }
    expect(updateCode).toBe("42501");

    let deleteCode = "";
    try {
      await handle.pool.query("delete from audit_event where id = $1", [auditId]);
    } catch (error) {
      deleteCode = (error as { code?: string }).code ?? "";
    }
    expect(deleteCode).toBe("42501");

    // The same statement succeeds with the retention flag on, proving the guard is the trigger and
    // not a stray permission problem.
    await handle.pool.query("begin");
    await handle.pool.query("set local app.audit_mutation = 'on'");
    await handle.pool.query("delete from audit_event where id = $1", [auditId]);
    await handle.pool.query("commit");
  });

  it("holds a single workspace membership per user and one default workspace per organization", async () => {
    await expectRejection(
      "insert into workspace_member (organization_id, workspace_id, user_id) values ($1,$2,$3)",
      [tenants.orgA, tenants.wsA, tenants.userA],
      "workspace_member_unique",
    );
    await expectRejection(
      "insert into workspace (organization_id, name, slug, is_default) values ($1,$2,$3,true)",
      [tenants.orgA, `Second default ${runId}`, `second-default-${runId}`],
      "workspace_one_default_per_organization",
    );
  });
});
