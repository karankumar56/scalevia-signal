import { describe, expect, it } from "vitest";
import { identityFromClaims } from "./claims";
import { AuthError } from "./failures";

const ISSUER = "https://project.supabase.co/auth/v1";
const EXPECTED = { issuer: ISSUER, audience: "authenticated" };

const uuid = "3f2a1b4c-5d6e-7f80-91a2-b3c4d5e6f708";

const claims = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  sub: uuid,
  email: "owner@example.com",
  email_verified: true,
  role: "authenticated",
  iss: ISSUER,
  aud: "authenticated",
  iat: 1_767_100_000,
  exp: 1_767_103_600,
  ...overrides,
});

const codeFor = (overrides: Record<string, unknown>): string => {
  try {
    identityFromClaims(claims(overrides), EXPECTED);
  } catch (error) {
    if (error instanceof AuthError) return error.code;
    throw error;
  }
  throw new Error("expected the claim set to be refused");
};

describe("reading an identity out of verified claims", () => {
  it("passes through the fields the application needs", () => {
    const identity = identityFromClaims(claims({ session_id: "session-1" }), EXPECTED);
    expect(identity).toEqual({
      subject: uuid,
      email: "owner@example.com",
      emailVerified: true,
      issuer: ISSUER,
      audience: "authenticated",
      sessionId: "session-1",
      providerRole: "authenticated",
      issuedAt: 1_767_100_000,
      expiresAt: 1_767_103_600,
    });
  });

  it("normalises the email the way the stored index does", () => {
    const identity = identityFromClaims(claims({ email: "  Owner@Example.COM  " }), EXPECTED);
    expect(identity.email).toBe("owner@example.com");
  });

  it("accepts an audience given as a one-element array, which RFC 7519 allows", () => {
    expect(identityFromClaims(claims({ aud: ["authenticated"] }), EXPECTED).audience).toBe("authenticated");
  });

  it("reports a session without a session id as unknown rather than guessing one", () => {
    expect(identityFromClaims(claims({ session_id: undefined }), EXPECTED).sessionId).toBeNull();
  });

  it("treats verification as something only the provider can assert", () => {
    for (const value of [undefined, false, "true", 1, null]) {
      expect(identityFromClaims(claims({ email_verified: value }), EXPECTED).emailVerified).toBe(false);
    }
  });
});

describe("refusing a claim set that cannot identify a person", () => {
  const badSubjects: readonly (readonly [string, unknown])[] = [
    ["absent", undefined],
    ["not a uuid", "user-1"],
    ["an empty string", ""],
    ["a number", 12345],
    ["a uuid forged from other characters", "3f2a1b4c-5d6e-7f80-91a2-b3c4d5e6f70g"],
  ];
  for (const [label, value] of badSubjects) {
    it(`refuses a subject that is ${label}`, () => {
      expect(codeFor({ sub: value })).toBe("token_subject");
    });
  }

  for (const role of ["anon", "service_role"] as const) {
    it(`refuses a ${role} credential`, () => {
      expect(codeFor({ role })).toBe("token_not_a_user_session");
    });
  }

  const badEmails: readonly (readonly [string, unknown])[] = [
    ["absent", undefined],
    ["blank", "   "],
    ["not a string", 42],
    ["longer than any real address", `${"a".repeat(400)}@example.com`],
    ["carrying a newline", "owner@example.com\nBcc: victim@example.com"],
  ];
  for (const [label, value] of badEmails) {
    it(`refuses an email that is ${label}`, () => {
      expect(codeFor({ email: value })).toBe("token_email_missing");
    });
  }

  it("refuses a token that never expires", () => {
    expect(codeFor({ exp: undefined })).toBe("token_malformed");
  });

  it("refuses a numeric date that is not a number", () => {
    expect(codeFor({ exp: "1767103600" })).toBe("token_malformed");
    expect(codeFor({ iat: Number.NaN })).toBe("token_malformed");
  });

  it("refuses an issuer or audience that does not match this API's configuration", () => {
    expect(codeFor({ iss: "https://other.supabase.co/auth/v1" })).toBe("token_issuer");
    expect(codeFor({ iss: `${ISSUER}/` })).toBe("token_issuer");
    expect(codeFor({ aud: "anonymous" })).toBe("token_audience");
    expect(codeFor({ aud: undefined })).toBe("token_audience");
  });

  it("refuses a claim whose type is wrong instead of coercing it", () => {
    expect(codeFor({ role: 7 })).toBe("token_malformed");
    expect(codeFor({ session_id: {} })).toBe("token_malformed");
  });
});

describe("what a refusal is allowed to say", () => {
  it("names the rule without repeating the value that broke it", () => {
    // The subject and email belong to a real person; the message goes to logs and to the caller's browser.
    const message = (() => {
      try {
        identityFromClaims(claims({ email: "private.person@example.com", sub: "not-a-uuid" }), EXPECTED);
      } catch (error) {
        return (error as AuthError).message;
      }
      throw new Error("expected a refusal");
    })();
    expect(message).not.toContain("private.person");
    expect(message).not.toContain("not-a-uuid");
    expect(message).toContain("subject");
  });

  it("assigns 401 to every claim refusal, since none of them are the provider's fault", () => {
    for (const overrides of [
      { sub: undefined },
      { role: "anon" },
      { email: undefined },
      { exp: undefined },
      { iss: "https://other.example" },
      { aud: "nope" },
    ]) {
      try {
        identityFromClaims(claims(overrides), EXPECTED);
      } catch (error) {
        expect(error).toBeInstanceOf(AuthError);
        expect((error as AuthError).status).toBe(401);
        continue;
      }
      throw new Error("expected a refusal");
    }
  });
});
