import { AuthError } from "@scalevia/auth";
import { CampaignNotApprovableError, DatabaseConstraintError, TenantScopeError } from "@scalevia/database";

export type ErrorCode =
  | "bad_request"
  | "invalid_json"
  | "validation_failed"
  | "tenant_scope_invalid"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "payload_too_large"
  | "too_many_requests"
  | "unavailable"
  | "internal_error";

/** Which field was rejected, and why, without repeating what the caller sent. */
export type FieldProblem = {
  readonly path: string;
  readonly issue: string;
};

export type ErrorBody = {
  readonly code: ErrorCode;
  readonly message: string;
  readonly status: number;
  readonly requestId: string;
  /** Safe to send again, not guaranteed to succeed. */
  readonly retryable: boolean;
  readonly details?: readonly FieldProblem[];
};

export type ErrorEnvelope = { readonly error: ErrorBody };

/** What a caller is told when the cause is ours. The real reason goes to the log, not the response. */
export const INTERNAL_MESSAGE = "The request could not be completed.";

const CODE_BY_STATUS: Readonly<Record<number, ErrorCode>> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "payload_too_large",
  422: "validation_failed",
  429: "too_many_requests",
  503: "unavailable",
};

// Anything that looks like a credential or a host is removed before a message is echoed or logged. Provider
// errors and driver failures routinely include the connection string they were given.
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:postgres(?:ql)?|mysql|redis|amqp):\/\/\S+/gi,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\b/g,
  // Before the key/value pattern below, so "Authorization: Bearer <token>" loses the token instead of
  // keeping it and losing only the label.
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
  /\b[A-Za-z0-9]*(?:secret|password|passwd|token|apikey|api_key|authorization)[A-Za-z0-9_]*\s*[=:]\s*\S+/gi,
];

const MAX_MESSAGE_LENGTH = 240;

export const redact = (text: string): string => {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[redacted]");
  return out.length > MAX_MESSAGE_LENGTH ? `${out.slice(0, MAX_MESSAGE_LENGTH)}…` : out;
};

const envelope = (
  status: number,
  code: ErrorCode,
  message: string,
  requestId: string,
  details?: readonly FieldProblem[],
): { status: number; body: ErrorEnvelope } => ({
  status,
  body: {
    error: {
      code,
      message,
      status,
      requestId,
      retryable: status >= 500 || status === 429 || status === 408,
      ...(details === undefined || details.length === 0 ? {} : { details }),
    },
  },
});

type Zodish = { readonly issues?: unknown };
type Nestish = {
  getStatus: () => number;
  getResponse: () => unknown;
};

const isNestish = (value: unknown): value is Nestish =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Nestish).getStatus === "function" &&
  typeof (value as Nestish).getResponse === "function";

const JSON_PARSE_TYPE = "entity.parse.failed";

/**
 * Whether this throw came from the JSON parser failing on the body.
 *
 * The shape depends on what is in front of it: body-parser throws a SyntaxError carrying `type` and the raw
 * `body`, and Nest 12 hands the global filter a `BadRequestException` whose `cause` is that error. Both are
 * worth recognising, because "your JSON is broken" deserves its own code and a fixed message — the parser's
 * own text quotes the beginning of the submitted body, which must not be repeated in a response or a log.
 */
const isJsonParseFailure = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    if (current instanceof SyntaxError && "body" in current) return true;
    const carrier = current as { type?: unknown; cause?: unknown };
    if (carrier.type === JSON_PARSE_TYPE) return true;
    current = carrier.cause;
  }
  return false;
};

const carriedStatus = (value: unknown): number | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const carrier = value as { statusCode?: unknown; status?: unknown };
  for (const candidate of [carrier.statusCode, carrier.status]) {
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599) {
      return candidate;
    }
  }
  return undefined;
};

const messageFrom = (response: unknown): string => {
  if (typeof response === "string") return response;
  if (typeof response === "object" && response !== null) {
    const candidate = (response as { message?: unknown }).message;
    if (typeof candidate === "string") return candidate;
    if (Array.isArray(candidate)) return candidate.filter((item) => typeof item === "string").join(", ");
  }
  return "";
};

/** Paths come from Zod issue arrays as segments; joined for a body path, kept dotted for query params. */
const pathSegments = (issue: unknown): readonly (string | number)[] => {
  const path = (issue as { path?: unknown }).path;
  return Array.isArray(path) ? path : [];
};

const pathFrom = (issue: unknown): string => {
  const path = pathSegments(issue);
  return path.length > 0 ? path.map(String).join(".") : "$";
};

const issuesFrom = (error: Zodish): readonly FieldProblem[] | undefined => {
  if (!Array.isArray(error.issues)) return undefined;
  return error.issues.flatMap((issue) => {
    const code = String((issue as { code?: unknown }).code ?? "invalid");
    // A rejected *name* arrives with its offending fields in `keys` and an empty path, so the generic branch
    // would report `$: unrecognized_keys` — true, and no use next to a body with six fields in it. One detail
    // per key. The field's name is echoed, never its value, which keeps the rule about personal data intact.
    const keys = (issue as { keys?: unknown }).keys;
    if (code === "unrecognized_keys" && Array.isArray(keys) && keys.length > 0) {
      return keys.map((key) => ({
        path: [...pathSegments(issue), String(key)].join("."),
        issue: code,
      }));
    }
    return [{ path: pathFrom(issue), issue: code }];
  });
};

/**
 * Maps any thrown value onto the single shape this API answers with.
 *
 * Deliberately framework-free so the rules are testable without booting anything, and so a future client
 * (the desktop shell, the worker) can share them. Two rules carry the weight:
 *
 * - A 5xx never repeats the original message. Driver and provider errors quote connection strings, table
 *   names and occasionally request bodies, and a support screenshot of a response should not become a
 *   credential leak.
 * - Nothing is echoed back except a field path and an issue code. The submitted value may itself be
 *   personal data, which is exactly what the logging rules in docs/security.md forbid.
 */
export const toErrorEnvelope = (error: unknown, requestId: string): { status: number; body: ErrorEnvelope } => {
  if (error instanceof TenantScopeError) {
    return envelope(400, "tenant_scope_invalid", "The tenant scope for this request is not valid.", requestId);
  }

  // A schema refusal is the caller's mistake, not ours, and it is the one failure that already knows which
  // field and which rule. Without this branch it falls through to a 500: the reason would be lost, the client
  // would be told the request is retryable, and "this company is already a lead here" would page somebody at
  // 3am. The message is fixed text rather than `error.message` on purpose — that one names the PostgreSQL
  // constraint, which is this deployment's schema, and a response body is not where it belongs. The reason
  // code is a literal from `constraint-errors.ts`, so it carries the meaning without carrying the internals.
  if (error instanceof DatabaseConstraintError) {
    return envelope(
      409,
      "conflict",
      "This change breaks a rule the record has to satisfy. The details name the field and the rule.",
      requestId,
      [{ path: error.field ?? "$", issue: error.reason }],
    );
  }

  // The campaign repository's compare-and-set refusal. It has no status of its own — it is a plain `Error`, so
  // without this branch it falls through to a 500: the client is told the request is retryable, the operator is
  // paged for what is a normal double-click, and the actual reason ("somebody approved it first") never surfaces.
  // 409 says the request is fine and the resource state is not, and the fixed message is the whole sentence the
  // user needs: re-read the campaign, then decide again.
  if (error instanceof CampaignNotApprovableError) {
    return envelope(
      409,
      "conflict",
      "This campaign is no longer waiting for approval, so nothing was changed. Read it again before deciding.",
      requestId,
      [{ path: "version", issue: "not_approvable" }],
    );
  }

  // Handled before the generic status-carrying path below, which would otherwise produce the same status and
  // the same message but lose the refusal code. That code is the difference the client acts on: `token_expired`
  // means sign in again, `key_unavailable` means keep the session and back off, and both arrive as a number
  // that looks identical in a log.
  if (error instanceof AuthError) {
    return envelope(
      error.status,
      error.status === 503 ? "unavailable" : "unauthorized",
      redact(error.message),
      requestId,
      [{ path: "authorization", issue: error.code }],
    );
  }

  if (isJsonParseFailure(error)) {
    // Worded as "not a JSON object" rather than "not valid JSON", because the parser refuses two different
    // things through this same door: text that is not JSON at all, and — in body-parser's default strict mode —
    // a document that is valid JSON but whose root is a string, a number or `null`. Saying the second one is
    // invalid JSON sends a developer to check syntax they already have right. What the route needs is an
    // object, so that is what the message names, and neither the offending bytes nor the parser's quote of
    // them appears anywhere in the response.
    return envelope(400, "invalid_json", "The request body is not a JSON object.", requestId);
  }

  if (typeof error === "object" && error !== null && "issues" in error) {
    const details = issuesFrom(error as Zodish);
    if (details !== undefined) {
      return envelope(422, "validation_failed", "The request did not pass validation.", requestId, details);
    }
  }

  if (isNestish(error)) {
    const status = error.getStatus();
    const code = CODE_BY_STATUS[status] ?? (status >= 500 ? "internal_error" : "bad_request");
    // 4xx messages come from this codebase and are safe to surface once scrubbed. 5xx ones do not.
    const message = status >= 500 ? INTERNAL_MESSAGE : redact(messageFrom(error.getResponse())) || INTERNAL_MESSAGE;
    return envelope(status, code, message, requestId);
  }

  // Express and its body parsers throw plain errors that carry a numeric status instead of being
  // HttpExceptions — including a request too large to reach a controller. Answering those with a 500 would
  // turn a client mistake into a server alert.
  const carried = carriedStatus(error);
  if (carried !== undefined) {
    const code = CODE_BY_STATUS[carried] ?? (carried >= 500 ? "internal_error" : "bad_request");
    const surfaced = redact(messageFrom(error));
    return envelope(
      carried,
      code,
      carried >= 500 || surfaced.length === 0 ? INTERNAL_MESSAGE : surfaced,
      requestId,
    );
  }

  return envelope(500, "internal_error", INTERNAL_MESSAGE, requestId);
};

/** What the server writes to its own log for a failure, separate from what the client is told. */
export const describeForLog = (error: unknown): string => {
  if (error instanceof Error) return redact(`${error.name}: ${error.message}`);
  return redact(String(error));
};
