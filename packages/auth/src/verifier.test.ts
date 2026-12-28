import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AuthConfig } from "./config";
import {
  acceptedFor,
  es256Key,
  goTrueClaims,
  hmacToken,
  publicJwk,
  publicPem,
  refusalFor,
  rs256Key,
  signToken,
  startJwksServer,
  type JwksServer,
  type TestKey,
} from "./test-support";
import { bearerToken, createAccessTokenVerifier } from "./verifier";

const AUDIENCE = "authenticated";

let key: TestKey;
let other: TestKey;
let server: JwksServer;
// Named as the jwks member of the union so a test can spread it; `{ ...config, x }` over the whole union
// widens back to a union, and the secret branch then rejects `jwksUrl`.
let config: Extract<AuthConfig, { mode: "jwks" }>;

beforeAll(async () => {
  key = await es256Key();
  other = await es256Key();
  server = await startJwksServer([publicJwk(key, "ES256")]);
  config = {
    mode: "jwks",
    issuer: server.issuer,
    audience: AUDIENCE,
    jwksUrl: server.url,
    clockToleranceSec: 10,
    maxTokenBytes: 16_384,
  };
});

afterAll(async () => {
  await server.close();
});

const validToken = (overrides: Record<string, unknown> = {}): Promise<string> =>
  signToken(key, goTrueClaims(server.issuer, AUDIENCE, overrides));

describe("accepting a real access token", () => {
  it("resolves the identity the application stores", async () => {
    const verifier = createAccessTokenVerifier(config);
    const claims = await acceptedFor(verifier, await validToken());
    // The subject is what `app_user.identity_subject` holds; the email is normalised the same way the
    // schema's unique index normalises it.
    expect(claims.subject).toBe("3f2a1b4c-5d6e-7f80-91a2-b3c4d5e6f708");
    expect(claims.email).toBe("owner@example.com");
    expect(claims.emailVerified).toBe(true);
    expect(claims.sessionId).toBe("9a8b7c6d-5e4f-3a2b-1c0d-9e8f7a6b5c4d");
    expect(claims.providerRole).toBe("authenticated");
    expect(claims.issuer).toBe(server.issuer);
    expect(claims.audience).toBe(AUDIENCE);
    expect(claims.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("resolves the key from the configured endpoint, then caches it", async () => {
    // A fresh verifier has its own key cache, so the counts below describe this verifier's traffic rather
    // than whatever an earlier case in the file happened to fetch.
    const verifier = createAccessTokenVerifier(config);
    const before = server.requests;
    await verifier.verify(await validToken());
    const afterFirst = server.requests;
    // The key came from the issuer, not from the token: an unread cache means a request went out.
    expect(afterFirst).toBeGreaterThan(before);
    // And the next request does not add a round trip to the provider, which is what keeps a page of leads
    // from becoming forty fetches of the same public document.
    await verifier.verify(await validToken());
    expect(server.requests).toBe(afterFirst);
  });

  it("accepts RS256 because the allowlist is a set, not one accidental entry", async () => {
    const rsa = await rs256Key();
    const local = await startJwksServer([publicJwk(rsa, "RS256")]);
    try {
      const verifier = createAccessTokenVerifier({ ...config, issuer: local.issuer, jwksUrl: local.url });
      const token = await signToken(rsa, goTrueClaims(local.issuer, AUDIENCE), { alg: "RS256" });
      expect((await verifier.verify(token)).subject).toBe("3f2a1b4c-5d6e-7f80-91a2-b3c4d5e6f708");
    } finally {
      await local.close();
    }
  });

  it("accepts an audience presented as an array", async () => {
    const verifier = createAccessTokenVerifier(config);
    const token = await validToken({ aud: [AUDIENCE] });
    expect((await verifier.verify(token)).audience).toBe(AUDIENCE);
  });

  it("tolerates a few seconds of clock skew and refuses an hour of it", async () => {
    const verifier = createAccessTokenVerifier(config);
    const now = Math.floor(Date.now() / 1000);
    // Supabase's API host and this machine are not guaranteed to agree on the clock, so a zero tolerance
    // would log users out at random. The bound is what stops the tolerance becoming "no expiry".
    await expect(verifier.verify(await validToken({ exp: now - 5, iat: now - 3605 }))).resolves.toBeTruthy();
    expect((await refusalFor(verifier, await validToken({ exp: now - 3600, iat: now - 7200 }))).code).toBe(
      "token_expired",
    );
  });
});

describe("refusing a token that is not what it claims", () => {
  it("rejects the algorithm-confusion attack: HS256 signed with the published public key", async () => {
    const verifier = createAccessTokenVerifier(config);
    const pem = await publicPem(key);
    const claims = goTrueClaims(server.issuer, AUDIENCE);
    const attacked = hmacToken({ alg: "HS256", typ: "JWT", kid: key.kid }, claims, pem);
    const refusal = await refusalFor(verifier, attacked);
    // Refused before any key lookup or signature attempt, so the public key is never used as a secret.
    expect(refusal.code).toBe("token_algorithm");
    expect(refusal.status).toBe(401);
  });

  it("rejects an unsigned alg:none token", async () => {
    const verifier = createAccessTokenVerifier(config);
    const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
    const none = `${encode({ alg: "none", typ: "JWT" })}.${encode(
      goTrueClaims(server.issuer, AUDIENCE),
    )}.`;
    expect((await refusalFor(verifier, none)).code).toBe("token_algorithm");
  });

  it("refuses an algorithm name that is free text, without repeating it", async () => {
    const verifier = createAccessTokenVerifier(config);
    const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
    // The header's "alg" is caller-chosen bytes and this refusal is written to be shown to a user, so a
    // value carrying a newline or an escape sequence must not reach the message the logs and prints.
    const injected = "HS256\n[0000] FAKE-LOG-LINE \u001b[31m";
    const forged = `${encode({ alg: injected })}.${encode(goTrueClaims(server.issuer, AUDIENCE))}.x`;
    const refusal = await refusalFor(verifier, forged);
    expect(refusal.code).toBe("token_algorithm");
    expect(refusal.message).not.toContain("HS256");
    expect(refusal.message).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  it("rejects a token whose payload was edited after signing", async () => {
    const verifier = createAccessTokenVerifier(config);
    const token = await validToken();
    const [header, , signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify(goTrueClaims(server.issuer, AUDIENCE, { sub: "00000000-0000-4000-8000-000000000001" })),
    ).toString("base64url");
    const refusal = await refusalFor(verifier, `${String(header)}.${forged}.${String(signature)}`);
    expect(refusal.code).toBe("token_signature");
  });

  it("rejects a token signed by a key the issuer does not publish, even with a real kid", async () => {
    const verifier = createAccessTokenVerifier(config);
    // Same kid, different key: this is what a stolen-or-forged credential looks like, and it is the check
    // that the key really came from the endpoint rather than from the header.
    const token = await signToken(other, goTrueClaims(server.issuer, AUDIENCE), { kid: key.kid });
    expect((await refusalFor(verifier, token)).code).toBe("token_signature");
  });

  it("rejects a token naming a kid that is not published", async () => {
    const verifier = createAccessTokenVerifier(config);
    const token = await signToken(key, goTrueClaims(server.issuer, AUDIENCE), { kid: "rotated-away" });
    const refusal = await refusalFor(verifier, token);
    // 503, not 401: the client's session may be fine, our view of the provider's keys is not.
    expect(refusal.code).toBe("key_unavailable");
    expect(refusal.status).toBe(503);
  });

  it("rejects the wrong issuer and the wrong audience", async () => {
    const verifier = createAccessTokenVerifier(config);
    expect((await refusalFor(verifier, await validToken({ iss: "https://elsewhere.example/auth/v1" }))).code).toBe(
      "token_issuer",
    );
    expect((await refusalFor(verifier, await validToken({ aud: "service_role" }))).code).toBe("token_audience");
  });

  it("rejects a token truncated to two segments", async () => {
    const verifier = createAccessTokenVerifier(config);
    const token = await validToken();
    expect((await refusalFor(verifier, token.slice(0, token.lastIndexOf(".")))).code).toBe("token_malformed");
  });

  it("rejects text that is not a JWT at all", async () => {
    const verifier = createAccessTokenVerifier(config);
    // "{}" is not valid base64url, so the header never even becomes JSON.
    expect((await refusalFor(verifier, "not-a-token")).code).toBe("token_malformed");
    // A decodable header with no algorithm cannot be checked either, and says so with its own code.
    const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
    expect((await refusalFor(verifier, `${encode({})}.${encode({})}.x`)).code).toBe("token_algorithm");
  });

  it("refuses a token larger than the configured bound before parsing it", async () => {
    const verifier = createAccessTokenVerifier({ ...config, maxTokenBytes: 2048 });
    const bloated = await validToken({ pad: randomBytes(3000).toString("base64") });
    const refusal = await refusalFor(verifier, bloated);
    expect(refusal.code).toBe("token_too_large");
    expect(refusal.message).toContain("2048");
  });

  it("refuses an absent or empty token", async () => {
    const verifier = createAccessTokenVerifier(config);
    for (const value of [null, undefined, "", "   "]) {
      expect((await refusalFor(verifier, value)).code).toBe("token_missing");
    }
  });

  it("never puts the token in a refusal message", async () => {
    const verifier = createAccessTokenVerifier(config);
    const token = await validToken({ iss: "https://elsewhere.example/auth/v1" });
    const refusal = await refusalFor(verifier, token);
    expect(refusal.message).not.toContain(token);
    expect(refusal.message).not.toMatch(/eyJ/);
  });
});

describe("a valid signature is not a session", () => {
  it("refuses the project's anon API key, which is a signed JWT", async () => {
    const verifier = createAccessTokenVerifier(config);
    // Real shape of a Supabase anon/service key: valid signature, valid issuer, valid audience, long expiry,
    // and no user subject. Accepting it would turn a key that ships in a public web bundle into a login.
    const anonKey = await validToken({ role: "anon", sub: undefined, exp: Math.floor(Date.now() / 1000) + 10 * 365 * 86_400 });
    const refusal = await refusalFor(verifier, anonKey);
    expect(refusal.code).toBe("token_subject");
  });

  it("refuses a service_role token that does carry a subject", async () => {
    const verifier = createAccessTokenVerifier(config);
    const token = await validToken({ role: "service_role" });
    const refusal = await refusalFor(verifier, token);
    expect(refusal.code).toBe("token_not_a_user_session");
    expect(refusal.message).toContain("service_role");
  });

  it("refuses a subject that is not a user id", async () => {
    const verifier = createAccessTokenVerifier(config);
    expect((await refusalFor(verifier, await validToken({ sub: "root" }))).code).toBe("token_subject");
    expect((await refusalFor(verifier, await validToken({ sub: 42 }))).code).toBe("token_subject");
  });

  it("refuses a session with no email rather than inventing one", async () => {
    const verifier = createAccessTokenVerifier(config);
    expect((await refusalFor(verifier, await validToken({ email: undefined }))).code).toBe("token_email_missing");
    expect((await refusalFor(verifier, await validToken({ email: "   " }))).code).toBe("token_email_missing");
  });

  it("treats a missing email_verified claim as unverified, never as verified", async () => {
    const verifier = createAccessTokenVerifier(config);
    const claims = await acceptedFor(verifier, await validToken({ email_verified: undefined }));
    expect(claims.emailVerified).toBe(false);
  });

  it("refuses a token with no expiry, because signing out could not end it", async () => {
    const verifier = createAccessTokenVerifier(config);
    expect((await refusalFor(verifier, await validToken({ exp: undefined }))).code).toBe("token_malformed");
  });
});

describe("when the provider cannot be reached", () => {
  it("reports 503 rather than telling the user to sign in again", async () => {
    server.serve("unreachable");
    try {
      // A fresh verifier so the failing fetch is not hidden by a still-valid cached key set.
      const verifier = createAccessTokenVerifier(config);
      const refusal = await refusalFor(verifier, await validToken());
      expect(refusal.code).toBe("identity_provider_unreachable");
      expect(refusal.status).toBe(503);
    } finally {
      server.serve([publicJwk(key, "ES256")]);
    }
  });

  it("picks up a rotated key on a new verifier", async () => {
    const rotated = await es256Key();
    server.serve([publicJwk(rotated, "ES256")]);
    try {
      const verifier = createAccessTokenVerifier(config);
      const token = await signToken(rotated, goTrueClaims(server.issuer, AUDIENCE));
      expect((await verifier.verify(token)).subject).toBe("3f2a1b4c-5d6e-7f80-91a2-b3c4d5e6f708");
    } finally {
      server.serve([publicJwk(key, "ES256")]);
    }
  });
});

describe("HS256 mode, for a self-hosted GoTrue", () => {
  const secret = "scalevia-self-hosted-gotrue-secret-0123456789";
  const hmacConfig: AuthConfig = {
    mode: "secret",
    issuer: "https://auth.internal.example/auth/v1",
    audience: AUDIENCE,
    secret,
    clockToleranceSec: 10,
    maxTokenBytes: 16_384,
  };

  const claims = goTrueClaims(hmacConfig.issuer, AUDIENCE);

  it("accepts a token signed with the shared secret", async () => {
    const verifier = createAccessTokenVerifier(hmacConfig);
    const token = hmacToken({ alg: "HS256", typ: "JWT" }, claims, secret);
    expect((await verifier.verify(token)).email).toBe("owner@example.com");
  });

  it("refuses the same token under a different secret", async () => {
    const verifier = createAccessTokenVerifier(hmacConfig);
    const token = hmacToken({ alg: "HS256", typ: "JWT" }, claims, "another-secret-value-0123456789abcdef");
    expect((await refusalFor(verifier, token)).code).toBe("token_signature");
  });

  it("refuses HS512 and ES256, so a hosted token cannot be replayed against a self-hosted config", async () => {
    const verifier = createAccessTokenVerifier(hmacConfig);
    const strong = hmacToken({ alg: "HS512", typ: "JWT" }, claims, secret);
    expect((await refusalFor(verifier, strong)).code).toBe("token_algorithm");
    const asymmetric = await signToken(key, claims);
    expect((await refusalFor(verifier, asymmetric)).code).toBe("token_algorithm");
  });
});

describe("reading the Authorization header", () => {
  const token = "aaaa.bbbb.cccc";

  it("accepts the scheme in any case and trims surrounding space", () => {
    expect(bearerToken(`Bearer ${token}`)).toBe(token);
    expect(bearerToken(`bearer ${token}`)).toBe(token);
    expect(bearerToken(`  BEARER ${token}  `)).toBe(token);
  });

  it("refuses anything that is not exactly one bearer value", () => {
    expect(bearerToken(undefined)).toBeNull();
    expect(bearerToken("")).toBeNull();
    // A repeated header means two identities are in play; choosing one silently is worse than refusing.
    expect(bearerToken([`Bearer ${token}`, `Bearer ${token}`])).toBeNull();
    expect(bearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(bearerToken("Bearer")).toBeNull();
    expect(bearerToken(`Bearer ${token} extra`)).toBeNull();
    expect(bearerToken(`Bearer${token}`)).toBeNull();
  });
});
