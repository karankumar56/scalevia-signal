import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { AuthError, authFailureStatus, type AccessTokenVerifier } from "@scalevia/auth";
import { goTrueClaims, hmacToken } from "@scalevia/auth/testing";
import { describe, expect, it } from "vitest";
import { Public, type RequestWithPrincipal } from "./principal";
import { SessionGuard } from "./session.guard";
import {
  accessToken,
  DB_TOUCHED,
  refusingDatabase,
  tamperedToken,
  TEST_ISSUER,
  testVerifier,
} from "../test-support";

/**
 * The guard's decisions, one request object at a time.
 *
 * No HTTP server here: what is under test is the order of checks and what each one throws, and both are
 * reachable by calling `canActivate`. What that cannot show — that `app_user` really gains a row, that a
 * suspension is honoured — is in `auth.http.test.ts` over real sockets against the real database.
 *
 * The verifier is the real one with a real signed token rather than a stub. A stub that returns a claim
 * object proves the guard reads `claims.subject`; this proves the header survives parsing, base64url, key
 * selection and claim validation and still reaches the guard intact, which is the chain that has to hold.
 */

@Public()
class ReadinessLike {
  probe(): void {}
}

class PrivateController {
  @Public()
  anonymous(): void {}

  listed(): void {}
}

/**
 * A stand-in for the request context Nest hands a guard.
 *
 * `getHandler` returns the function on the prototype, which is the exact object a method decorator saw — that
 * identity is what the `@Public()` registry is keyed on, so a fixture that returned a copy of the method would
 * test nothing.
 */
const contextFor = (
  controller: object,
  method: string,
  request: RequestWithPrincipal,
): ExecutionContext => {
  const container = controller as { prototype?: Record<string, unknown> } & Record<string, unknown>;
  const target = container.prototype ?? container;
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => target[method],
    getClass: () => controller,
    getType: () => "http",
    getArgs: () => [],
  } as unknown as ExecutionContext;
};

type Harness = {
  readonly guard: SessionGuard;
  readonly touches: () => number;
};

const harness = (verifier: AccessTokenVerifier = testVerifier()): Harness => {
  const trap = refusingDatabase();
  return { guard: new SessionGuard(verifier, trap.database), touches: trap.touches };
};

/** Runs the guard and returns what it threw, failing the caller if it returned instead. */
const refusalFrom = async (
  guard: SessionGuard,
  target: object,
  method: string,
  request: RequestWithPrincipal,
): Promise<unknown> => {
  try {
    await guard.canActivate(contextFor(target, method, request));
  } catch (error) {
    return error;
  }
  throw new Error("expected the guard to refuse, but it let the request through");
};

describe("session guard: public routes", () => {
  it("lets a handler on a public controller run with no token at all", async () => {
    const { guard, touches } = harness();
    const request: RequestWithPrincipal = { headers: {} };
    await expect(guard.canActivate(contextFor(ReadinessLike, "probe", request))).resolves.toBe(true);
    expect(request.auth).toBeUndefined();
    expect(touches()).toBe(0);
  });

  it("protects the other handler of a class that declares one public method", async () => {
    const { guard } = harness();
    await expect(guard.canActivate(contextFor(PrivateController, "anonymous", { headers: {} }))).resolves.toBe(
      true,
    );
    const error = await refusalFrom(guard, PrivateController, "listed", { headers: {} });
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe("token_missing");
  });

  it("does not treat an unknown handler as public because nothing named it", async () => {
    const { guard } = harness();
    const error = await refusalFrom(guard, class Untouched {}, "anything", { headers: {} });
    // `getClass()` on a class nobody decorated, and a handler name that resolves to undefined: the answer is
    // still a refusal. A guard that threw here would turn a routing detail into a 500.
    expect(error).toBeInstanceOf(AuthError);
  });
});

describe("session guard: token refusal", () => {
  const now = () => Math.floor(Date.now() / 1000);

  const cases: readonly { readonly name: string; readonly header: string | string[] | undefined; readonly code: string }[] =
    [
      { name: "no authorization header", header: undefined, code: "token_missing" },
      { name: "a bearer scheme with no value", header: "Bearer", code: "token_missing" },
      { name: "a different scheme", header: "Basic dXNlcjpwdA==", code: "token_missing" },
      {
        name: "two bearer headers",
        header: [`Bearer ${accessToken()}`, `Bearer ${accessToken()}`],
        code: "token_missing",
      },
      { name: "a string that is not a JWS", header: "Bearer not-a-jwt", code: "token_malformed" },
      {
        name: "an empty token",
        header: "Bearer   ",
        code: "token_missing",
      },
      {
        name: "an algorithm this mode will not use",
        header: `Bearer ${hmacToken({ alg: "HS512" }, goTrueClaims(TEST_ISSUER, "authenticated"), "x".repeat(40))}`,
        code: "token_algorithm",
      },
      {
        name: "an asymmetric header in secret mode",
        header: `Bearer ${hmacToken({ alg: "ES256" }, goTrueClaims(TEST_ISSUER, "authenticated"), "x".repeat(40))}`,
        code: "token_algorithm",
      },
      { name: "a payload changed after signing", header: `Bearer ${tamperedToken()}`, code: "token_signature" },
      {
        name: "a token from another issuer",
        header: `Bearer ${accessToken({ iss: "http://127.0.0.1:65000/auth/v1" })}`,
        code: "token_issuer",
      },
      {
        name: "a token minted for another audience",
        header: `Bearer ${accessToken({ aud: "service-profile" })}`,
        code: "token_audience",
      },
      {
        name: "a token past its expiry",
        header: `Bearer ${accessToken({ exp: now() - 120, iat: now() - 3_720 })}`,
        code: "token_expired",
      },
      {
        name: "a token that is not valid yet",
        header: `Bearer ${accessToken({ iat: now() + 600, nbf: now() + 600, exp: now() + 4_200 })}`,
        code: "token_not_yet_valid",
      },
      {
        name: "a subject that is not a user id",
        header: `Bearer ${accessToken({ sub: "user_acme_1" })}`,
        code: "token_subject",
      },
      {
        name: "the anon API key",
        header: `Bearer ${accessToken({ role: "anon", sub: randomUUID() })}`,
        code: "token_not_a_user_session",
      },
      {
        name: "the service role key",
        header: `Bearer ${accessToken({ role: "service_role", sub: randomUUID() })}`,
        code: "token_not_a_user_session",
      },
      {
        name: "a session with no email",
        header: `Bearer ${accessToken({ email: undefined })}`,
        code: "token_email_missing",
      },
    ];

  it.each(cases)("refuses $name with its own code", async ({ header, code }) => {
    const { guard, touches } = harness();
    const request: RequestWithPrincipal = { headers: header === undefined ? {} : { authorization: header } };
    const error = await refusalFrom(guard, PrivateController, "listed", request);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe(code);
    // The status is the client's instruction, so it travels with the error rather than being re-derived here.
    expect((error as AuthError).status).toBe(authFailureStatus((error as AuthError).code));
    expect(touches()).toBe(0);
  });

  it("refuses a token above the configured size limit", async () => {
    const { guard } = harness(testVerifier({ AUTH_MAX_TOKEN_BYTES: "1024" }));
    const request: RequestWithPrincipal = {
      headers: { authorization: `Bearer ${accessToken({ pad: "y".repeat(4_000) })}` },
    };
    const error = await refusalFrom(guard, PrivateController, "listed", request);
    expect((error as AuthError).code).toBe("token_too_large");
  });

  it("refuses a request that has no headers object at all", async () => {
    const { guard } = harness();
    const error = await refusalFrom(guard, PrivateController, "listed", {});
    expect((error as AuthError).code).toBe("token_missing");
  });

  it("accepts the bearer scheme in lower case and moves on to the account", async () => {
    const { guard, touches } = harness();
    const request: RequestWithPrincipal = { headers: { authorization: `bearer ${accessToken()}` } };
    // Nothing below this line is a token question any more: the refusal that comes back is the database
    // saying it was asked, which is the proof the token passed verification and provisioning was attempted.
    await expect(guard.canActivate(contextFor(PrivateController, "listed", request))).rejects.toThrow(DB_TOUCHED);
    expect(touches()).toBe(1);
    expect(request.auth).toBeUndefined();
  });

  it("carries a provider outage through as 503 rather than a sign-out", async () => {
    const outage = new AuthError("identity_provider_unreachable", "The identity provider's keys are unreachable.");
    const broken: AccessTokenVerifier = {
      mode: "secret",
      issuer: TEST_ISSUER,
      verify: () => Promise.reject(outage),
    };
    const { guard, touches } = harness(broken);
    const error = await refusalFrom(guard, PrivateController, "listed", {
      headers: { authorization: `Bearer ${accessToken()}` },
    });
    // Same instance, not a copy: the client's retry rule depends on the 503 surviving this hop.
    expect(error).toBe(outage);
    expect((error as AuthError).status).toBe(503);
    expect(touches()).toBe(0);
  });

  it("says nothing about a verifier that failed for a reason of its own", async () => {
    const leaky: AccessTokenVerifier = {
      mode: "secret",
      issuer: TEST_ISSUER,
      verify: () => Promise.reject(new Error("connect ECONNREFUSED postgres://owner:hunter2@db.internal:5432/postgres")),
    };
    const { guard } = harness(leaky);
    const error = await refusalFrom(guard, PrivateController, "listed", {
      headers: { authorization: `Bearer ${accessToken()}` },
    });
    expect(error).toBeInstanceOf(UnauthorizedException);
    const body = JSON.stringify((error as UnauthorizedException).getResponse());
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("db.internal");
    expect(body).toContain("could not be verified");
  });
});
