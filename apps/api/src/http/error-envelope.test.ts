import { AuthError, type AuthFailureCode } from "@scalevia/auth";
import { TenantScopeError } from "@scalevia/database";
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeForLog, INTERNAL_MESSAGE, redact, toErrorEnvelope } from "./error-envelope";

const REQUEST_ID = "req-7f3a91";

const bodyText = (error: unknown): string =>
  JSON.stringify(toErrorEnvelope(error, REQUEST_ID).body);

/** One row per direction a refusal can point: 401 clears the session, 503 keeps it and backs off. */
const authCases: readonly {
  code: AuthFailureCode;
  status: number;
  errorCode: string;
  retryable: boolean;
}[] = [
  { code: "token_expired", status: 401, errorCode: "unauthorized", retryable: false },
  { code: "token_signature", status: 401, errorCode: "unauthorized", retryable: false },
  { code: "key_unavailable", status: 503, errorCode: "unavailable", retryable: true },
  { code: "identity_provider_unreachable", status: 503, errorCode: "unavailable", retryable: true },
];

describe("error envelope", () => {
  it("answers every shape with the same top level keys", () => {
    for (const error of [
      new TenantScopeError("nope"),
      new NotFoundException("campaign not found"),
      new Error("boom"),
      "a thrown string",
      { statusCode: 409 },
    ]) {
      const { body } = toErrorEnvelope(error, REQUEST_ID);
      expect(Object.keys(body.error).sort()).toEqual(
        ["code", "message", "requestId", "retryable", "status"].sort(),
      );
      expect(body.error.requestId).toBe(REQUEST_ID);
    }
  });

  it("maps a tenant scope failure to a 400 without repeating the internal remedy", () => {
    const { status, body } = toErrorEnvelope(
      new TenantScopeError("Apply migration 0001 and confirm the connecting role is a member of scalevia_app."),
      REQUEST_ID,
    );
    expect(status).toBe(400);
    expect(body.error.code).toBe("tenant_scope_invalid");
    expect(body.error.retryable).toBe(false);
    expect(body.error.message).not.toContain("migration");
    expect(body.error.message).not.toContain("scalevia_app");
  });

  // AuthError carries its own status, so the generic status-carrying path below would already produce the
  // right number. These three assertions are about what that path would lose: the provider's code, the
  // distinction between "sign in again" and "back off", and the guarantee that the token itself never appears.
  it.each(authCases)("maps a $code refusal to $status with the retry instruction intact", ({
    code,
    status,
    errorCode,
    retryable,
  }) => {
    const { status: actual, body } = toErrorEnvelope(
      new AuthError(code, "The access token has expired. Sign in again."),
      REQUEST_ID,
    );
    expect(actual).toBe(status);
    expect(body.error.code).toBe(errorCode);
    expect(body.error.retryable).toBe(retryable);
    expect(body.error.details).toEqual([{ path: "authorization", issue: code }]);
    expect(body.error.message).toBe("The access token has expired. Sign in again.");
  });

  it("keeps a JWT out of an auth refusal it is asked to publish", () => {
    const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop";
    const text = bodyText(new AuthError("token_signature", `Rejected ${token}`));
    expect(text).not.toContain("abcdefghijklmnop");
    expect(text).toContain("[redacted]");
  });

  it("keeps the client-facing text of a 4xx exception", () => {
    const { status, body } = toErrorEnvelope(new NotFoundException("campaign not found"), REQUEST_ID);
    expect(status).toBe(404);
    expect(body.error.code).toBe("not_found");
    expect(body.error.message).toBe("campaign not found");
  });

  it.each([
    ["bad_request", new BadRequestException("x"), 400, false],
    ["forbidden", new ForbiddenException("x"), 403, false],
    ["payload_too_large", new PayloadTooLargeException("x"), 413, false],
    // Nest 12 has no rate-limit exception class, so a 429 is a plain HttpException — which is also what a
    // guard would throw once request throttling exists.
    ["too_many_requests", new HttpException("x", 429), 429, true],
    ["unavailable", new ServiceUnavailableException("x"), 503, true],
  ])("maps a thrown error to code %s", (code, error, status, retryable) => {
    const { body } = toErrorEnvelope(error, REQUEST_ID);
    expect(body.error.code).toBe(code);
    expect(body.error.status).toBe(status);
    expect(body.error.retryable).toBe(retryable);
  });

  it("never repeats the cause of a 5xx", () => {
    const leaky = new InternalServerErrorException(
      "connection to postgres://scalevia:hunter2@db.internal:5432/postgres failed",
    );
    const text = bodyText(leaky);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("postgres://");
    expect(text).toContain(INTERNAL_MESSAGE);
  });

  it("turns an unknown throw into an opaque 500", () => {
    const { status, body } = toErrorEnvelope(
      new Error("role scalevia_app does not exist for DATABASE_URL postgres://u:p@h/db"),
      REQUEST_ID,
    );
    expect(status).toBe(500);
    expect(body.error.code).toBe("internal_error");
    expect(body.error.message).toBe(INTERNAL_MESSAGE);
  });

  it("reports a validation failure by path and rule, never by submitted value", () => {
    const schema = z.object({ websiteUrl: z.url(), maxLeads: z.number().int().min(1) });
    const parsed = schema.safeParse({ websiteUrl: "not a url", maxLeads: 0 });
    if (parsed.success) throw new Error("fixture should not parse");

    const { status, body } = toErrorEnvelope(parsed.error, REQUEST_ID);
    expect(status).toBe(422);
    expect(body.error.code).toBe("validation_failed");
    expect(body.error.details).toEqual([
      { path: "websiteUrl", issue: "invalid_format" },
      { path: "maxLeads", issue: "too_small" },
    ]);
    expect(bodyText(parsed.error)).not.toContain("not a url");
  });

  it("recognises a JSON body the parser rejected", () => {
    const error = new SyntaxError("Unexpected token < in JSON at position 0");
    (error as SyntaxError & { body: string }).body = "<html>";
    const { status, body } = toErrorEnvelope(error, REQUEST_ID);
    expect(status).toBe(400);
    expect(body.error.code).toBe("invalid_json");
  });

  it("recognises the wrapper Nest puts around that failure, without repeating the body", () => {
    // Verified against the running app: platform-express hands the global filter a BadRequestException whose
    // cause is body-parser's SyntaxError. The parser quotes the start of the submitted body in its message,
    // so the envelope has to carry its own text.
    const parserError = Object.assign(
      new SyntaxError('Unexpected token <, "<html>{email:someone@example.test}" is not valid JSON'),
      { type: "entity.parse.failed", status: 400, body: '<html>{"email":"someone@example.test"}' },
    );
    const wrapped = new BadRequestException(parserError.message, { cause: parserError });

    const { status, body } = toErrorEnvelope(wrapped, REQUEST_ID);
    expect(status).toBe(400);
    expect(body.error.code).toBe("invalid_json");
    expect(bodyText(wrapped)).not.toContain("someone@example.test");
    expect(bodyText(wrapped)).not.toContain("<html>");
  });

  it("honours a plain error that carries its own status, as body-parser does", () => {
    const tooLarge = Object.assign(new Error("request entity too large"), {
      status: 413,
      type: "entity.too.large",
    });
    const { status, body } = toErrorEnvelope(tooLarge, REQUEST_ID);
    expect(status).toBe(413);
    expect(body.error.code).toBe("payload_too_large");
    expect(body.error.message).toBe("request entity too large");
  });

  it("does not treat an out-of-range status as meaningful", () => {
    const { status } = toErrorEnvelope({ status: 200 }, REQUEST_ID);
    expect(status).toBe(500);
  });

  it("redacts credentials, tokens and JWT-looking strings", () => {
    const secret = "postgres://u:s3cr3t@db.internal:5432/postgres";
    expect(redact(`connect ${secret} failed`)).toBe("connect [redacted] failed");
    expect(redact("password=hunter2")).toBe("[redacted]");
    expect(redact("Authorization: Bearer abcdef123456")).not.toContain("abcdef123456");
    expect(
      redact("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"),
    ).toBe("[redacted]");
  });

  it("caps the length of a message it is asked to publish", () => {
    expect(redact("x".repeat(900)).length).toBeLessThanOrEqual(241);
  });

  it("keeps the cause for the log while still redacting it", () => {
    const logged = describeForLog(new Error(`refused by postgres://u:p@h/db`));
    expect(logged).toContain("Error:");
    expect(logged).not.toContain("u:p@h");
  });
});
