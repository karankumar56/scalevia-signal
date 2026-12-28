import { createParamDecorator, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import type { ResolvedUser } from "@scalevia/database";

/**
 * Who the server decided is asking, and how it found out.
 *
 * Nothing here comes from a request body, a query parameter or a header the client chose. `userId` is the row
 * `resolveSignedInUser` located by the subject inside a verified access token, so an id invented by a caller
 * cannot reach a query at all — the field exists only because the token did. It rides on the request rather
 * than being passed as an argument because the alternative is a parameter every controller is free to fill in
 * by hand.
 */
export type Principal = {
  readonly userId: ResolvedUser["id"];
  readonly email: string;
  readonly emailVerified: boolean;
  readonly status: ResolvedUser["status"];
  /** The provider's session id when the token carried one, so a later revocation can name it. */
  readonly sessionId: string | null;
  readonly issuer: string;
};

/**
 * The slice of an incoming request this layer reads.
 *
 * Declared rather than imported from Express: the guard needs two fields, and pulling `@types/express` into
 * every auth file for `Request` would tie the security code to whichever HTTP adapter Nest happens to use.
 * `headers.authorization` is typed the way Node types it because a repeated header genuinely arrives as an
 * array, and the two-token case has to reach `bearerToken` rather than be resolved by whoever read it first.
 */
export type RequestWithPrincipal = {
  readonly headers?: Record<string, string | string[] | undefined>;
  auth?: Principal;
};

/**
 * Handlers that may run without a session.
 *
 * A registry rather than reflected metadata: `SetMetadata` writes with `Reflect.defineMetadata`, which exists
 * only once something has imported `reflect-metadata`, and a guard that reads `undefined` out of a missing
 * polyfill has to guess. Whether it guesses "public" or "private" is a security decision nobody wrote down. A
 * `WeakSet` either holds the exact function or it does not, and it releases the entry with the class.
 */
const publicTargets = new WeakSet<object>();

/**
 * Marks one handler, or a whole controller, as reachable without a session.
 *
 * A factory (`@Public()`) rather than a bare decorator, so it reads like every other Nest decorator in a
 * controller and so a later `@Public("reason")` argument would not silently change what it matches.
 *
 * The guard is bound application-wide, so this is the only way a route becomes public. The default direction is
 * the point: a controller added next month that forgets the decorator is protected by accident rather than
 * open by accident.
 */
export function Public(): MethodDecorator & ClassDecorator {
  return ((target: object, propertyKey?: string | symbol, descriptor?: PropertyDescriptor): void => {
    if (propertyKey === undefined) {
      publicTargets.add(target);
      return;
    }
    const handler = descriptor?.value ?? (target as Record<string | symbol, unknown>)[propertyKey];
    if (typeof handler === "function") publicTargets.add(handler);
  }) as MethodDecorator & ClassDecorator;
}

export const isPublicHandler = (context: ExecutionContext): boolean => {
  const handler = context.getHandler() as unknown as object | undefined;
  const controller = context.getClass() as unknown as object | undefined;
  return (
    (handler !== undefined && publicTargets.has(handler)) ||
    (controller !== undefined && publicTargets.has(controller))
  );
};

/**
 * `@CurrentPrincipal() who: Principal` in a controller signature.
 *
 * Throws rather than handing back `undefined` when no principal is attached. A controller that asks the
 * question is asserting its route is private, and the only ways that assertion can be false are a route
 * marked `@Public()` that should not have been, or a guard that did not run. Either way the answer is 401;
 * `undefined` would be a `TypeError` inside the handler and a 500 for the caller.
 */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Principal => {
    const principal = context.switchToHttp().getRequest<RequestWithPrincipal>().auth;
    if (principal === undefined) {
      throw new UnauthorizedException("This request has no verified session, so there is no account to act as.");
    }
    return principal;
  },
);
