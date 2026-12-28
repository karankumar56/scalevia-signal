type Env = Readonly<Record<string, string | undefined>>;

/**
 * How an access token's signature is checked.
 *
 * `jwks` reads the identity provider's published public keys. That is what a hosted Supabase project
 * uses: its `/auth/v1/.well-known/jwks.json` serves an ES256 key, verified against the live project on
 * 2026-12-28. `secret` is HMAC with a shared secret, which is what a self-hosted GoTrue defaults to.
 * Both are the same provider's two generations of signing, so supporting both is what keeps
 * `docs/security.md`'s promise that a self-hosted install stays a working target rather than a claim.
 */
export type AuthMode = "jwks" | "secret";

/** Shared by both modes: what every token must say, and how much of it is tolerated. */
type AuthConfigBase = {
  /** Exact `iss` match. GoTrue issues e.g. `https://<project>.supabase.co/auth/v1`. */
  readonly issuer: string;
  /** Exact `aud` match; GoTrue's user tokens say `authenticated`. */
  readonly audience: string;
  readonly clockToleranceSec: number;
  readonly maxTokenBytes: number;
};

/**
 * A union rather than one object with optional fields, because the pairing is the point: `jwks` without a
 * URL and `secret` without a secret are both configurations that would verify nothing. Narrowing on `mode`
 * makes building one by accident a type error.
 */
export type AuthConfig =
  | (AuthConfigBase & { readonly mode: "jwks"; readonly jwksUrl: string })
  | (AuthConfigBase & { readonly mode: "secret"; readonly secret: string });

/** Raised when the environment describes an authentication setup that must not start. */
export class AuthConfigError extends Error {
  override readonly name = "AuthConfigError";
}

const read = (env: Env, key: string): string | undefined => {
  const value = env[key]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
};

const refused = (key: string, received: string | undefined, expectation: string): never => {
  throw new AuthConfigError(`${key} is invalid: received ${JSON.stringify(received ?? "")}. ${expectation}`);
};

/**
 * Validates a URL that this server will contact or compare tokens against.
 *
 * Credentials embedded in a URL would smuggle a key into configuration that is then printed in a startup
 * banner, and a query string on an issuer makes "exact match" depend on parameter order. The two kinds
 * differ in one way that matters: a GoTrue issuer genuinely carries a path (`/auth/v1`), while the key
 * endpoint has an expected file name.
 */
const parseUrl = (key: string, raw: string, expect: "issuer" | "jwks"): string => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refused(key, raw, "Expected an absolute http(s) URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return refused(key, raw, "Only http and https are supported.");
  }
  // http is a localhost convenience; anywhere else it would send a bearer token across a network in clear.
  if (url.protocol === "http:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    return refused(key, raw, "http is accepted only for localhost. Point this at a TLS endpoint.");
  }
  if (url.username !== "" || url.password !== "") {
    return refused(key, raw, "Credentials do not belong in this URL; use the endpoint's own authentication.");
  }
  if (url.search !== "" || url.hash !== "") {
    return refused(key, raw, "Give the URL without a query string or fragment.");
  }
  // A typo in a JWKS path turns into "every token is invalid", which reads like a broken client.
  if (expect === "jwks" && !raw.endsWith("/jwks.json")) {
    return refused(key, raw, "Expected the provider's JWKS endpoint, which ends in /jwks.json.");
  }
  return url.toString().replace(/\/$/, "");
};

const parseIntIn = (key: string, raw: string | undefined, fallback: number, min: number, max: number): number => {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    return refused(key, raw, `Expected an integer between ${String(min)} and ${String(max)}.`);
  }
  return value;
};

/**
 * A short HMAC secret is the one part of `secret` mode an operator gets wrong quietly.
 *
 * GoTrue's own default is 40 characters; anything under 32 is guessable offline once someone has one
 * captured token, and the capture is easy — it is in every browser's local storage. Refusing to start
 * turns a silent weakness into a message that says what to do.
 */
const MIN_SECRET_CHARS = 32;

/** Placeholders that survive from a copied `.env.example` are the most common cause of a confusing 401. */
const looksLikePlaceholder = (value: string): boolean => /[<>[\]]/.test(value) || /^(changeme|your-|xxx+)/i.test(value);

/**
 * Turns `process.env` into an authentication configuration, or refuses to.
 *
 * There is no default mode and no "off" switch. An API that starts with no identity provider configured
 * and still serves routes is the failure the specification calls out: authorisation has to be enforced
 * server-side, so a missing configuration must stop the process rather than produce an open API.
 */
export const loadAuthConfig = (env: Env = process.env): AuthConfig => {
  const mode = read(env, "AUTH_MODE");
  if (mode === undefined) {
    throw new AuthConfigError(
      "AUTH_MODE is not set. Choose jwks (a hosted provider publishing public keys) or secret (a " +
        "self-hosted GoTrue sharing an HMAC secret). Authentication cannot be left unconfigured: an " +
        "unprotected API serves every tenant's rows to whoever asks.",
    );
  }
  if (mode !== "jwks" && mode !== "secret") {
    return refused("AUTH_MODE", mode, 'Expected exactly "jwks" or "secret".');
  }

  const issuerRaw = read(env, "AUTH_ISSUER");
  if (issuerRaw === undefined) {
    throw new AuthConfigError(
      "AUTH_ISSUER is not set. It is the exact value tokens carry in `iss` — for a Supabase project, " +
        "https://<project-ref>.supabase.co/auth/v1.",
    );
  }
  const issuer = parseUrl("AUTH_ISSUER", issuerRaw, "issuer");

  const audience = read(env, "AUTH_AUDIENCE") ?? "authenticated";
  if (audience.length > 128 || !/^[A-Za-z0-9._~-]+$/.test(audience)) {
    return refused("AUTH_AUDIENCE", audience, "Expected a single token of at most 128 characters.");
  }

  const clockToleranceSec = parseIntIn("AUTH_CLOCK_TOLERANCE_SEC", read(env, "AUTH_CLOCK_TOLERANCE_SEC"), 10, 0, 60);
  const maxTokenBytes = parseIntIn("AUTH_MAX_TOKEN_BYTES", read(env, "AUTH_MAX_TOKEN_BYTES"), 16_384, 1_024, 65_536);

  if (mode === "jwks") {
    const jwksRaw = read(env, "AUTH_JWKS_URL");
    if (jwksRaw === undefined) {
      throw new AuthConfigError(
        "AUTH_MODE=jwks requires AUTH_JWKS_URL. For a Supabase project that is " +
          "https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json, which is public.",
      );
    }
    return {
      mode,
      issuer,
      audience,
      jwksUrl: parseUrl("AUTH_JWKS_URL", jwksRaw, "jwks"),
      clockToleranceSec,
      maxTokenBytes,
    };
  }

  const secret = read(env, "AUTH_JWT_SECRET");
  if (secret === undefined) {
    throw new AuthConfigError(
      "AUTH_MODE=secret requires AUTH_JWT_SECRET — the JWT secret from the provider's own settings. " +
        "Put it in .env; never paste it into a chat or a commit.",
    );
  }
  if (looksLikePlaceholder(secret)) {
    throw new AuthConfigError(
      "AUTH_JWT_SECRET still looks like a placeholder. Copy the real value into .env (gitignored).",
    );
  }
  if (secret.length < MIN_SECRET_CHARS) {
    throw new AuthConfigError(
      `AUTH_JWT_SECRET is ${String(secret.length)} characters; at least ${String(MIN_SECRET_CHARS)} are ` +
        "required. A shorter secret can be brute-forced offline from a single captured token.",
    );
  }
  return { mode, issuer, audience, secret, clockToleranceSec, maxTokenBytes };
};
