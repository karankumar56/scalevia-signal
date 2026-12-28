import { randomUUID } from "node:crypto";
import { closeDatabase, createDatabase, type Database } from "@scalevia/database";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "@scalevia/database/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiApp } from "../bootstrap";
import { loadApiConfig, type ApiConfig } from "../config/api-config";
import { accessToken, testVerifier } from "../test-support";

/**
 * The signed-in routes over real HTTP, against the real database.
 *
 * This is the suite that proves the guard is actually attached. A unit test on `SessionGuard` can show what it
 * decides; only a request through the framework shows that a route someone forgot to protect is protected
 * anyway, because the guard is global and the absence of an opt-out is the rule. Every assertion here is
 * therefore made against a response from the listening socket, with the envelope checked alongside the status.
 *
 * Accounts are minted with real tokens signed by the test secret, so the whole chain runs: header parsing,
 * HMAC verification, claim validation, `app_user` provisioning, the status gate, then the row-level-security
 * read behind `/auth/workspaces`. Substituting any one of those with a stub would leave the interesting
 * failures — a token accepted that should not be, a row created for the wrong subject — untested.
 */

loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase("api-auth", "session resolution, the status gate, and the workspace listing");

const runId = randomUUID().slice(0, 8);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Json = Record<string, unknown>;
type Envelope = {
  code: string;
  message: string;
  status: number;
  requestId: string;
  retryable: boolean;
  details?: { path: string; issue: string }[];
};

const config = (): ApiConfig =>
  loadApiConfig({
    NODE_ENV: "test",
    API_LOG_LEVEL: "silent",
    API_PORT: "0",
    API_HOST: "127.0.0.1",
  });

describe.skipIf(!enabled)("auth routes over http", { timeout: 60_000 }, () => {
  let database: Database;
  let base = "";
  let stop: () => Promise<void>;

  const users = {
    suspended: randomUUID(),
    deletedStatus: randomUUID(),
    erased: randomUUID(),
    takenEmailOwner: randomUUID(),
    memberA: randomUUID(),
    memberB: randomUUID(),
  };
  const orgs = { a: randomUUID(), b: randomUUID() };
  const workspaces = { a1: randomUUID(), b1: randomUUID() };
  const emails = {
    taken: `taken-${runId}@example.test`,
    memberA: `member-a-${runId}@example.test`,
    memberB: `member-b-${runId}@example.test`,
  };
  const subjects = {
    takenOwner: randomUUID(),
    memberA: randomUUID(),
    memberB: randomUUID(),
  };

  const call = async (
    path: string,
    token?: string,
  ): Promise<{ status: number; json: Json; error: Envelope; headers: Headers }> => {
    const response = await fetch(`${base}${path}`, {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    });
    const json = (await response.json()) as Json;
    return {
      status: response.status,
      json,
      error: json.error as Envelope,
      headers: response.headers,
    };
  };

  const signIn = async (path: string, claims: Record<string, unknown> = {}) =>
    call(path, accessToken({ sub: randomUUID(), email: `probe-${runId}-${randomUUID().slice(0, 8)}@example.test`, ...claims }));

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
        "($1,$2,$3,'suspended',null),($4,$5,$6,'deleted',null),($7,$8,$9,'active',now())," +
        "($10,$11,$12,'active',null),($13,$14,$15,'active',null),($16,$17,$18,'active',null)",
      [
        users.suspended,
        randomUUID(),
        `suspended-${runId}@example.test`,
        users.deletedStatus,
        randomUUID(),
        `deleted-status-${runId}@example.test`,
        users.erased,
        randomUUID(),
        `erased-${runId}@example.test`,
        users.takenEmailOwner,
        subjects.takenOwner,
        emails.taken,
        users.memberA,
        subjects.memberA,
        emails.memberA,
        users.memberB,
        subjects.memberB,
        emails.memberB,
      ],
    );
    await database.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3),($4,$5,$6)",
      [orgs.a, `Auth Test A ${runId}`, `auth-a-${runId}`, orgs.b, `Auth Test B ${runId}`, `auth-b-${runId}`],
    );
    await database.pool.query(
      "insert into workspace (id, organization_id, name, slug, is_default) values " +
        "($1,$2,$3,$4,true),($5,$6,$7,$8,false)",
      [
        workspaces.a1,
        orgs.a,
        `Workspace A1 ${runId}`,
        `workspace-a1-${runId}`,
        workspaces.b1,
        orgs.b,
        `Workspace B1 ${runId}`,
        `workspace-b1-${runId}`,
      ],
    );
    await database.pool.query(
      "insert into membership (id, organization_id, user_id, role) values " +
        "($1,$2,$3,'owner'),($4,$5,$6,'administrator')",
      [randomUUID(), orgs.a, users.memberA, randomUUID(), orgs.b, users.memberB],
    );
    await database.pool.query(
      "insert into workspace_member (organization_id, workspace_id, user_id) values ($1,$2,$3),($4,$5,$6)",
      [orgs.a, workspaces.a1, users.memberA, orgs.b, workspaces.b1, users.memberB],
    );
  });

  afterAll(async () => {
    await stop?.();
    if (database === undefined) return;
    try {
      // Cleanup keys on the run tag in the email as well as the fixture ids: a passing test has minted
      // accounts nobody inserted, and a GoTrue subject carries no marker to search for.
      await database.pool.query(
        "delete from app_user where id = any($1::uuid[]) or lower(email) like $2",
        [
          [users.suspended, users.deletedStatus, users.erased, users.takenEmailOwner, users.memberA, users.memberB],
          `%${runId}%`,
        ],
      );
      await database.pool.query("delete from workspace where organization_id = any($1::uuid[])", [
        [orgs.a, orgs.b],
      ]);
      await database.pool.query("delete from organization where id = any($1::uuid[])", [[orgs.a, orgs.b]]);
    } finally {
      await closeDatabase(database);
    }
  });

  describe("every route without a session", () => {
    it.each(["/auth/me", "/auth/workspaces", `/auth/workspaces/${workspaces.a1}`])(
      "refuses %s before it reads anything",
      async (path) => {
        const { status, error, headers } = await call(path);
        expect(status).toBe(401);
        expect(error.code).toBe("unauthorized");
        expect(error.retryable).toBe(false);
        // The refusal names the rule and carries the provider's code, which is how a client tells "sign in"
        // from "the provider was unreachable" without parsing prose.
        expect(error.details).toEqual([{ path: "authorization", issue: "token_missing" }]);
        expect(error.requestId).toBe(headers.get("x-request-id"));
      },
    );

    it("provisions no account for a caller who never verified", async () => {
      const before = await database.pool.query(
        "select count(*)::int as count from app_user where lower(email) like $1",
        [`%${runId}%`],
      );
      await call("/auth/me");
      await call("/auth/me", "Bearer garbage");
      const after = await database.pool.query(
        "select count(*)::int as count from app_user where lower(email) like $1",
        [`%${runId}%`],
      );
      expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
    });
  });

  describe("a verified session", () => {
    it("creates the account on first sign-in and reports it back", async () => {
      const subject = randomUUID();
      const email = `Fresh-${runId}-${subject.slice(0, 8)}@Example.test`;
      const response = await call("/auth/me", accessToken({ sub: subject, email }));
      expect(response.status).toBe(200);
      expect(response.json).toEqual({
        userId: expect.stringMatching(UUID),
        email: email.toLowerCase(),
        emailVerified: true,
        status: "active",
      });
      expect(response.headers.get("cache-control")).toContain("no-store");

      const stored = await database.pool.query(
        "select id, email, status from app_user where identity_subject = $1",
        [subject],
      );
      expect(stored.rowCount).toBe(1);
      expect(stored.rows[0]).toMatchObject({ id: response.json.userId, email: email.toLowerCase() });
    });

    it("keeps an unverified first sign-in reachable, and says so", async () => {
      const subject = randomUUID();
      const response = await signIn("/auth/me", {
        sub: subject,
        email: `unverified-${runId}-${subject.slice(0, 8)}@example.test`,
        email_verified: false,
      });
      // 200 rather than 403: the screen that finishes verification is served by these routes, so refusing the
      // session here would leave a new account with no way to become usable.
      expect(response.status).toBe(200);
      expect(response.json).toMatchObject({ status: "pending_verification", emailVerified: false });
    });

    it("refuses an existing account that presents another person's address", async () => {
      // The email inside a session is information, not a key: this request verifies as member A and can only
      // ever resolve to A's row. What must not happen is A being renamed onto B's address, because the
      // companies, leads and deals behind that address are B's. The unique index refuses the rename, and the
      // caller is told an administrator has to decide — never silently merged.
      const response = await call("/auth/me", accessToken({ sub: subjects.memberA, email: emails.memberB }));
      expect(response.status).toBe(409);
      expect(response.error.code).toBe("conflict");

      const rows = await database.pool.query(
        "select id, lower(email) as email from app_user where id = any($1::uuid[]) order by email",
        [[users.memberA, users.memberB]],
      );
      expect(rows.rows).toEqual([
        { id: users.memberA, email: emails.memberA },
        { id: users.memberB, email: emails.memberB },
      ]);
    });
  });

  describe("an account that may not act", () => {
    const tokenFor = async (userId: string): Promise<string> => {
      const row = await database.pool.query(
        "select identity_subject, email from app_user where id = $1",
        [userId],
      );
      return accessToken({ sub: String(row.rows[0]?.identity_subject), email: String(row.rows[0]?.email) });
    };

    it("refuses a suspended account with 403 and keeps the session", async () => {
      const { status, error } = await call("/auth/me", await tokenFor(users.suspended));
      expect(status).toBe(403);
      expect(error.code).toBe("forbidden");
      expect(error.retryable).toBe(false);
      expect(error.message).toContain("suspended");
    });

    it("refuses an account marked deleted with 401, which is the client's sign-out instruction", async () => {
      const { status, error } = await call("/auth/me", await tokenFor(users.deletedStatus));
      expect(status).toBe(401);
      expect(error.code).toBe("unauthorized");
    });

    it("refuses an erased account through the provisioning step rather than the status gate", async () => {
      const { status, error } = await call("/auth/me", await tokenFor(users.erased));
      expect(status).toBe(401);
      expect(error.message).toContain("deleted");
    });

    it("refuses to merge two identities that claim one address", async () => {
      // A second subject presenting the owner's email: linking it would hand the newcomer everything the
      // original account accumulated, so the sign-in is refused and the existing row is left alone.
      const { status, error } = await call("/auth/me", accessToken({ sub: randomUUID(), email: emails.taken }));
      expect(status).toBe(409);
      expect(error.code).toBe("conflict");
      expect(error.message).toContain("administrator");

      const rows = await database.pool.query(
        "select identity_subject from app_user where lower(email) = $1",
        [emails.taken.toLowerCase()],
      );
      expect(rows.rowCount).toBe(1);
      expect(rows.rows[0]?.identity_subject).toBe(subjects.takenOwner);
    });
  });

  describe("the workspace listing", () => {
    it("returns only the workspaces the caller was granted", async () => {
      const response = await call("/auth/workspaces", accessToken({ sub: subjects.memberA, email: emails.memberA }));
      expect(response.status).toBe(200);
      const entries = response.json.workspaces as { workspaceId: string; role: string; organizationId: string }[];
      expect(entries.map((entry) => entry.workspaceId)).toEqual([workspaces.a1]);
      expect(entries[0]).toMatchObject({ organizationId: orgs.a, role: "owner" });
    });

    it("answers an account with no grants with an empty list, not an error", async () => {
      const response = await signIn("/auth/workspaces");
      expect(response.status).toBe(200);
      expect(response.json.workspaces).toEqual([]);
    });

    it("opens a granted workspace by id", async () => {
      const response = await call(
        `/auth/workspaces/${workspaces.a1}`,
        accessToken({ sub: subjects.memberA, email: emails.memberA }),
      );
      expect(response.status).toBe(200);
      expect(response.json).toMatchObject({
        workspaceId: workspaces.a1,
        organizationId: orgs.a,
        slug: `workspace-a1-${runId}`,
        role: "owner",
        archivedAt: null,
      });
    });

    it("answers another tenant's workspace exactly as it answers one that does not exist", async () => {
      const asB = accessToken({ sub: subjects.memberB, email: emails.memberB });
      const stranger = await call(`/auth/workspaces/${workspaces.a1}`, asB);
      const missing = await call(`/auth/workspaces/${randomUUID()}`, asB);
      expect(stranger.status).toBe(404);
      expect(missing.status).toBe(404);
      // Same code and the same sentence: a distinguishable 403 would confirm which workspace ids are real.
      expect(stranger.error.code).toBe("not_found");
      expect(missing.error.code).toBe("not_found");
      expect(stranger.error.message).toBe(missing.error.message);
    });

    it("refuses a malformed identifier without a database error", async () => {
      const response = await call(
        "/auth/workspaces/not-a-uuid",
        accessToken({ sub: subjects.memberA, email: emails.memberA }),
      );
      expect(response.status).toBe(404);
      expect(response.error.code).toBe("not_found");
    });
  });
});
