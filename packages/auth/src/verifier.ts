import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { identityFromClaims, type ClaimCarrier, type IdentityClaims } from "./claims";
import type { AuthConfig, AuthMode } from "./config";
import { authError, type AuthFailureCode } from "./failures";

/**
 * Asymmetric-only for JWKS mode.
 *
 * Pinning this list is the defence against algorithm confusion: an attacker who can read the public key set
 * (a public endpoint by design) can offer a token whose header says `HS256`, signed *with that public key
 * used as the HMAC secret*. A verifier that took its algorithm from the header accepts it. Refusing
 * everything but asymmetric algorithms before a key is consulted makes the attack impossible rather than
 * merely unlikely.
 */
const ASYMMETRIC_ALGORITHMS = ["ES256", "RS256"] as const;
const SYMMETRIC_ALGORITHMS = ["HS256"] as const;

/** jose codes whose cause is demonstrably the submitted token. */
const MALFORMED_CODES: readonly string[] = ["ERR_JWS_INVALID", "ERR_JWT_INVALID", "ERR_JWK_INVALID"];

/** jose codes whose cause is this server's inability to reach or read the provider's keys. */
const PROVIDER_CODES: readonly string[] = [
  "ERR_JWKS_TIMEOUT",
  "ERR_JWKS_INVALID",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
];

const allowedFor = (mode: AuthMode): readonly string[] =>
  mode === "jwks" ? ASYMMETRIC_ALGORITHMS : SYMMETRIC_ALGORITHMS;

/** The shape a JWS algorithm name has: JWA names, plus anything a future provider registers in that style. */
const ALGORITHM_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

type HeaderPeek = { readonly algorithm: string; readonly keyId: string | null };

/**
 * Reads the JWS header without trusting it.
 *
 * jose already rejects an algorithm outside the pinned list, but it does so after resolving a key by `kid`
 * and attempting a signature, so which error comes back depends on the library's internal order. Deciding
 * the algorithm here gives one refusal with a name attached to it, which is what makes the
 * confusion-attack case testable. Nothing read here is used as a value — only compared.
 */
const peekHeader = (token: string): HeaderPeek => {
  const segment = token.split(".")[0];
  if (segment === undefined || segment.length === 0) {
    throw authError("token_malformed", "The token is not a compact JWS.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    // Buffer.from discards characters outside the base64url alphabet, so most garbage arrives here.
    throw authError("token_malformed", "The token header is not decodable JSON.");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw authError("token_malformed", "The token header is not an object.");
  }
  const header = parsed as ClaimCarrier;
  const algorithm = header.alg;
  if (typeof algorithm !== "string" || algorithm.length === 0 || algorithm.length > 32) {
    throw authError("token_algorithm", 'The token header has no "alg", so its signature cannot be checked.');
  }
  if (!ALGORITHM_PATTERN.test(algorithm)) {
    // A JWS algorithm name is a short token from a fixed alphabet. Anything else is free text chosen by the
    // caller, and this message is written to be shown — a newline or an escape sequence in it would land in
    // a structured log line and a desktop console. Refused without repeating what was sent.
    throw authError("token_algorithm", "The token header names an algorithm this server will not use.");
  }
  const keyId = header.kid;
  if (keyId !== undefined && typeof keyId !== "string") {
    throw authError("token_malformed", 'The token header\'s "kid" is not a string.');
  }
  return { algorithm, keyId: keyId ?? null };
};

type JoseLikeError = { readonly code?: unknown; readonly claim?: unknown };

/**
 * Turns a library error into one of this package's codes.
 *
 * The mapping is explicit because the two directions mean opposite things to a client: a 401 tells the
 * desktop shell to drop its stored session and show sign-in, a 503 tells it to keep the session and retry.
 * Getting that wrong logs a user out because a key server was briefly unreachable. Anything unrecognised
 * lands on 503 on purpose — "this server could not prove the token is bad" is not evidence against the
 * caller.
 */
const failureFromJose = (error: unknown): { code: AuthFailureCode; message: string } => {
  const carrier = (error ?? {}) as JoseLikeError;
  const code = typeof carrier.code === "string" ? carrier.code : "";

  if (code === "ERR_JWT_EXPIRED") {
    return { code: "token_expired", message: "The access token has expired. Sign in again." };
  }
  if (code === "ERR_JWKS_NO_MATCHING_KEY") {
    return {
      code: "key_unavailable",
      message: "The signing key this token names is not published by the identity provider right now.",
    };
  }
  if (code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED") {
    return { code: "token_signature", message: "The access token's signature does not match the issuer's key." };
  }
  if (code === "ERR_JOSE_ALG_NOT_ALLOWED") {
    return { code: "token_algorithm", message: "The access token was signed with an unsupported algorithm." };
  }
  if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED") {
    const claim = typeof carrier.claim === "string" ? carrier.claim : "";
    if (claim === "iss") return { code: "token_issuer", message: "The token was issued by an untrusted authority." };
    if (claim === "aud") return { code: "token_audience", message: "The token was issued for a different audience." };
    if (claim === "nbf") {
      return { code: "token_not_yet_valid", message: "The token is not valid yet; check this machine's clock." };
    }
    return { code: "token_malformed", message: `The token failed validation on its "${claim}" claim.` };
  }
  if (PROVIDER_CODES.includes(code)) {
    return { code: "identity_provider_unreachable", message: "The identity provider's signing keys could not be used." };
  }
  if (MALFORMED_CODES.includes(code)) {
    return { code: "token_malformed", message: "The access token is not a well-formed JWT." };
  }
  // A refused connection surfaces as a TypeError from fetch, and jose's own non-timeout fetch failures
  // surface as a generic JOSEError. Neither says anything about the caller's credentials.
  return { code: "identity_provider_unreachable", message: "The identity provider's signing keys could not be reached." };
};

export type AccessTokenVerifier = {
  readonly mode: AuthMode;
  readonly issuer: string;
  /** Resolves the caller's identity or throws {@link AuthError}; never returns a partly-trusted claim. */
  verify: (token: string | null | undefined) => Promise<IdentityClaims>;
};

const JWKS_CACHE_MS = 10 * 60 * 1000;
const JWKS_COOLDOWN_MS = 30 * 1000;
const JWKS_TIMEOUT_MS = 5 * 1000;

/**
 * Verifies access tokens issued by a GoTrue-compatible provider.
 *
 * Key material never comes from the request: `kid` selects a key from a set fetched from the configured
 * issuer's own endpoint, and the HMAC secret comes from configuration. The bearer token is treated as
 * untrusted input at every step — length-checked before parsing, header-checked before cryptography,
 * claims checked after it.
 */
export const createAccessTokenVerifier = (config: AuthConfig): AccessTokenVerifier => {
  const allowed = allowedFor(config.mode);
  const remote =
    config.mode === "jwks"
      ? createRemoteJWKSet(new URL(config.jwksUrl), {
          cacheMaxAge: JWKS_CACHE_MS,
          cooldownDuration: JWKS_COOLDOWN_MS,
          timeoutDuration: JWKS_TIMEOUT_MS,
        })
      : null;
  const secret = config.mode === "secret" ? new TextEncoder().encode(config.secret) : null;

  const verify = async (token: string | null | undefined): Promise<IdentityClaims> => {
    if (typeof token !== "string" || token.trim().length === 0) {
      throw authError("token_missing", "No access token was supplied. Send it as a bearer token.");
    }
    const bytes = Buffer.byteLength(token, "utf8");
    if (bytes > config.maxTokenBytes) {
      throw authError(
        "token_too_large",
        `The access token is ${String(bytes)} bytes; this API accepts at most ${String(config.maxTokenBytes)}.`,
      );
    }

    const header = peekHeader(token);
    if (!allowed.includes(header.algorithm)) {
      throw authError(
        "token_algorithm",
        `This API accepts ${allowed.join(" or ")} access tokens; the one supplied says "${header.algorithm}".`,
      );
    }

    let payload: JWTPayload;
    try {
      const key = remote ?? (secret as Uint8Array);
      const verified = await jwtVerify(token, key, {
        algorithms: [...allowed],
        issuer: config.issuer,
        audience: config.audience,
        clockTolerance: config.clockToleranceSec,
      });
      payload = verified.payload;
    } catch (error) {
      const failure = failureFromJose(error);
      throw authError(failure.code, failure.message);
    }

    return identityFromClaims(payload, { issuer: config.issuer, audience: config.audience });
  };

  return { mode: config.mode, issuer: config.issuer, verify };
};

/**
 * Extracts a bearer token from an `Authorization` header.
 *
 * Case-insensitive scheme, one value, nothing else on the line. A repeated header is treated as absent
 * rather than first-wins: two tokens mean a proxy or a client is confused about who is calling, and
 * silently picking one is how the wrong identity gets attached to a request.
 */
export const bearerToken = (header: string | string[] | undefined): string | null => {
  const value = Array.isArray(header) ? (header.length === 1 ? header[0] : undefined) : header;
  if (value === undefined) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(value.trim());
  return match?.[1] ?? null;
};
