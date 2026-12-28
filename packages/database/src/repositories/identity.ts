import {
  asOrganizationId,
  asUserId,
  asWorkspaceId,
  type OrganizationId,
  type UserId,
  type WorkspaceId,
} from "@scalevia/shared";
import type { Database } from "../client";
import { withPrivilegedTransaction } from "../session";

/**
 * Turning a verified identity into an application account, and asking what that account may open.
 *
 * Everything here runs on the owning connection, for one reason: it happens *before* a tenant is chosen.
 * A person arrives with an access token and no workspace, so there is no scope to open a tenant session
 * with — and migration 0001 says so out loud ("authentication and tenant bootstrap must run on the
 * privileged connection"). The consequence is that these queries are unfiltered by row-level security,
 * which is only tolerable because the actor is a verified identity rather than an identifier from a
 * request. Nothing in this file takes a workspace id it then trusts: reads are keyed on the user, and the
 * rows returned are what the caller is then allowed to scope a session to.
 *
 * The provider is authoritative for *who* someone is. `app_user.email` is a copy of what the token said at
 * last sign-in, kept so the UI can name a person; it is never the key that resolves an account, because an
 * email address can be released and re-registered by somebody else.
 */

/** What the identity layer proved about the caller, after signature and claim validation. */
export type VerifiedIdentity = {
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: boolean;
};

export type UserStatus =
  | "pending_verification"
  | "active"
  | "suspended"
  | "deletion_requested"
  | "deleted";

export type ResolvedUser = {
  readonly id: UserId;
  readonly email: string;
  readonly status: UserStatus;
  readonly emailVerified: boolean;
  /** False on every call after the first, so a caller can log a sign-up without reading a counter. */
  readonly created: boolean;
};

/** One workspace this account may open, with the role that org membership gives it. */
export type WorkspaceAccess = {
  readonly workspaceId: WorkspaceId;
  readonly organizationId: OrganizationId;
  readonly name: string;
  readonly slug: string;
  readonly role: string;
  readonly archivedAt: Date | null;
};

/**
 * Raised when the email a provider vouches for already belongs to a *different* account.
 *
 * Refusing is the only honest option. Re-linking the subject onto the existing row would hand the new
 * person everything the old one accumulated — companies, leads, deals, audit history — and merging by
 * email is exactly how an address that was released and re-registered becomes somebody else's customer
 * data. The administrator resolves it; the product does not guess.
 */
export class IdentityEmailTakenError extends Error {
  override readonly name = "IdentityEmailTakenError";

  constructor() {
    super(
      "This email address already belongs to a different ScaleVia Signal account, so the sign-in cannot be " +
        "provisioned without merging two people's records. An administrator has to resolve which account " +
        "owns the address.",
    );
  }
}

/** Raised when an account exists but is gone: deletion is not a state a token can return somebody from. */
export class IdentityAccountGoneError extends Error {
  override readonly name = "IdentityAccountGoneError";

  constructor() {
    super(
      "This account has been deleted or is waiting to be deleted, so it cannot be signed into again. " +
        "Registering the same email address again would be a new account, not a recovery.",
    );
  }
}

const SUBJECT_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Rejects anything that is not a settled identity before touching the database.
 *
 * The verifier in `@scalevia/auth` already enforces these rules, and that is the point: a caller that
 * skipped it — a future worker, a test harness, a second API — gets a refusal here rather than a row filed
 * under a subject that no provider ever issued.
 */
const assertIdentity = (identity: VerifiedIdentity): void => {
  if (!SUBJECT_PATTERN.test(identity.subject)) {
    throw new Error(
      "The identity subject is not a UUID, so it cannot be an account this application provisioned. " +
        "Verify the access token before resolving a user.",
    );
  }
  const email = identity.email.trim().toLowerCase();
  if (email.length === 0 || email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new Error(
      "The identity carries no usable email address, so there is nothing to store for this account.",
    );
  }
};

const uniqueViolationOn = (error: unknown, constraint: string): boolean => {
  const candidate = error as { code?: unknown; constraint?: unknown };
  return candidate?.code === "23505" && candidate?.constraint === constraint;
};

/**
 * Turns the address-collision violation into the named refusal, or rethrows.
 *
 * Both write paths need it: the insert collides when a newcomer claims a taken address, and the update
 * collides when an established account presents one. Only the first was obvious to write, and a raw `23505`
 * leaving this repository would surface as a 500 for what is a data conflict an administrator resolves.
 *
 * The annotation on the declaration is load-bearing, not decoration: TypeScript only treats a call as
 * never-returning when the name carries an explicit type, so `(error: unknown): never =>` left every
 * `updated`/`inserted` after the `try` reported TS2454 "used before being assigned".
 */
const refuseEmailCollision: (error: unknown) => never = (error) => {
  if (uniqueViolationOn(error, "app_user_email_unique")) throw new IdentityEmailTakenError();
  throw error;
};

type UserRow = {
  id: string;
  email: string;
  status: UserStatus;
  email_verified_at: Date | null;
  deleted_at: Date | null;
};

const toResolved = (row: UserRow, created: boolean): ResolvedUser => ({
  id: asUserId(row.id),
  email: row.email,
  status: row.status,
  emailVerified: row.email_verified_at !== null,
  created,
});

/**
 * Finds the account for a verified identity, creating it on first sign-in.
 *
 * Three rules the SQL is written to keep:
 *
 * - **Verification only ever moves forward.** A provider that stops asserting `email_verified` does not
 *   un-verify an account — that would silently revoke a person's status because a token was minted by a
 *   flow that omits a claim. The first verified sign-in sets the stamp and lifts
 *   `pending_verification` to `active`; nothing here lowers a status.
 * - **A suspended account stays suspended.** Signing in successfully is not an appeal. The row is
 *   returned with its status so the caller can say so; only deletion is fatal, because a deleted account
 *   is not a person with a withheld permission.
 * - **The email is refreshed, the identity is not.** `identity_subject` is the key. Two subjects cannot
 *   share an address, and the unique index — not a lookup that can race — is what enforces it.
 */
export const resolveSignedInUser = async (
  handle: Database,
  identity: VerifiedIdentity,
): Promise<ResolvedUser> => {
  assertIdentity(identity);
  const subject = identity.subject;
  const email = identity.email.trim().toLowerCase();

  return withPrivilegedTransaction(handle, async (session) => {
    const existing = await session.query<UserRow>(
      "select id, email, status, email_verified_at, deleted_at from app_user " +
        "where identity_subject = $1 for update",
      [subject],
    );
    const found = existing[0];

    if (found !== undefined) {
      if (found.deleted_at !== null) throw new IdentityAccountGoneError();
      let updated: UserRow[];
      try {
        updated = await session.query<UserRow>(
          `update app_user
              set email = $2,
                  status = case
                    when status = 'pending_verification' and $3 then 'active'::user_status
                    else status
                  end,
                  email_verified_at = case
                    when email_verified_at is null and $3 then now()
                    else email_verified_at
                  end,
                  last_sign_in_at = now(),
                  updated_at = now()
            where id = $1 and deleted_at is null
            returning id, email, status, email_verified_at, deleted_at`,
          [found.id, email, identity.emailVerified],
        );
      } catch (error) {
        // The account exists and the address does not belong to it. Nothing after this runs: the failure
        // aborted the transaction, so a read-back would come back as `25P02` and be mistaken for no row.
        refuseEmailCollision(error);
      }
      const row = updated[0];
      if (row === undefined) throw new IdentityAccountGoneError();
      return toResolved(row, false);
    }

    let inserted: UserRow[];
    try {
      // The conflict target is the subject alone, so two first sign-ins for one person resolve to one
      // account instead of one failed login. An address that belongs to somebody else collides on the
      // *other* unique index and still raises, which is the point: the caller gets a named refusal rather
      // than a merge, and nothing after it runs in the aborted transaction.
      inserted = await session.query<UserRow>(
        `insert into app_user (identity_subject, email, status, email_verified_at, last_sign_in_at)
              values ($1, $2,
                      case when $3 then 'active'::user_status else 'pending_verification'::user_status end,
                      case when $3 then now() else null end, now())
            on conflict (identity_subject) do nothing
            returning id, email, status, email_verified_at, deleted_at`,
        [subject, email, identity.emailVerified],
      );
    } catch (error) {
      refuseEmailCollision(error);
    }

    const fresh = inserted[0];
    if (fresh !== undefined) return toResolved(fresh, true);

    const raced = await session.query<UserRow>(
      "select id, email, status, email_verified_at, deleted_at from app_user where identity_subject = $1",
      [subject],
    );
    const row = raced[0];
    if (row === undefined) {
      throw new Error(
        "The account insert stored nothing and no row exists to read back, so the sign-in cannot be " +
          "provisioned. This is a database-level refusal, not a missing account.",
      );
    }
    if (row.deleted_at !== null) throw new IdentityAccountGoneError();
    return toResolved(row, false);
  });
};

const ACCESS_COLUMNS =
  `select w.id as workspace_id, w.organization_id, w.name, w.slug, w.archived_at, m.role as role
     from workspace_member wm
     join app_user u on u.id = wm.user_id and u.deleted_at is null
     join workspace w on w.id = wm.workspace_id and w.organization_id = wm.organization_id
     join membership m on m.organization_id = w.organization_id and m.user_id = wm.user_id
                      and m.revoked_at is null
    where wm.user_id = $1 and wm.revoked_at is null`;

type WorkspaceAccessRow = {
  workspace_id: string;
  organization_id: string;
  name: string;
  slug: string;
  role: string;
  archived_at: Date | null;
};

const toAccess = (row: WorkspaceAccessRow): WorkspaceAccess => ({
  workspaceId: asWorkspaceId(row.workspace_id),
  organizationId: asOrganizationId(row.organization_id),
  name: row.name,
  slug: row.slug,
  role: row.role,
  archivedAt: row.archived_at,
});

/**
 * Every workspace this account may open, across all its organizations.
 *
 * Both grants have to be live: a `workspace_member` row left behind when somebody is removed from the
 * organization must not keep a tenant reachable, and an organization membership with no workspace grant
 * does not by itself open a workspace. Archived workspaces are returned rather than hidden, because a
 * board someone is still on has to be readable — deciding what the UI does with `archivedAt` is a product
 * question, not a security one.
 */
export const listAccessibleWorkspaces = async (
  handle: Database,
  userId: UserId,
): Promise<WorkspaceAccess[]> => {
  const rows = await withPrivilegedTransaction(handle, (session) =>
    session.query<WorkspaceAccessRow>(`${ACCESS_COLUMNS} order by w.created_at`, [userId]),
  );
  return rows.map(toAccess);
};

/**
 * Whether one specific workspace is openable by this account, and under what role.
 *
 * The guard asks this after a request names a workspace, because a workspace id in a URL is a *claim*, not
 * an access grant. `null` is the whole answer: the caller either does not belong to it or never existed.
 * There is no distinction between the two, and there is not meant to be — learning that a workspace exists
 * is not something a non-member gets.
 */
export const findWorkspaceAccess = async (
  handle: Database,
  userId: UserId,
  workspaceId: WorkspaceId,
): Promise<WorkspaceAccess | null> => {
  const rows = await withPrivilegedTransaction(handle, (session) =>
    session.query<WorkspaceAccessRow>(`${ACCESS_COLUMNS} and w.id = $2 limit 1`, [
      userId,
      workspaceId,
    ]),
  );
  const row = rows[0];
  return row === undefined ? null : toAccess(row);
};
