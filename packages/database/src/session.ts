import type { TenantScope } from "@scalevia/shared";
import type { QueryResultRow } from "pg";
import type { Database } from "./client";
import { classifyDatabaseError, DatabaseConstraintError } from "./constraint-errors";

/**
 * The role every application session runs as.
 *
 * Migration 0001 grants it privileges on the tenant tables without making it the owner, because a table
 * owner bypasses row-level security unless FORCE ROW LEVEL SECURITY is set. Connecting as the owning
 * role and skipping this switch would leave every policy in that migration unexecuted.
 */
export const TENANT_ROLE = "scalevia_app";

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Raised when a session cannot be given a trustworthy tenant scope. */
export class TenantScopeError extends Error {
  override readonly name = "TenantScopeError";
}

/**
 * Rejects a malformed scope at the boundary instead of letting the database interpret it.
 *
 * `TenantScope` comes from `@scalevia/shared`, where the repository layer, the API and the workers all
 * thread the same branded pair. What the database adds is the UUID rule: these ids are `uuid` columns, so
 * a value that is merely well-formed as an opaque token is still refused.
 *
 * `current_organization_id()` and `current_workspace_id()` turn anything non-UUID into SQL NULL, and a
 * NULL claim makes every policy return false. The query would then succeed with zero rows — identical
 * from the caller's side to a tenant that genuinely has no data. Failing here keeps that ambiguity out
 * of the product.
 */
export const assertTenantScope = (scope: TenantScope): void => {
  for (const field of ["organizationId", "workspaceId"] as const) {
    const value: unknown = scope[field];
    if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
      throw new TenantScopeError(
        `${field} must be a UUID before opening a tenant session. A malformed claim is read as NULL ` +
          "by the row-level security policies, which would return an empty result rather than an error.",
      );
    }
  }
  if (scope.userId !== undefined) {
    const value: unknown = scope.userId;
    if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
      throw new TenantScopeError(
        "userId must be a UUID or absent before opening a tenant session. The identity-keyed policies " +
          "from migration 0008 read a claim they cannot cast as NULL, which turns a broken authorisation " +
          "into an empty page that looks like a tenant with nothing in it.",
      );
    }
  }
};

/** A transaction bound to one tenant. The underlying client is deliberately not exposed. */
export type TenantSession = {
  readonly scope: TenantScope;
  query: <Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ) => Promise<Row[]>;
  execute: (sql: string, params?: readonly unknown[]) => Promise<number>;
  /** Tries one unit of work without letting its failure end the transaction. */
  attempt: <T>(body: (session: TenantSession) => Promise<T>) => Promise<AttemptOutcome<T>>;
};

/**
 * The result of {@link TenantSession.attempt}: the value, or the named refusal.
 *
 * The refusal is returned rather than thrown because the whole point is that the caller keeps going —
 * researching the next candidate must not depend on remembering to write a `try`. It is still typed, so
 * ignoring it is a visible choice rather than an absent signal.
 */
export type AttemptOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

/**
 * Raised when a body returned normally but the transaction it ran in had already aborted.
 *
 * Measured against the live server: after a rejected write, every later statement fails with `25P02`,
 * yet `commit` reports **no error** — PostgreSQL answers it with the command tag `ROLLBACK`. Without this
 * check a repository that caught a constraint failure would hand the caller a successful commit and store
 * nothing, which is a silently empty database rather than a bug anyone would notice.
 */
export class TenantCommitRefusedError extends Error {
  override readonly name = "TenantCommitRefusedError";
}

/**
 * Runs `body` inside a transaction scoped to one tenant, committing on success and rolling back on any
 * throw.
 *
 * Three things are asserted rather than assumed: the role actually changed, the claims round-tripped
 * through the server, and both happen inside `BEGIN` so `SET LOCAL` reverts them at the end. A pooled
 * connection that kept a tenant claim would hand the next borrower someone else's data, which is the
 * failure this function exists to make structurally impossible rather than merely unlikely.
 *
 * The identity claim is always written — an empty string when the caller has no user — so "nobody is
 * acting" is a fact this session established rather than a value the connection happened to be left with.
 *
 * Do not nest these. An inner call checks out a second connection, so concurrency at or above the pool
 * limit would block until the outer transaction finishes.
 *
 * A rejected write has to leave `body` by throwing. That is not a style preference: PostgreSQL aborts the
 * whole transaction at the first failure, and a `commit` issued afterwards succeeds while writing nothing.
 * `session.attempt` is the supported alternative when one refusal should be tolerated, because it undoes
 * only that unit of work inside a savepoint.
 */
export const withTenantSession = async <T>(
  handle: Database,
  scope: TenantScope,
  body: (session: TenantSession) => Promise<T>,
): Promise<T> => {
  assertTenantScope(scope);
  const claimedUserId = scope.userId ?? "";

  const client = await handle.pool.connect();
  let transactionOpen = false;
  let ended = false;
  let damagedBy: Error | undefined;

  /** Every statement goes through here, so a released or finished session cannot be used by accident. */
  const statement = async <Row extends QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }> => {
    if (ended) {
      throw new TenantScopeError(
        "This tenant session is already closed: its transaction committed or rolled back, so the " +
          "statement would run with no tenant claim and no transaction.",
      );
    }
    // pg types its values as a mutable array; copying keeps a caller's array from changing mid-query.
    const result = await client.query<Row>(sql, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rowCount };
  };

  try {
    await client.query("begin");
    transactionOpen = true;
    // `SET ROLE` takes an identifier rather than a value, so this one constant is interpolated. It is a
    // module literal, not caller input; everything tenant-supplied goes through $n below.
    await client.query(`set local role ${TENANT_ROLE}`);
    await client.query(
      "select set_config('app.organization_id', $1, true), set_config('app.workspace_id', $2, true), " +
        "set_config('app.user_id', $3, true)",
      [scope.organizationId, scope.workspaceId, claimedUserId],
    );

    const claims = await client.query<{
      login: string;
      organization_id: string | null;
      workspace_id: string | null;
      user_id: string | null;
    }>(
      "select current_user as login, current_setting('app.organization_id', true) as organization_id, " +
        "current_setting('app.workspace_id', true) as workspace_id, " +
        "current_setting('app.user_id', true) as user_id",
    );
    const claim = claims.rows[0];
    if (
      claim === undefined ||
      claim.login !== TENANT_ROLE ||
      claim.organization_id !== scope.organizationId ||
      claim.workspace_id !== scope.workspaceId ||
      (claim.user_id ?? "") !== claimedUserId
    ) {
      throw new TenantScopeError(
        `The server did not honour the tenant scope (login=${String(claim?.login)} ` +
          `organization=${String(claim?.organization_id)} workspace=${String(claim?.workspace_id)} ` +
          `user=${String(claim?.user_id)}). ` +
          "Queries would be filtered against a scope nobody chose, so the session is refused. Apply " +
          "migration 0001 and confirm the connecting role is a member of scalevia_app.",
      );
    }

    let attempts = 0;
    const session: TenantSession = {
      scope,
      query: async <Row extends QueryResultRow = QueryResultRow>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<Row[]> => (await statement<Row>(sql, params)).rows,
      execute: async (sql: string, params?: readonly unknown[]): Promise<number> =>
        (await statement(sql, params)).rowCount ?? 0,
      attempt: async <T>(body: (inner: TenantSession) => Promise<T>): Promise<AttemptOutcome<T>> => {
        // The name is generated here, never supplied by a caller: it is interpolated into a statement.
        attempts += 1;
        const mark = `scalevia_attempt_${String(attempts)}`;
        await statement(`savepoint ${mark}`);
        let value: T;
        try {
          value = await body(session);
        } catch (error) {
          const refusal = classifyDatabaseError(error);
          if (!(refusal instanceof DatabaseConstraintError)) throw error;
          // Anything else — a lost connection, a bug in the body — must not be reported as a data rule
          // the caller can shrug at. Recording a failed lookup as "no evidence found" is how an absence
          // gets invented.
          await statement(`rollback to savepoint ${mark}`);
          return { ok: false, error: refusal };
        }
        return { ok: true, value };
      },
    };

    const outcome = await body(session);
    ended = true;
    const settled = await client.query("commit");
    if (settled.command !== "COMMIT") {
      throw new TenantCommitRefusedError(
        "the session's work was not stored: PostgreSQL answered COMMIT with " +
          `${settled.command}, which means the transaction had already aborted. Let the rejected write ` +
          "propagate out of the body, or run it through session.attempt() to tolerate one refusal.",
      );
    }
    return outcome;
  } catch (error) {
    ended = true;
    if (transactionOpen) {
      try {
        await client.query("rollback");
      } catch (rollbackError) {
        // The original failure is the actionable one, so it is what gets thrown. Passing the rollback
        // error to release() makes the pool destroy the connection instead of reusing it.
        damagedBy = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
      }
    }
    throw error;
  } finally {
    ended = true;
    client.release(damagedBy);
  }
};

/** A transaction on the connecting role, which owns the tables and is therefore not filtered by policy. */
export type PrivilegedSession = {
  query: <Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ) => Promise<Row[]>;
  execute: (sql: string, params?: readonly unknown[]) => Promise<number>;
};

/**
 * Runs `body` in one transaction as the owning role — no `SET ROLE`, so no row-level security.
 *
 * Two kinds of work legitimately need this, and both are stated in the migration that made the restricted
 * role: turning a verified identity into an `app_user` row, which happens before any tenant has been
 * chosen, and erasing an account afterwards. Everything a tenant *owns* goes through
 * {@link withTenantSession} instead, so "it skipped the policies" is only ever true of a query that has no
 * tenant to be scoped to. That is why the actor here is a verified identity resolved by the caller rather
 * than an id read from a request: this connection can read any row in the database.
 *
 * The `COMMIT`-tag check is repeated rather than shared with the tenant path. A privileged write that
 * quietly vanished is the worse of the two failures, because no policy would ever complain about it.
 */
export const withPrivilegedTransaction = async <T>(
  handle: Database,
  body: (session: PrivilegedSession) => Promise<T>,
): Promise<T> => {
  const client = await handle.pool.connect();
  let transactionOpen = false;
  let ended = false;
  let damagedBy: Error | undefined;

  const statement = async <Row extends QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }> => {
    if (ended) {
      throw new TenantScopeError(
        "This privileged session is already closed, so the statement would run with no transaction.",
      );
    }
    const result = await client.query<Row>(sql, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rowCount };
  };

  try {
    await client.query("begin");
    transactionOpen = true;
    const session: PrivilegedSession = {
      query: async <Row extends QueryResultRow = QueryResultRow>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<Row[]> => (await statement<Row>(sql, params)).rows,
      execute: async (sql: string, params?: readonly unknown[]): Promise<number> =>
        (await statement(sql, params)).rowCount ?? 0,
    };

    const outcome = await body(session);
    ended = true;
    const settled = await client.query("commit");
    if (settled.command !== "COMMIT") {
      throw new TenantCommitRefusedError(
        "the privileged work was not stored: PostgreSQL answered COMMIT with " +
          `${settled.command}, which means the transaction had already aborted. Let the rejected write ` +
          "propagate out of the body instead of catching it here.",
      );
    }
    return outcome;
  } catch (error) {
    ended = true;
    if (transactionOpen) {
      try {
        await client.query("rollback");
      } catch (rollbackError) {
        damagedBy = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
      }
    }
    throw error;
  } finally {
    ended = true;
    client.release(damagedBy);
  }
};
