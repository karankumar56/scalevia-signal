import { describe, expect, it } from "vitest";
import { AUTH_FAILURE_CODES, AuthError, authError, authFailureStatus } from "./failures";

/**
 * The split between "you are not who you say" and "we could not tell".
 *
 * A client reacts to these two differently: a 401 discards the stored session and shows the sign-in page,
 * a 503 keeps the token and retries. That decision is made in the desktop shell and the web app, far from
 * this file, so a code added here with the wrong status produces users logged out during a provider outage
 * — a bug with no error message anywhere. These assertions are the contract the callers branch on.
 */

describe("the failure codes", () => {
  const providerSide = ["key_unavailable", "identity_provider_unreachable"] as const;

  it("splits into exactly two user-visible behaviours", () => {
    for (const code of AUTH_FAILURE_CODES) {
      const expected = (providerSide as readonly string[]).includes(code) ? 503 : 401;
      expect(authFailureStatus(code), `${code} must answer ${String(expected)}`).toBe(expected);
    }
  });

  it("places only this server's own failures on the retryable side", () => {
    // If a refusal ever moves to 503, this test names it, and the reviewer decides whether a client should
    // really keep a session it was told is unacceptable.
    const retryable = AUTH_FAILURE_CODES.filter((code) => authFailureStatus(code) === 503);
    expect(retryable.sort()).toEqual([...providerSide].sort());
  });

  it("is a closed list a switch statement can cover", () => {
    for (const code of AUTH_FAILURE_CODES) {
      // Stable, machine-parseable identifiers: these reach an error envelope and client retry logic.
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
    }
    expect(new Set(AUTH_FAILURE_CODES).size).toBe(AUTH_FAILURE_CODES.length);
  });

  it("carries its code and status on an ordinary Error", () => {
    const failure = authError("token_algorithm", "the token chose an algorithm this server will not use");
    expect(failure).toBeInstanceOf(Error);
    expect(failure.name).toBe("AuthError");
    expect(failure.code).toBe("token_algorithm");
    expect(failure.status).toBe(401);
    expect(new AuthError("key_unavailable", "no key")).toBeInstanceOf(AuthError);
  });
});
