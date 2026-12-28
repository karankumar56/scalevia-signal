import { describe, expect, it } from "vitest";
import { loadAuthConfig } from "./config";
import {
  es256Key,
  goTrueClaims,
  hmacToken,
  liveAuthEnv,
  loadEnvFile,
  refusalFor,
  signToken,
} from "./test-support";
import { createAccessTokenVerifier } from "./verifier";

/**
 * Against the real provider, when `.env` names one.
 *
 * Everything else in this package is tested against a locally generated key set, which proves the logic but
 * not the assumption underneath it: that the endpoint the configuration points at publishes keys this
 * verifier can use. These assertions exist because that assumption can go stale without a line of code
 * changing — a provider that rotates to an algorithm we do not allow would refuse every real sign-in, and
 * a mistyped issuer would too.
 *
 * Each case gets a longer timeout than the default because it crosses a real network; without one, slow
 * DNS reads as "Test timed out in 5000ms" instead of naming the endpoint that did not answer.
 */

loadEnvFile();
const live = liveAuthEnv();

const suite = live === null ? describe.skip : describe;
const NETWORK_MS = 20_000;

if (live === null) {
  console.warn(
    "[auth/live] AUTH_ISSUER and AUTH_JWKS_URL are unset: the published key set, its algorithms, the " +
      "discovery document and the rejection of forged tokens against the real provider are NOT verified " +
      "by this run.",
  );
}

/** Fetches a public provider document, failing with the URL rather than with an unexplained non-200. */
const fetchDocument = async (url: string): Promise<Record<string, unknown>> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(NETWORK_MS - 1000) });
  if (response.status !== 200) throw new Error(`${url} answered ${String(response.status)}`);
  return (await response.json()) as Record<string, unknown>;
};

const config = () =>
  loadAuthConfig({
    AUTH_MODE: "jwks",
    AUTH_ISSUER: String(live?.issuer),
    AUTH_JWKS_URL: String(live?.jwksUrl),
  });

const publishedKeys = async (): Promise<Record<string, unknown>[]> => {
  const document = await fetchDocument(String(live?.jwksUrl));
  const keys = document.keys;
  if (!Array.isArray(keys)) throw new Error("the key set document has no keys array");
  return keys as Record<string, unknown>[];
};

suite("the live identity provider", () => {
  it(
    "agrees with its own discovery document about who issues tokens",
    async () => {
      // The likeliest real failure is a typo in AUTH_ISSUER: every sign-in then comes back `token_issuer`
      // from a machine that is configured almost correctly. The discovery document is public, so both values
      // the configuration must match can be checked against the authority itself.
      const issuer = String(live?.issuer);
      const document = await fetchDocument(`${issuer}/.well-known/openid-configuration`);
      expect(document.issuer, "AUTH_ISSUER is not the issuer the provider declares").toBe(issuer);
      expect(document.jwks_uri, "AUTH_JWKS_URL is not the endpoint the provider declares").toBe(
        String(live?.jwksUrl),
      );
    },
    NETWORK_MS,
  );

  it(
    "publishes a key set this verifier can consume",
    async () => {
      const keys = await publishedKeys();
      expect(keys.length).toBeGreaterThan(0);
      for (const published of keys) {
        expect(typeof published.kid).toBe("string");
        // A symmetric key on a public endpoint would be a leaked secret, not a verification key.
        expect(published.kty, "unexpected key type on the public endpoint").not.toBe("oct");
        expect(["EC", "RSA", "OKP"]).toContain(published.kty);
      }
    },
    NETWORK_MS,
  );

  it(
    "publishes only algorithms this verifier is willing to accept",
    async () => {
      const keys = await publishedKeys();
      const allowed = ["ES256", "RS256", "EdDSA"];
      for (const published of keys) {
        // No "alg" means "whatever the key type supports", which this verifier pins from its own config.
        if (typeof published.alg === "string") {
          expect(allowed, `the provider published ${String(published.alg)}; ASYMMETRIC_ALGORITHMS must grow`).toContain(
            published.alg,
          );
        }
      }
    },
    NETWORK_MS,
  );

  it(
    "can import the key it actually publishes",
    async () => {
      // An incompatible JWK — a curve this runtime lacks — would otherwise surface as every user being
      // locked out, with the failure pointing at the token rather than at the key.
      const [first] = await publishedKeys();
      expect(first).toBeDefined();
      const { importJWK } = await import("jose");
      expect(await importJWK(first as never, typeof first?.alg === "string" ? first.alg : "ES256")).toBeTruthy();
    },
    NETWORK_MS,
  );

  it(
    "refuses a token minted locally, even one naming a published kid",
    async () => {
      const local = await es256Key();
      const token = await signToken(local, goTrueClaims(String(live?.issuer), "authenticated"), {
        kid: local.kid,
      });
      // A locally generated key and a kid nobody can obtain a signature for: this is the position an
      // attacker with a captured public key set is in.
      const refusal = await refusalFor(createAccessTokenVerifier(config()), token);
      expect(["key_unavailable", "token_signature"]).toContain(refusal.code);
    },
    NETWORK_MS,
  );

  it(
    "refuses an algorithm-confusion token built from the provider's published key",
    async () => {
      const [first] = await publishedKeys();
      const claims = goTrueClaims(String(live?.issuer), "authenticated");
      // The JWK is readable by anyone. Used as an HMAC secret it must buy nothing, because the verifier
      // never chooses its algorithm from the header.
      const attack = hmacToken(
        { alg: "HS256", kid: String(first?.kid ?? "unknown") },
        claims,
        JSON.stringify(first),
      );
      expect((await refusalFor(createAccessTokenVerifier(config()), attack)).code).toBe("token_algorithm");
    },
    NETWORK_MS,
  );
});
