import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { AuthError, bearerToken, type AccessTokenVerifier, type IdentityClaims } from "@scalevia/auth";
import {
  IdentityAccountGoneError,
  IdentityEmailTakenError,
  resolveSignedInUser,
  type Database,
  type ResolvedUser,
} from "@scalevia/database";
import { isPublicHandler, type Principal, type RequestWithPrincipal } from "./principal";
import { AUTH_VERIFIER, DATABASE_HANDLE } from "../http/tokens";

/**
 * Turns an access token into the account a request may act as.
 *
 * Bound application-wide, so every route is private unless it declares itself public — the direction that
 * fails safe when someone adds a controller and forgets to think about it. The sequence is the security
 * property, and its order matters:
 *
 * 1. The bearer token is verified. `@scalevia/auth` refuses a token that picks its own algorithm, one that is
 *    really an API key, and one whose subject is not a UUID. Nothing about the caller is trusted yet.
 * 2. The verified subject is resolved to an `app_user` row. This is the only write the request path performs
 *    before a tenant exists, and it is keyed on the subject rather than on anything the client sent.
 * 3. The account's own state decides whether it may act. A token proves *who* someone is; it does not prove
 *    they are still allowed in.
 *
 * A request that gets through carries `request.auth`, and that object — never a client-supplied id — is what
 * becomes the user claim on a tenant session.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(AUTH_VERIFIER) private readonly verifier: AccessTokenVerifier,
    @Inject(DATABASE_HANDLE) private readonly database: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (isPublicHandler(context)) return true;

    const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const claims = await this.verify(request);
    const resolved = await this.provision(claims);

    // Read before attaching: a caller whose account may not act must leave this request with no principal at
    // all, so a controller that somehow runs anyway finds `undefined` rather than somebody's identity.
    if (resolved.status === "deleted") {
      throw new UnauthorizedException(
        "This account has been deleted, so its session cannot be used again.",
      );
    }
    if (resolved.status === "suspended") {
      // 403 rather than 401: the token is fine and the session should be kept, so the client can show the
      // suspension instead of silently sending the person back through sign-in forever.
      throw new ForbiddenException(
        "This account is suspended, so nothing in it can be read or changed.",
      );
    }

    const principal: Principal = {
      userId: resolved.id,
      email: resolved.email,
      emailVerified: resolved.emailVerified,
      status: resolved.status,
      sessionId: claims.sessionId,
      issuer: claims.issuer,
    };
    request.auth = principal;
    // `pending_verification` and `deletion_requested` reach controllers. Refusing them here would make the
    // screen that finishes verification unreachable, and an account waiting to be deleted still has exports
    // to run and a cancellation to allow. `/auth/me` reports the status; the routes decide what it permits.
    return true;
  }

  private async verify(request: RequestWithPrincipal): Promise<IdentityClaims> {
    try {
      return await this.verifier.verify(bearerToken(request.headers?.authorization));
    } catch (error) {
      // The verifier's refusal propagates unchanged rather than being flattened into "unauthorised", because
      // its 401/503 split is the client's retry rule: a 503 means keep the session and try again. Collapsing
      // an unreachable key endpoint into a 401 logs every user out during a provider outage.
      if (error instanceof AuthError) throw error;
      throw new UnauthorizedException("The access token could not be verified.");
    }
  }

  private async provision(claims: IdentityClaims): Promise<ResolvedUser> {
    try {
      return await resolveSignedInUser(this.database, {
        subject: claims.subject,
        email: claims.email,
        emailVerified: claims.emailVerified,
      });
    } catch (error) {
      if (error instanceof IdentityAccountGoneError) {
        // 401, not 403: the person is gone rather than present and refused, and the client's correct move is
        // to drop the session and show sign-in instead of sitting on a screen that can never load.
        throw new UnauthorizedException(error.message);
      }
      if (error instanceof IdentityEmailTakenError) {
        // Neither the caller's mistake nor this server's to fix: two provider identities claim one address,
        // and merging them would move one person's data. The session survives so support can be reached.
        throw new ConflictException(error.message);
      }
      throw error;
    }
  }
}
