import type { TenantScope } from "@scalevia/shared";
import type { QueryResultRow } from "pg";
import type { Database } from "./client";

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
};

/** A transaction bound to one tenant. The underlying client is deliberately not exposed. */
export type TenantSession = {
  readonly scope: TenantScope;
  query: <Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ) => Promise<Row[]>;
  execute: (sql: string, params?: readonly unknown[]) => Promise<number>;
};

/**
 * Runs `body` inside a transaction scoped to one tenant, committing on success and rolling back on any
 * throw.
 *
 * Three things are asserted rather than assumed: the role actually changed, the claims round-tripped
 * through the server, and both happen inside `BEGIN` so `SET LOCAL` reverts them at the end. A pooled
 * connection that kept a tenant claim would hand the next borrower someone else's data, which is the
 * failure this function exists to make structurally impossible rather than merely unlikely.
 *
 * Do not nest these. An inner call checks out a second connection, so concurrency at or above the pool
 * limit would block until the outer transaction finishes.
 */
export const withTenantSession = async <T>(
  handle: Database,
  scope: TenantScope,
  body: (session: TenantSession) => Promise<T>,
): Promise<T> => {
  assertTenantScope(scope);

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
      "select set_config('app.organization_id', $1, true), set_config('app.workspace_id', $2, true)",
      [scope.organizationId, scope.workspaceId],
    );

    const claims = await client.query<{
      login: string;
      organization_id: string | null;
      workspace_id: string | null;
    }>(
      "select current_user as login, current_setting('app.organization_id', true) as organization_id, " +
        "current_setting('app.workspace_id', true) as workspace_id",
    );
    const claim = claims.rows[0];
    if (
      claim === undefined ||
      claim.login !== TENANT_ROLE ||
      claim.organization_id !== scope.organizationId ||
      claim.workspace_id !== scope.workspaceId
    ) {
      throw new TenantScopeError(
        `The server did not honour the tenant scope (login=${String(claim?.login)} ` +
          `organization=${String(claim?.organization_id)} workspace=${String(claim?.workspace_id)}). ` +
          "Queries would be filtered against a scope nobody chose, so the session is refused. Apply " +
          "migration 0001 and confirm the connecting role is a member of scalevia_app.",
      );
    }

    const session: TenantSession = {
      scope,
      query: async <Row extends QueryResultRow = QueryResultRow>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<Row[]> => (await statement<Row>(sql, params)).rows,
      execute: async (sql: string, params?: readonly unknown[]): Promise<number> =>
        (await statement(sql, params)).rowCount ?? 0,
    };

    const outcome = await body(session);
    ended = true;
    await client.query("commit");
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
