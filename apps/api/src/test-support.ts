import { createAccessTokenVerifier, loadAuthConfig, type AuthConfig } from "@scalevia/auth";
import { goTrueClaims, hmacToken } from "@scalevia/auth/testing";
import type { Database } from "@scalevia/database";

/**
 * Fixtures shared by the API's HTTP suites.
 *
 * These build a real verifier and sign real tokens rather than stubbing the guard's collaborator. The
 * distinction matters for what is being proved: a stubbed `verify()` that returns an object tests that the
 * guard reads a field, while an HMAC token signed with the provider's secret tests that a header arriving
 * over a socket reaches that check intact — including the `Authorization` parsing, the algorithm pinning and
 * the claim validation that a stub would skip.
 */

/** Test-only, never a deployment value; `loadAuthConfig` refuses anything shorter than 32 characters. */
export const TEST_SECRET = "api-test-secret-not-for-a-real-project-0123456789";
export const TEST_ISSUER = "http://127.0.0.1:54321/auth/v1";

/** `loadAuthConfig` reads strings, so an override that arrives as a number is a bug this type catches. */
type AuthEnv = Record<string, string>;

export const testAuthConfig = (overrides: AuthEnv = {}): AuthConfig =>
  loadAuthConfig({
    AUTH_MODE: "secret",
    AUTH_ISSUER: TEST_ISSUER,
    AUTH_AUDIENCE: "authenticated",
    AUTH_JWT_SECRET: TEST_SECRET,
    // Fixed rather than the default 10 so a token minted with `exp` in the past stays rejected no matter how
    // the machine's clock is behaving; the expiry tests depend on the tolerance not absorbing them.
    AUTH_CLOCK_TOLERANCE_SEC: "0",
    ...overrides,
  });

export const testVerifier = (overrides: AuthEnv = {}) =>
  createAccessTokenVerifier(testAuthConfig(overrides));

/**
 * A signed HS256 access token, with the claims a hosted GoTrue would put in one.
 *
 * Overrides are spread last so a test can break exactly one thing — `iss`, `role`, `exp`, `sub` — and know the
 * rest of the token is still valid. That precision is what makes a refusal code mean something: a token that
 * fails two rules reports whichever the verifier reaches first, and the test then asserts on the order rather
 * than on the rule.
 */
export const accessToken = (claims: Record<string, unknown> = {}): string =>
  hmacToken({ alg: "HS256", typ: "JWT" }, goTrueClaims(TEST_ISSUER, "authenticated", claims), TEST_SECRET);

/** The same token with a signature that no longer matches its payload. */
export const tamperedToken = (claims: Record<string, unknown> = {}): string => {
  const token = accessToken(claims);
  const [head, body] = token.split(".");
  return `${head}.${body}.${"A".repeat((token.split(".")[2] ?? "").length)}`;
};

/**
 * A database handle that fails the moment anything queries it, and counts how often it was asked.
 *
 * Used by the refusal suites, where it does double duty: it proves the guard rejects a request *before* it
 * touches a row, because a path that reached this handle would throw and answer 500 instead of the 401 under
 * test. Only `pool.connect` is ever reached — `withPrivilegedTransaction` is the sole consumer in these
 * routes — so the rest of the shape is a type requirement rather than something exercised.
 */
export const DB_TOUCHED = "the request reached the database, which this test forbids";

export type RefusingDatabase = {
  readonly database: Database;
  /** Queries attempted, so "the refusal happened first" is an assertion rather than an assumption. */
  readonly touches: () => number;
};

export const refusingDatabase = (): RefusingDatabase => {
  let attempts = 0;
  return {
    touches: () => attempts,
    database: {
      pool: {
        connect: () => {
          attempts += 1;
          return Promise.reject(new Error(DB_TOUCHED));
        },
        end: () => Promise.resolve(),
      },
      db: {},
      config: {},
    } as unknown as Database,
  };
};
