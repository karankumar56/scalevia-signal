/**
 * The one failure type this package throws.
 *
 * A refusal has to say *why* without describing the token. "Signature verification failed for
 * eyJhbGci..." would put a live credential into a log line, a support screenshot and — because the API's
 * error envelope passes the message through — a browser console. The message here is written to be shown,
 * so it names the rule and never the material.
 */
export type AuthFailureCode =
  | "token_missing"
  | "token_too_large"
  | "token_malformed"
  | "token_algorithm"
  | "token_signature"
  | "token_expired"
  | "token_not_yet_valid"
  | "token_issuer"
  | "token_audience"
  | "token_subject"
  | "token_email_missing"
  | "token_not_a_user_session"
  | "key_unavailable"
  | "identity_provider_unreachable";

/**
 * 401 means the caller's credential is the problem and re-sending it will fail again; 503 means this
 * server could not finish checking and the same request may succeed later. Clients treat those
 * differently — one clears the session and shows a sign-in page, the other backs off — so the status is
 * part of the code contract rather than a choice made at the throw site.
 */
export type AuthFailureStatus = 401 | 503;

const STATUS_BY_CODE: Readonly<Record<AuthFailureCode, AuthFailureStatus>> = {
  token_missing: 401,
  token_too_large: 401,
  token_malformed: 401,
  token_algorithm: 401,
  token_signature: 401,
  token_expired: 401,
  token_not_yet_valid: 401,
  token_issuer: 401,
  token_audience: 401,
  token_subject: 401,
  token_email_missing: 401,
  token_not_a_user_session: 401,
  key_unavailable: 503,
  identity_provider_unreachable: 503,
};

/** A rejection that mentions a time does so as a Unix instant, never as a token fragment. */
export class AuthError extends Error {
  override readonly name = "AuthError";

  readonly code: AuthFailureCode;
  readonly status: AuthFailureStatus;

  constructor(code: AuthFailureCode, message: string) {
    super(message);
    this.code = code;
    this.status = STATUS_BY_CODE[code];
  }
}

export const authError = (code: AuthFailureCode, message: string): AuthError =>
  new AuthError(code, message);

/**
 * Every code this package can produce, so a caller (the API's guard, the desktop shell's retry logic)
 * can branch on a closed set instead of a string it hopes for. Exported rather than internal because a
 * missing branch in that switch is the kind of bug a test should be able to find.
 */
export const AUTH_FAILURE_CODES = Object.keys(STATUS_BY_CODE) as readonly AuthFailureCode[];

export const authFailureStatus = (code: AuthFailureCode): AuthFailureStatus => STATUS_BY_CODE[code];
