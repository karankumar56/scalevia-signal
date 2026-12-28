import { authError } from "./failures";

/**
 * What a verified access token says about the caller.
 *
 * `subject` is the identity provider's own user id and the only field the application treats as an
 * identifier — it is what `app_user.identity_subject` stores. `email` is information about the person, not
 * a key: it can be changed, and two accounts must never be merged because they share one. Everything the
 * product needs to look up lives behind `subject`.
 */
export type IdentityClaims = {
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly issuer: string;
  readonly audience: string;
  readonly sessionId: string | null;
  /** The provider's own token class: `authenticated`, `anon`, `service_role`. */
  readonly providerRole: string | null;
  readonly issuedAt: number | null;
  readonly expiresAt: number;
};

export type ClaimCarrier = Readonly<Record<string, unknown>>;

/** GoTrue user ids are UUIDs. A token whose `sub` is something else did not come from a user account. */
const SUBJECT_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const MAX_OPAQUE_LENGTH = 256;
const MAX_EMAIL_LENGTH = 320;

const optionalString = (payload: ClaimCarrier, key: string, code: string): string | null => {
  const value = payload[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_OPAQUE_LENGTH) {
    throw authError("token_malformed", `The token's ${code} claim is not a usable string.`);
  }
  return value;
};

const seconds = (payload: ClaimCarrier, key: string): number | null => {
  const value = payload[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw authError("token_malformed", `The token's ${key} claim is not a Unix timestamp.`);
  }
  return Math.trunc(value);
};

/**
 * Reads the identity out of a payload whose signature has already been verified.
 *
 * Signature validity and "this token represents a signed-in human" are different questions, and the
 * difference is the whole content of this function. A Supabase **anon API key** is itself a signed JWT —
 * valid issuer, valid audience, long expiry — so a verifier that stopped at the signature would treat a
 * key that ships inside a public web bundle as a session. `sub` and `role` are what separate the two, and
 * both are refused here rather than assumed.
 */
export const identityFromClaims = (
  payload: ClaimCarrier,
  expected: { readonly issuer: string; readonly audience: string },
): IdentityClaims => {
  const subject = payload.sub;
  if (typeof subject !== "string" || !SUBJECT_PATTERN.test(subject)) {
    throw authError(
      "token_subject",
      "The token has no user subject, so it is not a sign-in. An API key is not a session.",
    );
  }

  const role = optionalString(payload, "role", "role");
  if (role === "anon" || role === "service_role") {
    throw authError(
      "token_not_a_user_session",
      `The token is a ${role} credential, not a user session. Use the access token returned by sign-in.`,
    );
  }

  const email = payload.email;
  if (typeof email !== "string" || email.trim().length === 0) {
    throw authError(
      "token_email_missing",
      "The session has no email address. ScaleVia Signal accounts are identified by a work email.",
    );
  }
  if (email.length > MAX_EMAIL_LENGTH || email.includes("\n") || email.includes("\r")) {
    throw authError("token_email_missing", "The session's email address is not a usable value.");
  }

  // Missing counts as false. Verification is a fact the provider asserts, never one this application
  // infers from the existence of a token.
  const emailVerified = payload.email_verified === true;

  const expiresAt = seconds(payload, "exp");
  if (expiresAt === null) {
    throw authError(
      "token_malformed",
      "The token carries no expiry, so signing out would not end it. It is refused outright.",
    );
  }

  const issuer = payload.iss;
  const audience = payload.aud;
  if (typeof issuer !== "string" || issuer !== expected.issuer) {
    throw authError("token_issuer", "The token was issued by a different authority than this API trusts.");
  }
  const audienceValue = Array.isArray(audience) ? audience[0] : audience;
  if (typeof audienceValue !== "string" || audienceValue !== expected.audience) {
    throw authError("token_audience", "The token was issued for a different audience than this API serves.");
  }

  return {
    subject,
    // Stored and compared lower-case; the schema's unique index is on `lower(email)` for the same reason.
    email: email.trim().toLowerCase(),
    emailVerified,
    issuer,
    audience: audienceValue,
    sessionId: optionalString(payload, "session_id", "session_id"),
    providerRole: role,
    issuedAt: seconds(payload, "iat"),
    expiresAt,
  };
};
