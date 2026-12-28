import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asOrganizationId, asUserId, asWorkspaceId, type TenantScope } from "@scalevia/shared";
import { applyMigrations, closeDatabase, createDatabase, type Database } from "../client";
import { withTenantSession } from "../session";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "../test-support";
import {
  findWorkspaceAccess,
  IdentityAccountGoneError,
  IdentityEmailTakenError,
  listAccessibleWorkspaces,
  resolveSignedInUser,
  type VerifiedIdentity,
} from "./identity";

/**
 * Identity provisioning and the access map a signed-in person is built from.
 *
 * Two halves, and the split is the design: the account row and the "which workspaces may this
 * identity open" listing run on the owning connection because they happen before a tenant is chosen, while
 * the row-level-security policies from migration 0008 are what stop a *tenant session* from reading a
 * colleague's membership table or another organization's workspace list. A repository that gets the first
 * half wrong invents a user; one that gets the second wrong shows a stranger's data. Both are tested here
 * against the live server, because neither is testable against a mock of itself.
 */

loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase(
  "identity",
  "account provisioning, the email-collision refusal, and the identity-keyed read policies",
);

const runId = randomUUID().slice(0, 8);
let handle: Database;

const ids = {
  orgE: randomUUID(),
  orgF: randomUUID(),
  orgG: randomUUID(),
  wsE1: randomUUID(),
  wsE2: randomUUID(),
  wsE3: randomUUID(),
  wsF1: randomUUID(),
  wsF2: randomUUID(),
  wsG1: randomUUID(),
  personP: randomUUID(),
  personQ: randomUUID(),
  stranger: randomUUID(),
  // GoTrue issues a UUID per user, so the fixture stores one too. A readable pseudo-subject would make
  // every sign-in test fail on the shape check instead of on the behaviour it claims to cover.
  subjectP: randomUUID(),
  subjectQ: randomUUID(),
  subjectStranger: randomUUID(),
};

const subjectP = () => ids.subjectP;
const emailP = () => `Person.P-${runId}@Example.test`;

const scopeOf = (organizationId: string, workspaceId: string, userId?: string): TenantScope =>
  ({
    organizationId: asOrganizationId(organizationId),
    workspaceId: asWorkspaceId(workspaceId),
    ...(userId === undefined ? {} : { userId: asUserId(userId) }),
  }) as TenantScope;

const listWorkspacesAs = async (scope: TenantScope): Promise<string[]> =>
  withTenantSession(handle, scope, async (session) => {
    const rows = await session.query<{ id: string }>("select id from workspace order by created_at");
    return rows.map((row) => row.id);
  });

describe("the identity a sign-in may carry", () => {
  it("refuses a subject the provider could not have issued", async () => {
    // GoTrue mints UUIDs. Anything else means the token was never verified, and a row filed under a
    // caller-chosen subject is an account anybody can sign into.
    await expect(
      resolveSignedInUser(handle, {
        subject: `service:${runId}`,
        email: `whoever-${runId}@example.test`,
        emailVerified: true,
      }),
    ).rejects.toThrow(/not a UUID/);
  });

  it("refuses an identity with no usable email, rather than storing a blank one", async () => {
    const subject = randomUUID();
    const emails = [
      "",
      "   ",
      "no-at-sign",
      "two spaces@example.test",
      `a${"b".repeat(400)}@example.test`,
    ];
    for (const email of emails) {
      await expect(
        resolveSignedInUser(handle, { subject, email, emailVerified: true }),
      ).rejects.toThrow(/email address/);
    }
  });
});

describe.skipIf(!enabled)("identity provisioning and access on the real database", { timeout: 20_000 }, () => {
  beforeAll(async () => {
    handle = createDatabase();
    await applyMigrations(handle);

    const organizationInsert = "insert into organization (id, name, slug) values ";
    await handle.pool.query(
      `${organizationInsert}($1,$2,$3),($4,$5,$6),($7,$8,$9)`,
      [
        ids.orgE,
        `Identity Test E ${runId}`,
        `identity-e-${runId}`,
        ids.orgF,
        `Identity Test F ${runId}`,
        `identity-f-${runId}`,
        ids.orgG,
        `Identity Test G ${runId}`,
        `identity-g-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into workspace (id, organization_id, name, slug, is_default) values " +
        "($1,$2,$3,$4,true),($5,$6,$7,$8,false),($9,$10,$11,$12,false)," +
        "($13,$14,$15,$16,true),($17,$18,$19,$20,false),($21,$22,$23,$24,true)",
      [
        ids.wsE1,
        ids.orgE,
        `Workspace E1 ${runId}`,
        `workspace-e1-${runId}`,
        ids.wsE2,
        ids.orgE,
        `Workspace E2 ${runId}`,
        `workspace-e2-${runId}`,
        ids.wsE3,
        ids.orgE,
        `Workspace E3 ${runId}`,
        `workspace-e3-${runId}`,
        ids.wsF1,
        ids.orgF,
        `Workspace F1 ${runId}`,
        `workspace-f1-${runId}`,
        ids.wsF2,
        ids.orgF,
        `Workspace F2 ${runId}`,
        `workspace-f2-${runId}`,
        ids.wsG1,
        ids.orgG,
        `Workspace G1 ${runId}`,
        `workspace-g1-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into app_user (id, identity_subject, email, status) values " +
        "($1,$2,$3,'active'),($4,$5,$6,'active'),($7,$8,$9,'active')",
      [
        ids.personP,
        ids.subjectP,
        `person-p-${runId}@example.test`,
        ids.personQ,
        ids.subjectQ,
        `person-q-${runId}@example.test`,
        ids.stranger,
        ids.subjectStranger,
        `stranger-${runId}@example.test`,
      ],
    );

    const grantWorkspace = async (workspaceId: string, organizationId: string, userId: string) =>
      handle.pool.query(
        "insert into workspace_member (organization_id, workspace_id, user_id) values ($1,$2,$3)",
        [organizationId, workspaceId, userId],
      );

    // personP: two live grants inside organization E, none on E3, and a grant in F whose organization
    // membership is revoked — the shape that separates "has a row here" from "is allowed here".
    await handle.pool.query(
      "insert into membership (id, organization_id, user_id, role) values ($1,$2,$3,'owner'),($4,$5,$6,'viewer')",
      [randomUUID(), ids.orgE, ids.personP, randomUUID(), ids.orgF, ids.personP],
    );
    await handle.pool.query("update membership set revoked_at = now() where organization_id = $1", [
      ids.orgF,
    ]);
    // personQ shares organization E with personP; the stranger belongs to none of them.
    await handle.pool.query(
      "insert into membership (organization_id, user_id, role) values ($1,$2,'administrator'),($3,$4,'owner')",
      [ids.orgE, ids.personQ, ids.orgG, ids.stranger],
    );
    await grantWorkspace(ids.wsE1, ids.orgE, ids.personP);
    await grantWorkspace(ids.wsE2, ids.orgE, ids.personP);
    await grantWorkspace(ids.wsE1, ids.orgE, ids.personQ);
    await grantWorkspace(ids.wsF1, ids.orgF, ids.personP);
    await grantWorkspace(ids.wsF2, ids.orgF, ids.personP);
  });

  afterAll(async () => {
    if (handle === undefined) return;
    const client = await handle.pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "delete from workspace_member where user_id = any($1::uuid[])",
        [[ids.personP, ids.personQ, ids.stranger]],
      );
      await client.query("delete from membership where user_id = any($1::uuid[])", [
        [ids.personP, ids.personQ, ids.stranger],
      ]);
      // Sign-ins in this suite mint accounts the fixture never inserted, and a GoTrue subject is an opaque
      // UUID with no run tag in it, so cleanup keys on the email suffix plus the three fixture ids.
      // `app_user` cascades to membership and workspace_member; deleting those first keeps a failure here
      // from leaving a grant that the next suite reads as its own.
      await client.query(
        "delete from app_user where id = any($1::uuid[]) or lower(email) like $2",
        [[ids.personP, ids.personQ, ids.stranger], `%${runId}%`],
      );
      await client.query("delete from workspace where organization_id = any($1::uuid[])", [
        [ids.orgE, ids.orgF, ids.orgG],
      ]);
      await client.query("delete from organization where id = any($1::uuid[])", [
        [ids.orgE, ids.orgF, ids.orgG],
      ]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(handle);
    }
  });

  it("provisions an account from a verified sign-in, lower-casing the address it stores", async () => {
    const resolved = await resolveSignedInUser(handle, {
      subject: randomUUID(),
      email: `Fresh-${runId}@Example.test`,
      emailVerified: true,
    });
    expect(resolved.created).toBe(true);
    expect(resolved.status).toBe("active");
    expect(resolved.emailVerified).toBe(true);

    const { rows } = await handle.pool.query(
      "select email, email_verified_at, last_sign_in_at from app_user where id = $1",
      [resolved.id],
    );
    const stored = rows[0] as { email: string; email_verified_at: Date; last_sign_in_at: Date };
    // The unique index is on lower(email); storing what the token said would let two spellings of one
    // address create two accounts.
    expect(stored.email).toBe(`fresh-${runId}@example.test`);
    expect(stored.email_verified_at).toBeInstanceOf(Date);
    expect(stored.last_sign_in_at).toBeInstanceOf(Date);
  });

  it("returns the same account on the next sign-in instead of a second row", async () => {
    const identity: VerifiedIdentity = { subject: subjectP(), email: emailP(), emailVerified: true };
    const first = await resolveSignedInUser(handle, identity);
    const second = await resolveSignedInUser(handle, identity);
    // personP's row exists before any sign-in runs, which is the case that matters: resolving an identity
    // must find the account the schema already has rather than create a parallel one.
    expect(first.created).toBe(false);
    expect(first.id).toBe(asUserId(ids.personP));
    expect(second.id).toBe(first.id);

    const { rows } = await handle.pool.query("select count(*)::int as n from app_user where identity_subject = $1", [
      subjectP(),
    ]);
    expect((rows[0] as { n: number }).n).toBe(1);
  });

  it("refreshes the email and leaves the identity alone", async () => {
    const moved = `moved-${runId}@example.test`;
    const resolved = await resolveSignedInUser(handle, {
      subject: subjectP(),
      email: moved,
      emailVerified: true,
    });
    expect(resolved.email).toBe(moved);
    const { rows } = await handle.pool.query("select identity_subject from app_user where id = $1", [
      resolved.id,
    ]);
    expect((rows[0] as { identity_subject: string }).identity_subject).toBe(subjectP());
  });

  it("never un-verifies an account because one token omitted the claim", async () => {
    const before = await handle.pool.query("select email_verified_at from app_user where id = $1", [
      ids.personP,
    ]);
    const stamp = (before.rows[0] as { email_verified_at: Date }).email_verified_at;
    expect(stamp).toBeInstanceOf(Date);

    const again = await resolveSignedInUser(handle, {
      subject: subjectP(),
      email: `person-p-${runId}@example.test`,
      emailVerified: false,
    });
    expect(again.emailVerified).toBe(true);
    const after = await handle.pool.query("select email_verified_at, status from app_user where id = $1", [
      ids.personP,
    ]);
    const row = after.rows[0] as { email_verified_at: Date; status: string };
    expect(row.email_verified_at.getTime()).toBe(stamp.getTime());
    expect(row.status).toBe("active");
  });

  it("lifts pending_verification only when the provider says verified", async () => {
    const subject = randomUUID();
    const pending = await resolveSignedInUser(handle, {
      subject,
      email: `pending-${runId}@example.test`,
      emailVerified: false,
    });
    expect(pending.status).toBe("pending_verification");
    expect(pending.emailVerified).toBe(false);

    const verified = await resolveSignedInUser(handle, {
      subject,
      email: `pending-${runId}@example.test`,
      emailVerified: true,
    });
    expect(verified.status).toBe("active");
    expect(verified.emailVerified).toBe(true);
    expect(verified.id).toBe(pending.id);
  });

  it("does not treat a successful sign-in as an appeal against a suspension", async () => {
    await handle.pool.query("update app_user set status = 'suspended' where id = $1", [ids.personQ]);
    const resolved = await resolveSignedInUser(handle, {
      subject: ids.subjectQ,
      email: `person-q-${runId}@example.test`,
      emailVerified: true,
    });
    expect(resolved.status).toBe("suspended");
    expect(resolved.id).toBe(asUserId(ids.personQ));
    await handle.pool.query("update app_user set status = 'active' where id = $1", [ids.personQ]);
  });

  it("refuses a deleted account and stores nothing for it", async () => {
    await handle.pool.query(
      "update app_user set deleted_at = now(), status = 'deleted' where id = $1",
      [ids.stranger],
    );
    const before = await handle.pool.query("select last_sign_in_at from app_user where id = $1", [
      ids.stranger,
    ]);
    const previous = (before.rows[0] as { last_sign_in_at: Date | null }).last_sign_in_at;

    await expect(
      resolveSignedInUser(handle, {
        subject: ids.subjectStranger,
        email: `stranger-${runId}@example.test`,
        emailVerified: true,
      }),
    ).rejects.toThrow(IdentityAccountGoneError);

    const after = await handle.pool.query("select last_sign_in_at from app_user where id = $1", [
      ids.stranger,
    ]);
    const now = (after.rows[0] as { last_sign_in_at: Date | null }).last_sign_in_at;
    expect(now === null ? null : now.getTime()).toBe(previous === null ? null : previous.getTime());
  });

  it("refuses a second identity claiming a taken address, and moves neither account", async () => {
    // This is the merge that must not happen quietly: re-pointing the existing row at the new subject
    // would hand a stranger everything the first owner researched.
    await expect(
      resolveSignedInUser(handle, {
        subject: randomUUID(),
        email: `person-q-${runId}@example.test`,
        emailVerified: true,
      }),
    ).rejects.toThrow(IdentityEmailTakenError);

    const owner = await handle.pool.query("select identity_subject from app_user where id = $1", [
      ids.personQ,
    ]);
    expect((owner.rows[0] as { identity_subject: string }).identity_subject).toBe(
      ids.subjectQ,
    );
    const created = await handle.pool.query("select count(*)::int as n from app_user where email = $1", [
      `person-q-${runId}@example.test`,
    ]);
    expect((created.rows[0] as { n: number }).n).toBe(1);
  });

  it("refuses an established account that presents another person's address", async () => {
    // The insert path above is the obvious collision. This is the one an existing account walks into: the
    // person changes their primary address at the provider to something that already belongs to a colleague,
    // and the update would silently rename a row inside another account's data. Found by the API suite, which
    // answered 500 for it — a raw `23505` with no named refusal to map.
    const before = await handle.pool.query("select email from app_user where id = $1", [ids.personP]);
    const own = (before.rows[0] as { email: string }).email;

    await expect(
      resolveSignedInUser(handle, {
        subject: subjectP(),
        email: `person-q-${runId}@example.test`,
        emailVerified: true,
      }),
    ).rejects.toThrow(IdentityEmailTakenError);

    const after = await handle.pool.query(
      "select id, email from app_user where id = any($1::uuid[])",
      [[ids.personP, ids.personQ]],
    );
    const emailOf = (id: string): string =>
      String((after.rows.find((row) => (row as { id: string }).id === id) as { email: string }).email);
    expect(emailOf(ids.personP)).toBe(own);
    expect(emailOf(ids.personQ)).toBe(`person-q-${runId}@example.test`);
  });

  it("lists the workspaces an account may open, on both access paths", async () => {
    const fromRepository = await listAccessibleWorkspaces(handle, asUserId(ids.personP));
    expect(fromRepository.map((row) => row.workspaceId).sort()).toEqual(
      [ids.wsE1, ids.wsE2].sort(),
    );
    expect(fromRepository.every((row) => row.role === "owner")).toBe(true);

    // The same answer from inside a tenant session, which is the point of migration 0008: the listing is
    // not a privilege the repository happens to hold, it is something the policies permit.
    const fromPolicies = await listWorkspacesAs(scopeOf(ids.orgE, ids.wsE1, ids.personP));
    expect(fromPolicies.sort()).toEqual([ids.wsE1, ids.wsE2].sort());
  });

  it("hides a workspace the identity has no grant on, and one whose membership was revoked", async () => {
    const visible = await listWorkspacesAs(scopeOf(ids.orgE, ids.wsE1, ids.personP));
    expect(visible).not.toContain(ids.wsE3);
    expect(visible).not.toContain(ids.wsF1);

    // personP holds live grants on both F workspaces but a revoked organization membership, so a session
    // scoped to F can only see the one it was pointed at — via workspace_self, never via the new policy.
    const inF = await listWorkspacesAs(scopeOf(ids.orgF, ids.wsF1, ids.personP));
    expect(inF).toEqual([ids.wsF1]);
  });

  it("grants nothing to a session that carries no identity, or a made-up one", async () => {
    const anonymous = await listWorkspacesAs(scopeOf(ids.orgE, ids.wsE1));
    expect(anonymous).toEqual([ids.wsE1]);

    const invented = await listWorkspacesAs(scopeOf(ids.orgE, ids.wsE1, randomUUID()));
    expect(invented).toEqual([ids.wsE1]);
  });

  it("admits a caller's own row into a tenant it has no membership in, and nothing else", async () => {
    // Organization G belongs to the stranger. The difference between these two sessions is exactly
    // `app_user_self`: the identity claim adds the caller's own row to a tenant that the organization
    // policy alone would show without them, and it adds no further account.
    const listed = async (userId?: string) =>
      withTenantSession(handle, scopeOf(ids.orgG, ids.wsG1, userId), async (session) =>
        session.query<{ id: string }>("select id from app_user"),
      ).then((rows) => rows.map((row) => row.id).sort());

    expect(await listed()).toEqual([ids.stranger].sort());
    expect(await listed(ids.personP)).toEqual([ids.personP, ids.stranger].sort());
  });

  it("keeps the organization policy as the way to read a colleague", async () => {
    // Inside their own organization a caller still sees the colleague, which is what a team list needs.
    // Accounts minted by the sign-in tests above have no membership row at all, so they stay invisible —
    // the identity policy widens reading to *your* row, never to a stranger's.
    const colleaguesInE = await withTenantSession(
      handle,
      scopeOf(ids.orgE, ids.wsE1, ids.personP),
      async (session) => session.query<{ id: string }>("select id from app_user"),
    );
    expect(colleaguesInE.map((row) => row.id).sort()).toEqual([ids.personP, ids.personQ].sort());
  });

  it("widens membership reading to the caller's own rows, and no further", async () => {
    const rows = await withTenantSession(
      handle,
      scopeOf(ids.orgE, ids.wsE1, ids.personP),
      async (session) =>
        session.query<{ role: string; user_id: string; organization_id: string }>(
          "select role, user_id, organization_id from membership",
        ),
    );
    const keyed = new Set(rows.map((row) => `${row.user_id}@${row.organization_id}`));
    // Migration 0001 already shows a member their colleagues inside the current organization. The new
    // policy adds personP's own row in organization F, which is what lets the application see the whole
    // shape of one person's access without a privileged read.
    expect([...keyed].sort()).toEqual(
      [
        `${ids.personP}@${ids.orgE}`,
        `${ids.personQ}@${ids.orgE}`,
        `${ids.personP}@${ids.orgF}`,
      ].sort(),
    );
    // The revoked row in F is still readable — the identity policy is about whose rows you may see, not
    // which grants are live. Nothing here reaches an organization the caller has never joined.
    expect(rows.some((row) => row.user_id === ids.stranger)).toBe(false);

    // Without an identity claim, the widening disappears. This is what keeps a background worker from
    // enumerating membership across tenants using a claim it was never given.
    const anonymous = await withTenantSession(
      handle,
      scopeOf(ids.orgE, ids.wsE1),
      async (session) =>
        session.query<{ user_id: string; organization_id: string }>(
          "select user_id, organization_id from membership",
        ),
    );
    expect(anonymous.map((row) => `${row.user_id}@${row.organization_id}`).sort()).toEqual(
      [`${ids.personP}@${ids.orgE}`, `${ids.personQ}@${ids.orgE}`].sort(),
    );
  });

  it("answers a named workspace with the role, or with nothing at all", async () => {
    const allowed = await findWorkspaceAccess(handle, asUserId(ids.personP), asWorkspaceId(ids.wsE2));
    expect(allowed?.organizationId).toBe(asOrganizationId(ids.orgE));
    expect(allowed?.role).toBe("owner");
    expect(allowed?.archivedAt).toBeNull();

    expect(await findWorkspaceAccess(handle, asUserId(ids.personP), asWorkspaceId(ids.wsE3))).toBeNull();
    expect(await findWorkspaceAccess(handle, asUserId(ids.personP), asWorkspaceId(ids.wsF1))).toBeNull();
    expect(await findWorkspaceAccess(handle, asUserId(ids.personQ), asWorkspaceId(ids.wsE2))).toBeNull();
  });

  it("refuses a workspace id that names no workspace, rather than inventing access", async () => {
    expect(
      await findWorkspaceAccess(handle, asUserId(ids.personP), asWorkspaceId(randomUUID())),
    ).toBeNull();
  });
});
