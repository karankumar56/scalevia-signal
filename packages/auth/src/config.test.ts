import { describe, expect, it } from "vitest";
import { AuthConfigError, loadAuthConfig } from "./config";

const BASE = {
  AUTH_MODE: "jwks",
  AUTH_ISSUER: "https://project.supabase.co/auth/v1",
  AUTH_JWKS_URL: "https://project.supabase.co/auth/v1/.well-known/jwks.json",
};

const load = (overrides: Record<string, string | undefined> = {}) =>
  loadAuthConfig({ ...BASE, ...overrides });

const messageFor = (overrides: Record<string, string | undefined>): string => {
  try {
    loadAuthConfig({ ...BASE, ...overrides });
  } catch (error) {
    expect(error).toBeInstanceOf(AuthConfigError);
    return (error as AuthConfigError).message;
  }
  throw new Error("expected the configuration to be refused");
};

describe("choosing how tokens are verified", () => {
  it("refuses to start with no mode at all", () => {
    try {
      loadAuthConfig({});
    } catch (error) {
      expect(error).toBeInstanceOf(AuthConfigError);
      const message = (error as AuthConfigError).message;
      expect(message).toContain("AUTH_MODE is not set");
      // The message has to be actionable from the command line, without opening the docs first.
      expect(message).toContain("jwks");
      expect(message).toContain("secret");
      return;
    }
    throw new Error("an unconfigured API must not start");
  });

  it("has no value that switches authentication off", () => {
    for (const mode of ["none", "off", "disabled", "trust", "JWKS", ""]) {
      expect(messageFor({ AUTH_MODE: mode })).toMatch(/AUTH_MODE/);
    }
  });

  it("requires the URL in jwks mode and the secret in secret mode", () => {
    expect(messageFor({ AUTH_JWKS_URL: undefined })).toContain("AUTH_JWKS_URL");
    const secretMode = messageFor({ AUTH_MODE: "secret", AUTH_JWT_SECRET: undefined });
    expect(secretMode).toContain("AUTH_JWT_SECRET");
  });

  it("builds the mode's own shape, so an impossible pairing cannot be constructed", () => {
    const jwks = load();
    expect(jwks.mode).toBe("jwks");
    if (jwks.mode === "jwks") expect(jwks.jwksUrl).toBe(BASE.AUTH_JWKS_URL);

    const hmac = loadAuthConfig({
      AUTH_MODE: "secret",
      AUTH_ISSUER: "https://auth.internal.example/auth/v1",
      AUTH_JWT_SECRET: "a-self-hosted-gotrue-secret-0123456789",
    });
    expect(hmac.mode).toBe("secret");
  });

  it("never repeats a secret in the message that explains the refusal", () => {
    // Startup errors get pasted into issue reports and screenshots. The length is the useful part; the
    // value is a credential.
    const short = messageFor({ AUTH_MODE: "secret", AUTH_JWT_SECRET: "guessme-karans-dev-secret-42" });
    expect(short).not.toContain("guessme");
    const placeholder = messageFor({ AUTH_MODE: "secret", AUTH_JWT_SECRET: "<your-jwt-secret-0123456789>" });
    expect(placeholder).not.toContain("<your");
  });
});

describe("the issuer and key endpoint", () => {
  it("needs an issuer, because that is what separates two projects' tokens", () => {
    expect(messageFor({ AUTH_ISSUER: undefined })).toContain("AUTH_ISSUER is not set");
  });

  it("refuses credentials hidden in a URL", () => {
    expect(
      messageFor({
        AUTH_ISSUER: "https://user:pass@project.supabase.co/auth/v1",
        AUTH_JWKS_URL: "https://user:pass@project.supabase.co/auth/v1/.well-known/jwks.json",
      }),
    ).toContain("Credentials");
  });

  it("refuses a query string, which would make an exact match depend on parameter order", () => {
    expect(messageFor({ AUTH_ISSUER: "https://project.supabase.co/auth/v1?debug=1" })).toContain("query string");
  });

  it("refuses a non-http scheme", () => {
    expect(messageFor({ AUTH_ISSUER: "file:///tmp/keys" })).toContain("http");
    expect(messageFor({ AUTH_ISSUER: "not a url" })).toContain("absolute");
  });

  it("allows plain http only on localhost, so a bearer token never crosses a network in clear", () => {
    expect(loadAuthConfig({ AUTH_MODE: "jwks", AUTH_ISSUER: "http://localhost:54321/auth/v1", AUTH_JWKS_URL: "http://localhost:54321/auth/v1/.well-known/jwks.json" }).issuer).toBe("http://localhost:54321/auth/v1");
    expect(messageFor({ AUTH_ISSUER: "http://project.supabase.co/auth/v1" })).toContain("TLS");
  });

  it("catches a mistyped JWKS path instead of turning it into universal rejection", () => {
    expect(messageFor({ AUTH_JWKS_URL: "https://project.supabase.co/auth/v1/.well-known/jwks" })).toContain(
      "/jwks.json",
    );
  });

  it("normalises a trailing slash so a pasted value still matches", () => {
    expect(load({ AUTH_ISSUER: "https://project.supabase.co/auth/v1/" }).issuer).toBe(
      "https://project.supabase.co/auth/v1",
    );
  });
});

describe("the bounds a token must fit inside", () => {
  it("defaults the audience to what GoTrue issues", () => {
    expect(load().audience).toBe("authenticated");
  });

  it("refuses an audience that cannot be compared exactly", () => {
    expect(messageFor({ AUTH_AUDIENCE: "authenticated admin" })).toContain("AUTH_AUDIENCE");
    expect(messageFor({ AUTH_AUDIENCE: "*" })).toContain("AUTH_AUDIENCE");
  });

  it("caps the clock tolerance, because a large one is a longer session than the provider granted", () => {
    expect(load().clockToleranceSec).toBe(10);
    expect(load({ AUTH_CLOCK_TOLERANCE_SEC: "0" }).clockToleranceSec).toBe(0);
    expect(messageFor({ AUTH_CLOCK_TOLERANCE_SEC: "3600" })).toContain("AUTH_CLOCK_TOLERANCE_SEC");
    expect(messageFor({ AUTH_CLOCK_TOLERANCE_SEC: "1.5" })).toContain("integer");
  });

  it("keeps the token size bound inside a usable range", () => {
    expect(load().maxTokenBytes).toBe(16_384);
    expect(messageFor({ AUTH_MAX_TOKEN_BYTES: "10" })).toContain("AUTH_MAX_TOKEN_BYTES");
    expect(messageFor({ AUTH_MAX_TOKEN_BYTES: "100000000" })).toContain("AUTH_MAX_TOKEN_BYTES");
  });
});

describe("the HMAC secret, the part an operator sets by hand", () => {
  const secretEnv = (secret: string): Record<string, string | undefined> => ({
    AUTH_MODE: "secret",
    AUTH_ISSUER: "https://auth.internal.example/auth/v1",
    AUTH_JWT_SECRET: secret,
  });

  it("refuses a placeholder copied from the example file", () => {
    for (const placeholder of ["<your-jwt-secret>", "[jwt-secret]", "changeme12345678901234567890"]) {
      expect(() => loadAuthConfig(secretEnv(placeholder))).toThrow(AuthConfigError);
    }
  });

  it("refuses a secret short enough to brute-force offline from one captured token", () => {
    const message = ((): string => {
      try {
        loadAuthConfig(secretEnv("too-short-secret"));
      } catch (error) {
        return (error as AuthConfigError).message;
      }
      throw new Error("expected a short secret to be refused");
    })();
    expect(message).toContain("16 characters");
    expect(message).toContain("32");
  });

  it("accepts a secret of the length GoTrue issues", () => {
    expect(loadAuthConfig(secretEnv("a-self-hosted-gotrue-secret-0123456789")).mode).toBe("secret");
  });
});
