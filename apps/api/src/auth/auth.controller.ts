import { Controller, Get, Header, Inject, NotFoundException, Param } from "@nestjs/common";
import { asWorkspaceId } from "@scalevia/shared";
import {
  findWorkspaceAccess,
  listAccessibleWorkspaces,
  type Database,
  type UserStatus,
  type WorkspaceAccess,
} from "@scalevia/database";
import { CurrentPrincipal, type Principal } from "./principal";
import { DATABASE_HANDLE } from "../http/tokens";

/**
 * What a signed-in caller is told about itself.
 *
 * `userId` is this application's row id, not the identity provider's subject. The desktop shell needs the
 * former to ask for its own records and the latter never leaves the server, so the subject is deliberately
 * absent — it has no use on this side of the boundary and every use on the wrong one.
 */
export type MeResponse = {
  readonly userId: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly status: UserStatus;
};

/** One openable workspace. `archivedAt` is ISO text because a `Date` has no JSON form worth guessing at. */
export type WorkspaceEntry = {
  readonly workspaceId: string;
  readonly organizationId: string;
  readonly name: string;
  readonly slug: string;
  readonly role: string;
  readonly archivedAt: string | null;
};

export type WorkspaceListResponse = { readonly workspaces: readonly WorkspaceEntry[] };

/**
 * Both id columns here are PostgreSQL `uuid`, so a value outside that shape cannot match a row. It is
 * refused before the query rather than inside it: handing the driver a non-UUID raises
 * `invalid input syntax for type uuid`, which arrives as a 500 — a client typo reported as a server fault,
 * with a query's error text in the log.
 */
const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const toEntry = (access: WorkspaceAccess): WorkspaceEntry => ({
  workspaceId: access.workspaceId,
  organizationId: access.organizationId,
  name: access.name,
  slug: access.slug,
  role: access.role,
  archivedAt: access.archivedAt?.toISOString() ?? null,
});

/**
 * The session's own two questions: who am I, and what may I open.
 *
 * Nothing here takes an organization or workspace from the caller and trusts it. The account is whichever row
 * the verified token's subject resolved to, which the guard already attached — so these routes answer about
 * the caller and cannot be aimed at somebody else. That restriction is why they exist at all: every other
 * read in the API will be scoped by the same principal, and the client needs one place to confirm the server
 * agrees about who it is before it renders a workspace switcher.
 */
@Controller("auth")
export class AuthController {
  constructor(@Inject(DATABASE_HANDLE) private readonly database: Database) {}

  /**
   * `no-store` on identity responses.
   *
   * A shared cache in front of the API — a corporate proxy, a CDN with a permissive default — holding one
   * person's email address against a URL that never changes is how a session detail becomes a stranger's
   * page. The health routes say the same thing for the same reason.
   */
  @Get("me")
  @Header("cache-control", "no-store")
  me(@CurrentPrincipal() who: Principal): MeResponse {
    return {
      userId: who.userId,
      email: who.email,
      emailVerified: who.emailVerified,
      status: who.status,
    };
  }

  /**
   * Every workspace the caller belongs to, across all their organizations.
   *
   * An empty list is a successful answer, not an error: a person who has just signed up legitimately has
   * nothing open yet, and the client needs to be able to show "no workspaces" rather than a failure.
   */
  @Get("workspaces")
  @Header("cache-control", "no-store")
  async workspaces(@CurrentPrincipal() who: Principal): Promise<WorkspaceListResponse> {
    const access = await listAccessibleWorkspaces(this.database, who.userId);
    return { workspaces: access.map(toEntry) };
  }

  /**
   * Whether one named workspace is openable by the caller.
   *
   * No access answers 404 rather than 403. The difference is the whole point: a 403 confirms the workspace
   * exists and that you were refused, which is a fact worth enumerating for somebody probing ids, while a 404
   * is the same answer for "does not exist" and "is not yours". A person deep-linked into a workspace they
   * left sees the same page as one that never existed.
   */
  @Get("workspaces/:workspaceId")
  @Header("cache-control", "no-store")
  async workspace(
    @CurrentPrincipal() who: Principal,
    @Param("workspaceId") workspaceId: string,
  ): Promise<WorkspaceEntry> {
    if (!UUID_PATTERN.test(workspaceId)) {
      throw new NotFoundException("No workspace has that identifier.");
    }
    const access = await findWorkspaceAccess(this.database, who.userId, asWorkspaceId(workspaceId));
    if (access === null) throw new NotFoundException("No workspace has that identifier.");
    return toEntry(access);
  }
}
