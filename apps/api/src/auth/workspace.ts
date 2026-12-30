import {
  ConflictException,
  createParamDecorator,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
  type ExecutionContext,
} from "@nestjs/common";
import {
  asWorkspaceId,
  type OrganizationId,
  type TenantScope,
  type UserId,
  type WorkspaceId,
} from "@scalevia/shared";
import { organizationRoleSchema, type OrganizationRole } from "@scalevia/schemas";
import { findWorkspaceAccess, type Database, type WorkspaceAccess } from "@scalevia/database";
import { isPublicHandler, type RequestWithPrincipal } from "./principal";
import { DATABASE_HANDLE } from "../http/tokens";

/**
 * What a request wants to do inside one workspace.
 *
 * Two actions now, and the guard derives which one from the HTTP method rather than from a decorator: a GET
 * cannot write, and treating every other method as a write fails in the safe direction if a read ever arrives
 * as a POST. A route that genuinely needs a third distinction (`approve` is the obvious one) will need a
 * reason that is not inferable from the verb, and should say so at the handler rather than here.
 */
export type WorkspaceAction = "read" | "write";

/**
 * Which roles may write.
 *
 * `viewer` is the only role that writes nothing, anywhere. That is the one promise the word makes to a
 * customer who assigns it, and the promise is worth more than the per-route exceptions somebody will want.
 * Reading is open to every recognised role: a `membership` row already says this person belongs to the
 * organization, and hiding records from a member is a different feature (per-resource permissions), not this one.
 *
 * Written as a deny-list on purpose. When a seventh role lands in `organizationRoleSchema`, it can read and
 * cannot write until somebody comes here and says otherwise — the safe direction for an unconsidered role.
 * `packages/database/src/schema/enums.test.ts` is what keeps the shared enum and the PostgreSQL one in step, so
 * a role added to the schema cannot arrive in this file's blind spot, and `workspace.guard.test.ts` fails if the
 * one role this list names stops existing. A role that is not in the shared enum at all is refused outright:
 * `membership.role` is a PostgreSQL enum, so an unrecognised value means the schema moved ahead of this API, and
 * guessing either way is a decision about somebody's access made by whoever forgot to update a table.
 */
const NON_WRITING_ROLES: readonly OrganizationRole[] = ["viewer"];

const recognizes = (role: string): role is OrganizationRole =>
  organizationRoleSchema.safeParse(role).success;

/**
 * A workspace this request may act inside, and the scope that fact produced.
 *
 * The `scope` is built here from the grant's own ids and the principal's user id, so a controller receives
 * the tenant pair it is allowed to use rather than a string it has to trust. That is the difference between
 * authorisation and a naming convention: `withTenantSession` will open a session for any scope it is handed,
 * and this is the only place in `apps/api` where a scope is assembled from something a client typed.
 */
export type GrantedWorkspace = {
  readonly workspaceId: WorkspaceId;
  readonly organizationId: OrganizationId;
  readonly role: OrganizationRole;
  readonly action: WorkspaceAction;
  readonly scope: TenantScope;
  /**
   * The membership row behind the grant, including the columns the scope does not carry.
   *
   * Kept because two things need them: `/auth/workspaces/:workspaceId` answers "what is this workspace" with
   * `name`, `slug` and `archivedAt`, and the write rule above decides on `archivedAt` itself. Carrying the row
   * is also what stops the guard and the route disagreeing — the alternative was the same query running twice
   * in one request, with a second copy of the refusal sentence and a window between the two reads. `role` here
   * is the raw column value; the validated one is `role` above, and a handler that shows a role shows that one.
   */
  readonly access: WorkspaceAccess;
};

/**
 * The request as the workspace layer sees it.
 *
 * `params` and `method` are optional because the unit tests hand in exactly what a route would carry and no
 * more; the real Express request has both. Declared here rather than in `principal.ts` to keep the import
 * one-directional — this file needs the principal, and the principal needs nothing from a workspace.
 */
export type RequestWithWorkspace = RequestWithPrincipal & {
  readonly params?: Record<string, string | undefined>;
  readonly method?: string;
  workspace?: GrantedWorkspace;
};

/**
 * Both id columns are PostgreSQL `uuid`, so a value outside that shape cannot match a row. Refused before
 * the query: the driver answers `invalid input syntax for type uuid`, which would surface as a 500 for a
 * typo in a deep link.
 */
const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const NO_SUCH_WORKSPACE = "No workspace has that identifier.";

/**
 * Turns a verified grant into a usable scope, or refuses.
 *
 * Kept separate from the guard so the role table can be exercised without an HTTP context, and so the shape
 * of a granted request is testable against a `WorkspaceAccess` the repository might genuinely return.
 *
 * The two write refusals are deliberately different codes because they answer different questions. A role
 * refusal is about the *caller* and is permanent until an administrator changes it, so it is 403. The archive
 * refusal is about the *workspace* and changes when somebody unarchives it, so it is 409 — the request is
 * well-formed and permitted, and conflicts with the state of the thing it names. Answering 403 would teach a
 * client to treat an archived workspace as a lost account, and answering 404 for it would be a lie to the one
 * person who is allowed to know: a member.
 */
export const toGrantedWorkspace = (
  access: WorkspaceAccess,
  action: WorkspaceAction,
  userId: UserId,
): GrantedWorkspace => {
  if (!recognizes(access.role)) {
    throw new ForbiddenException(
      "This account's role in that workspace is not one this version of the product recognises, so nothing " +
        "can be decided about what it may do.",
    );
  }
  const role: OrganizationRole = access.role;
  if (action === "write" && NON_WRITING_ROLES.includes(role)) {
    // 403, unlike the 404 for no grant at all. The distinction leaks nothing: a caller that reaches this
    // refusal is already a member of the workspace, so its existence was never a secret from them. The
    // non-member still gets the indistinguishable 404, which is the enumeration defence.
    throw new ForbiddenException(
      `The "${role}" role may not ${action} in a workspace, so this request is refused.`,
    );
  }
  if (action === "write" && access.archivedAt !== null) {
    // Decided here rather than per-route because it is a property of the workspace, not of the operation: a
    // route that forgot it would let an archived board keep collecting deals, and a reported pipeline total
    // would move in a screen nobody has open. Reads are untouched on purpose — archiving is not deleting, and
    // the history a user archived a workspace to keep is still theirs to look at.
    throw new ConflictException(
      "This workspace is archived, so it takes no further writes. Reading what is already there still works.",
    );
  }
  return {
    workspaceId: access.workspaceId,
    organizationId: access.organizationId,
    role,
    action,
    access,
    // The tenant pair comes from the grant. `workspaceId` as it arrived in the URL is not copied anywhere
    // into this object, so a caller cannot put one workspace in the path and a different pair in a body.
    scope: {
      organizationId: access.organizationId,
      workspaceId: access.workspaceId,
      userId,
    },
  };
};

/**
 * Decides which action a request is asking for, before anything reads the database.
 */
export const actionFor = (method: string | undefined): WorkspaceAction =>
  method === "GET" || method === "HEAD" ? "read" : "write";

/**
 * Resolves the workspace named in a route to the scope that route may use.
 *
 * Registered after `SessionGuard`, so `request.auth` exists by the time this runs. The route's own path
 * decides whether the request is tenant-scoped: `:workspaceId` is the whole trigger. A route without it —
 * `/health`, `/auth/me` — is left alone, because inventing a tenant for it would be worse than not having one.
 */
@Injectable()
export class WorkspaceGuard {
  constructor(@Inject(DATABASE_HANDLE) private readonly database: Database) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (isPublicHandler(context)) return true;

    const request = context.switchToHttp().getRequest<RequestWithWorkspace>();
    const raw = request.params?.workspaceId;
    if (raw === undefined) return true;

    // Reaching a tenant route with no principal means the session guard did not run. Refuse rather than
    // resolve a workspace for an anonymous caller: there is no user id to put in the scope either.
    const principal = request.auth;
    if (principal === undefined) {
      throw new UnauthorizedException("This request has no verified session to scope.");
    }
    if (!UUID_PATTERN.test(raw)) throw new NotFoundException(NO_SUCH_WORKSPACE);

    const access = await findWorkspaceAccess(
      this.database,
      principal.userId,
      asWorkspaceId(raw),
    );
    if (access === null) throw new NotFoundException(NO_SUCH_WORKSPACE);

    request.workspace = toGrantedWorkspace(access, actionFor(request.method), principal.userId);
    return true;
  }
}

/**
 * `@CurrentWorkspace() where: GrantedWorkspace` in a controller signature.
 *
 * A missing grant is a wiring fault, not a client error: it means a handler asked for a workspace that the
 * guard never attached, which happens when a route uses this decorator without `:workspaceId` in its path.
 * Reporting 403 would tell the caller something untrue and hide the bug, so this says 500 — and the envelope
 * already refuses to repeat a 5xx's cause to the client, while the log keeps it.
 *
 * The decision is a named function rather than the decorator's body, because a function handed to
 * `createParamDecorator` has no handle on it: the wiring fault is otherwise only reachable by booting an app
 * and adding a deliberately broken route, and no route in the product is allowed to be broken that way.
 */
export const workspaceFrom = (context: ExecutionContext): GrantedWorkspace => {
  const granted = context.switchToHttp().getRequest<RequestWithWorkspace>().workspace;
  if (granted === undefined) {
    throw new InternalServerErrorException(
      "This route asks for a granted workspace but its path carries no :workspaceId, so no workspace could " +
        "be authorised for it.",
    );
  }
  return granted;
};

export const CurrentWorkspace = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  workspaceFrom(context),
);
