import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { createHmac } from "node:crypto";
import { exportJWK, exportSPKI, generateKeyPair, SignJWT, type JWK } from "jose";

/** jose v6 returns Web Crypto key material; derived rather than named so it tracks the runtime. */
type CryptoMaterial = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
import type { IdentityClaims } from "./claims";
import { AuthError } from "./failures";

/**
 * Fixtures for the verifier suite.
 *
 * These build real keys and sign real tokens, and the JWKS is served by a real local HTTP server rather
 * than a stubbed fetch. `docs/PRODUCT-SPECIFICATION.md` allows mocks in tests but the value here is
 * different: the paths under test are key resolution, caching and network failure, so exercising the
 * actual fetch is what makes the assertions worth having.
 */

export type TestKey = {
  readonly kid: string;
  readonly public: CryptoMaterial;
  readonly private: CryptoMaterial;
  readonly jwk: JWK;
};

let kidCounter = 0;

/** A fresh ES256 pair with a `kid` that no other fixture reuses. */
export const es256Key = async (): Promise<TestKey> => {
  kidCounter += 1;
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  return {
    kid: `test-key-${String(kidCounter)}`,
    public: publicKey,
    private: privateKey,
    jwk: { ...(await exportJWK(publicKey)), kty: "EC" },
  };
};

/** An RSA pair, to show the allowlist is a set of algorithms rather than one accidental entry. */
export const rs256Key = async (): Promise<TestKey> => {
  kidCounter += 1;
  const { publicKey, privateKey } = await generateKeyPair("RS256", { modulusLength: 2048 });
  return {
    kid: `test-rsa-${String(kidCounter)}`,
    public: publicKey,
    private: privateKey,
    jwk: { ...(await exportJWK(publicKey)), kty: "RSA" },
  };
};

/**
 * Hand-builds an HMAC token, which `SignJWT` refuses to do with an asymmetric key.
 *
 * That refusal is the point of this helper: the algorithm-confusion attack needs the *public* key as an
 * HMAC secret, and the library will not express it, so the test has to.
 */
export const hmacToken = (
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  secret: string | Uint8Array,
): string => {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  const input = `${encode(header)}.${encode(claims)}`;
  const signature = createHmac("sha256", secret).update(input).digest("base64url");
  return `${input}.${signature}`;
};

/** The public half of a key in the PEM form an attacker can read from the published key set. */
export const publicPem = async (key: TestKey): Promise<string> => exportSPKI(key.public);

export const publicJwk = (key: TestKey, alg: string): JWK => ({
  ...key.jwk,
  kid: key.kid,
  alg,
  use: "sig",
  key_ops: ["verify"],
});

/** Signs a token with the given claims, header algorithm and kid, in that algorithm's own key type. */
export const signToken = async (
  key: TestKey,
  claims: Record<string, unknown>,
  options: { readonly alg?: string; readonly kid?: string | null } = {},
): Promise<string> => {
  const kid = options.kid === undefined ? key.kid : options.kid;
  const header: { alg: string; kid?: string } = { alg: options.alg ?? "ES256" };
  if (kid !== null) header.kid = kid;
  return new SignJWT(claims).setProtectedHeader(header).sign(key.private);
};

export type JwksServer = {
  readonly url: string;
  readonly issuer: string;
  requests: number;
  /** What the endpoint answers now — tests mutate this to rotate keys or take the endpoint down. */
  serve: (keys: readonly JWK[] | "unreachable") => void;
  close: () => Promise<void>;
};

export const startJwksServer = async (keys: readonly JWK[]): Promise<JwksServer> => {
  let current: readonly JWK[] | "unreachable" = keys;
  const server = http.createServer((req, res) => {
    if (req.url !== "/auth/v1/.well-known/jwks.json") {
      res.writeHead(404).end();
      return;
    }
    state.requests += 1;
    if (current === "unreachable") {
      res.writeHead(500).end("nope");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: current }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${String(port)}`;
  const state: JwksServer = {
    url: `${base}/auth/v1/.well-known/jwks.json`,
    issuer: `${base}/auth/v1`,
    requests: 0,
    serve: (next) => {
      current = next;
    },
    close: () =>
      new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
  return state;
};

/**
 * A payload shaped like a GoTrue access token.
 *
 * `iss` and `aud` are arguments rather than defaults so every test states which authority it is claiming —
 * the two mismatch cases are the point, and a fixture that quietly matched them would hide them.
 */
export const goTrueClaims = (
  issuer: string,
  audience: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: "3f2a1b4c-5d6e-7f80-91a2-b3c4d5e6f708",
    email: "Owner@Example.COM",
    email_verified: true,
    role: "authenticated",
    session_id: "9a8b7c6d-5e4f-3a2b-1c0d-9e8f7a6b5c4d",
    iss: issuer,
    aud: audience,
    iat: now,
    exp: now + 3600,
    ...overrides,
  };
};

/**
 * Verifies a token expected to be refused, and returns what the refusal says.
 *
 * The leak check lives here rather than in each test so no case can forget it: a rejection message that
 * quotes the token would put a live credential into a log line and into the API's error envelope, and there
 * are a dozen ways to write that bug by accident.
 */
export const refusalFor = async (
  verifier: { verify: (token: string | null | undefined) => Promise<unknown> },
  token: string | null | undefined,
): Promise<{ code: string; status: number; message: string }> => {
  let error: unknown;
  try {
    await verifier.verify(token);
  } catch (thrown) {
    error = thrown;
  }
  if (error === undefined) throw new Error("expected a refusal, but the token was accepted");
  if (!(error instanceof AuthError)) {
    throw new Error(`expected an AuthError, got ${String((error as Error)?.name ?? error)}: ${String((error as Error)?.message ?? error)}`);
  }
  if (typeof token === "string" && token.length > 0) {
    if (error.message.includes(token)) throw new Error("the refusal repeats the whole token");
    for (const segment of token.split(".")) {
      if (segment.length >= 12 && error.message.includes(segment)) {
        throw new Error(`the refusal leaks the token segment "${segment.slice(0, 12)}…"`);
      }
    }
  }
  return { code: error.code, status: error.status, message: error.message };
};

/** Verifies a token expected to be accepted, failing the test with the refusal's code if it is not. */
export const acceptedFor = async (
  verifier: { verify: (token: string | null | undefined) => Promise<IdentityClaims> },
  token: string,
): Promise<IdentityClaims> => {
  try {
    return await verifier.verify(token);
  } catch (error) {
    const code = error instanceof AuthError ? `${error.code}: ${error.message}` : String(error);
    throw new Error(`expected acceptance, refused with ${code}`);
  }
};
/**
 * Loads the repository `.env` for the live-provider suite.
 *
 * The same convention as `packages/database/src/test-support.ts`, and deliberately not imported from it:
 * an auth package that depends on the database package would drag a connection pool into every API request
 * path that only needs a public key set.
 */
export const loadEnvFile = (): void => {
  let dir = import.meta.dirname;
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = path.join(dir, ".env");
    if (fs.existsSync(candidate)) {
      for (const line of fs.readFileSync(candidate, "utf8").split(/\r?\n/)) {
        const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
        const key = match?.[1];
        const value = match?.[2];
        if (key !== undefined && value !== undefined && process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
      return;
    }
    dir = path.dirname(dir);
  }
};

/**
 * Reads the live provider's endpoints, when this machine has them configured.
 *
 * Both values are public — the key set is served without an API key — so this suite can reach the real
 * project without holding a credential.
 */
export const liveAuthEnv = (): { readonly issuer: string; readonly jwksUrl: string } | null => {
  const issuer = (process.env.AUTH_ISSUER ?? "").trim();
  const jwksUrl = (process.env.AUTH_JWKS_URL ?? "").trim();
  return issuer.length > 0 && jwksUrl.length > 0 ? { issuer, jwksUrl } : null;
};
