import {
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { asOrganizationId, asUserId, asWorkspaceId } from "@scalevia/shared";
import type { WorkspaceAccess } from "@scalevia/database";
import { organizationRoleSchema } from "@scalevia/schemas";
import { describe, expect, it } from "vitest";
import { Public, type Principal } from "./principal";
import {
  actionFor,
  toGrantedWorkspace,
  WorkspaceGuard,
  workspaceFrom,
  type GrantedWorkspace,
  type RequestWithWorkspace,
  type WorkspaceAction,
} from "./workspace";
import { contextFor, grantDatabase, TEST_ISSUER, type FakedGrant } from "../test-support";

/**
 * The tenant half of the request pipeline, one request object at a time.
 *
 * What these cases are really about is *where the tenant pair comes from*. A response body cannot show it: a
 * request scoped to the wrong workspace still returns a well-shaped answer, and if the workspace happens to be
 * one the caller can see, it even returns the right rows. So the assertions read the object the guard attaches
 * and the parameters the fake connection recorded, and the live consequences are in `leads.http.test.ts` and
 * `campaigns.http.test.ts`.
 *
 * The database here is a fake connection underneath the real `findWorkspaceAccess`, not a stub of it, so the
 * transaction the guard opens is the real one and the ids bound to it are the real ones.
 */

const USER = asUserId(randomUUID());
const ORG = asOrganizationId(randomUUID());
const WORKSPACE = asWorkspaceId(randomUUID());

const principal = (): Principal => ({
  userId: USER,
  email: "guard@example.test",
  emailVerified: true,
  status: "active",
  sessionId: null,
  issuer: TEST_ISSUER,
});

const grantRow = (overrides: Partial<FakedGrant> = {}): FakedGrant => ({
  workspace_id: WORKSPACE,
  organization_id: ORG,
  name: "Guard Test Workspace",
  slug: `guard-${WORKSPACE.slice(0, 8)}`,
  role: "manager",
  archived_at: null,
  ...overrides,
});

const accessFor = (role: string, archivedAt: Date | null = null): WorkspaceAccess => ({
  workspaceId: WORKSPACE,
  organizationId: ORG,
  name: "Role Test",
  slug: "role-test",
  role,
  archivedAt,
});

class TenantController {
  listed(): void {}
}

@Public()
class PublicTenantController {
  listed(): void {}
}

/** A request that has already cleared `SessionGuard`, which is the only state the workspace guard is given. */
const tenantRequest = (
  workspaceId: string | undefined,
  method: string,
  auth: Principal | undefined,
): RequestWithWorkspace => ({
  headers: {},
  method,
  params: workspaceId === undefined ? {} : { workspaceId },
  ...(auth === undefined ? {} : { auth }),
});

type Outcome = {
  readonly asked: () => readonly { sql: string; params: readonly unknown[] }[];
};

const activate = async (
  rows: readonly FakedGrant[],
  request: RequestWithWorkspace,
  controller: object = TenantController,
): Promise<{ outcome: Outcome; error?: unknown }> => {
  const fake = grantDatabase(rows);
  const guard = new WorkspaceGuard(fake.database);
  try {
    await guard.canActivate(contextFor(controller, "listed", request));
    return { outcome: { asked: fake.asked } };
  } catch (error) {
    return { outcome: { asked: fake.asked }, error };
  }
};

const refusal = async (
  rows: readonly FakedGrant[],
  request: RequestWithWorkspace,
  controller: object = TenantController,
): Promise<{ error: unknown; asked: () => readonly unknown[] }> => {
  const { error, outcome } = await activate(rows, request, controller);
  if (error === undefined) throw new Error("expected the guard to refuse, but it let the request through");
  return { error, asked: outcome.asked };
};

describe("workspace guard: the grant", () => {
  it("attaches a scope built from the membership row it read", async () => {
    const request = tenantRequest(WORKSPACE, "GET", principal());
    const { outcome, error } = await activate([grantRow()], request);

    expect(error).toBeUndefined();
    const granted = request.workspace as GrantedWorkspace;
    expect(granted.role).toBe("manager");
    expect(granted.action).toBe("read");
    expect(granted.scope).toEqual({ organizationId: ORG, workspaceId: WORKSPACE, userId: USER });
    // The lookup is keyed on the principal's row id, never on an id from the request: the first parameter is the
    // only thing standing between a caller and somebody else's membership.
    expect(outcome.asked()).toHaveLength(1);
    expect(outcome.asked()[0]?.params).toEqual([USER, WORKSPACE]);
    // The display columns ride along so the route that names a workspace does not query it a second time.
    expect(granted.access.slug).toBe(`guard-${WORKSPACE.slice(0, 8)}`);
  });

  it("copies the tenant pair from the row rather than from the path", async () => {
    // The fake answers with a row whose organization differs from anything in the URL. Real Postgres could
    // return that pair (`where wm.user_id = $1 and w.id = $2` is exactly this row), which is what makes the
    // fixture useful: it separates "the guard read a row and used what was in it" from "the guard echoed the
    // path back", and only the first is safe if the lookup ever stops being a point-select.
    const otherWorkspace = asWorkspaceId(randomUUID());
    const request = tenantRequest(otherWorkspace, "GET", principal());
    await activate([grantRow({ workspace_id: otherWorkspace })], request);

    expect((request.workspace as GrantedWorkspace).scope).toEqual({
      organizationId: ORG,
      workspaceId: otherWorkspace,
      userId: USER,
    });
  });

  it("records a write for every verb that is not a read", async () => {
    for (const [method, action] of [
      ["GET", "read"],
      ["HEAD", "read"],
      ["POST", "write"],
      ["PATCH", "write"],
      ["PUT", "write"],
      ["DELETE", "write"],
    ] as const) {
      const request = tenantRequest(WORKSPACE, method, principal());
      const { error } = await activate([grantRow()], request);
      expect(error, `${method} as a manager`).toBeUndefined();
      expect((request.workspace as GrantedWorkspace).action, method).toBe(action);
    }
  });

  it("leaves a route that names no workspace alone", async () => {
    const request = tenantRequest(undefined, "GET", principal());
    const { outcome, error } = await activate([], request);

    expect(error).toBeUndefined();
    expect(request.workspace).toBeUndefined();
    // No path segment to resolve means no query: `/health` and `/auth/me` cannot be charged a membership lookup.
    expect(outcome.asked()).toHaveLength(0);
  });

  it("does not scope a handler that is public", async () => {
    // A public route with a workspace id in its path opts out of the whole pipeline. Scoping it anyway would
    // have the guard deciding authorisation for a handler that says it has none, and would 404 a health check
    // the moment somebody moved it under a tenant prefix.
    const request = tenantRequest(WORKSPACE, "GET", principal());
    const { outcome, error } = await activate([grantRow()], request, PublicTenantController);

    expect(error).toBeUndefined();
    expect(request.workspace).toBeUndefined();
    expect(outcome.asked()).toHaveLength(0);
  });
});

describe("workspace guard: refusals", () => {
  it("refuses a request with no principal instead of resolving a tenant for it", async () => {
    const request = tenantRequest(WORKSPACE, "GET", undefined);
    const { error, asked } = await refusal([grantRow()], request);

    expect(error).toBeInstanceOf(UnauthorizedException);
    // Nothing was queried. Without a verified user id there is no actor to key the membership lookup on, and a
    // scope with no actor is one the row-level-security policies refuse anyway.
    expect(asked()).toHaveLength(0);
  });

  it("answers a stranger, a missing workspace and a malformed id with the same 404", async () => {
    const noGrant = await refusal([], tenantRequest(WORKSPACE, "GET", principal()));
    const noRow = await refusal([], tenantRequest(randomUUID(), "GET", principal()));
    const typo = await refusal([], tenantRequest("not-a-uuid", "GET", principal()));

    for (const { error } of [noGrant, noRow, typo]) {
      expect(error).toBeInstanceOf(NotFoundException);
    }
    // Three different reasons — no grant, no row, not even an id — one identical answer. Anything else lets a
    // caller list which workspace ids exist by comparing prose.
    expect((noGrant.error as NotFoundException).getResponse()).toEqual(
      (noRow.error as NotFoundException).getResponse(),
    );
    expect((typo.error as NotFoundException).getResponse()).toEqual(
      (noRow.error as NotFoundException).getResponse(),
    );
  });

  it("refuses a malformed identifier before the database is asked", async () => {
    const { asked } = await refusal([], tenantRequest("../etc/passwd", "GET", principal()));
    expect(asked()).toHaveLength(0);
  });

  it("refuses an unrecognised role for a read as well as for a write", async () => {
    // `membership.role` is a PostgreSQL enum, so a value outside the shared one means the schema moved ahead of
    // this API. Guessing "may read" would open data and guessing "may not" would silently break work; refusing
    // and saying why in the log is the only answer that cannot be wrong twice.
    const { error } = await refusal([grantRow({ role: "auditor" })], tenantRequest(WORKSPACE, "GET", principal()));
    expect(error).toBeInstanceOf(ForbiddenException);
    const body = JSON.stringify((error as ForbiddenException).getResponse());
    expect(body).toContain("recognises");
    // The raw value stays out of the response: it came from a column, and a body is not where schema internals go.
    expect(body).not.toContain("auditor");
  });

  it("leaves no grant on a request it refused for a role", async () => {
    const request = tenantRequest(WORKSPACE, "POST", principal());
    const { error } = await refusal([grantRow({ role: "viewer" })], request);
    expect(error).toBeInstanceOf(ForbiddenException);
    // The point of checking after the lookup rather than before it: a controller reading `request.workspace`
    // would otherwise have a grant whose role the guard had already rejected.
    expect(request.workspace).toBeUndefined();
  });
});

describe("role policy", () => {
  const grantFor = (role: string, action: WorkspaceAction): GrantedWorkspace =>
    toGrantedWorkspace(accessFor(role), action, USER);

  it.each(
    organizationRoleSchema.options.flatMap((role) =>
      (["read", "write"] as const).map((action) => ({ role, action })),
    ),
  )("grants $action to $role only where the product promises it", ({ role, action }) => {
    if (action === "read" || role !== "viewer") {
      const granted = grantFor(role, action);
      expect(granted.role).toBe(role);
      expect(granted.action).toBe(action);
      return;
    }
    let error: unknown;
    try {
      grantFor(role, action);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(ForbiddenException);
    // A 403 rather than the 404 for "no grant": the caller is already a member, so the workspace's existence was
    // never secret from them, and the honest refusal is the one they can act on.
    //
    // Names the role and the action, so whoever reads it knows which of the two to change. Read off the response
    // object rather than a JSON string, which escapes the quotes around the role name.
    const response = (error as ForbiddenException).getResponse() as { message: string };
    expect(response.message).toContain('The "viewer" role may not write');
  });

  it("keeps the deny-list pointing at a role the enum still has", () => {
    // If `viewer` is ever renamed, `NON_WRITING_ROLES` in the guard stops matching anything and every role gains
    // write access without a line of code changing. This makes that a failing test instead.
    expect(organizationRoleSchema.options).toContain("viewer");
  });

  it("refuses a role whose case does not match the enum rather than defaulting it", () => {
    expect(() => grantFor("OWNER", "read")).toThrow(ForbiddenException);
  });
});

/**
 * The archived-workspace rule, decided once in the grant rather than per route.
 *
 * Archiving is the customer's "we are done with this board", and the promise it has to carry is that the
 * numbers on it stop moving — a deal opened into an archived workspace would change a pipeline total nobody is
 * looking at. What it must *not* mean is that the history becomes unreadable, so reads are untouched: the
 * difference between 409 and 410 or 404 is the whole point.
 */
describe("archived workspace", () => {
  const ARCHIVED = new Date("2026-11-05T09:00:00.000Z");

  it("still reads, and hands the route the archive stamp it may want to show", () => {
    const granted = toGrantedWorkspace(accessFor("manager", ARCHIVED), "read", USER);
    expect(granted.access.archivedAt).toEqual(ARCHIVED);
    expect(granted.scope.userId).toBe(USER);
  });

  it("refuses a write with 409, which is the workspace's state rather than the caller's fault", () => {
    let error: unknown;
    try {
      toGrantedWorkspace(accessFor("manager", ARCHIVED), "write", USER);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(ConflictException);
    const response = (error as ConflictException).getResponse() as { message: string };
    expect(response.message).toContain("archived");
    // 409 says "well-formed and permitted, but conflicts with the resource", which a client can re-read its way
    // out of by unarchiving. 403 would teach it that the workspace is lost to this account forever.
    expect((error as ConflictException).getStatus()).toBe(409);
  });

  it("answers a viewer on an archived workspace with the role refusal, because that is the earlier fact", () => {
    // Order matters for what a caller learns. `viewer` is about the account and is true whatever happens to the
    // workspace; the archive is about the workspace and ends when somebody unarchives it. Reporting the
    // transient reason would send the user to unarchive a board they still could not write to.
    expect(() => toGrantedWorkspace(accessFor("viewer", ARCHIVED), "write", USER)).toThrow(ForbiddenException);
  });

  it("leaves no grant on a request it refused for the archive", async () => {
    const request = tenantRequest(WORKSPACE, "POST", principal());
    const { error } = await refusal([grantRow({ archived_at: ARCHIVED })], request);
    expect(error).toBeInstanceOf(ConflictException);
    expect(request.workspace).toBeUndefined();
  });
});

describe("actionFor", () => {
  it.each([
    ["GET", "read"],
    ["HEAD", "read"],
    ["POST", "write"],
    ["PATCH", "write"],
    ["PUT", "write"],
    ["DELETE", "write"],
    ["OPTIONS", "write"],
    [undefined, "write"],
  ] as const)("%s counts as a %s", (method, action) => {
    expect(actionFor(method)).toBe(action);
  });
});

describe("the workspace parameter decorator", () => {
  it("hands the controller exactly the object the guard attached", () => {
    const granted: GrantedWorkspace = {
      workspaceId: WORKSPACE,
      organizationId: ORG,
      role: "manager",
      action: "read",
      scope: { organizationId: ORG, workspaceId: WORKSPACE, userId: USER },
      access: accessFor("manager"),
    };
    const request: RequestWithWorkspace = { headers: {}, workspace: granted };
    expect(workspaceFrom(contextFor(TenantController, "listed", request))).toBe(granted);
  });

  it("reports a route that asks for a grant its own path cannot produce as a server fault", () => {
    // This is a wiring bug in this codebase, not a client mistake: a 403 would describe somebody else's access
    // while the broken route kept shipping, and 404 would hide it behind a nonexistent-workspace story.
    expect(() =>
      workspaceFrom(contextFor(TenantController, "listed", tenantRequest(WORKSPACE, "GET", principal()))),
    ).toThrow(InternalServerErrorException);
  });
});
