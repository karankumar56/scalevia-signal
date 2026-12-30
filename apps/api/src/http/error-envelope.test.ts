import { AuthError, type AuthFailureCode } from "@scalevia/auth";
import { randomUUID } from "node:crypto";
import { classifyDatabaseError, CampaignNotApprovableError, TenantScopeError } from "@scalevia/database";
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

  // The schema's own refusals. Without this branch a `lead` filed twice for one company answers 500 with
  // `retryable: true`, which tells the client to keep sending the duplicate and tells an operator that the API
  // is broken. Built through `classifyDatabaseError` rather than by hand so the assertion covers the whole
  // chain: driver code, constraint name, reason table, envelope.
  it("turns a refused constraint into a 409 that names the field and the rule", () => {
    const error = classifyDatabaseError(
      Object.assign(new Error('duplicate key value violates unique constraint "lead_entity_without_campaign"'), {
        code: "23505",
        constraint: "lead_entity_without_campaign",
      }),
    );

    const { status, body } = toErrorEnvelope(error, REQUEST_ID);
    expect(status).toBe(409);
    expect(body.error.code).toBe("conflict");
    expect(body.error.retryable).toBe(false);
    expect(body.error.details).toEqual([{ path: "entityId", issue: "duplicate_lead_in_workspace" }]);
  });

  it("keeps the constraint name and the driver's text out of what a client is told", () => {
    const error = classifyDatabaseError(
      Object.assign(new Error('insert or update on table "lead" violates foreign key constraint "lead_entity_fk"'), {
        code: "23503",
        constraint: "lead_entity_fk",
        table: "lead",
        schema: "public",
      }),
    );
    const text = bodyText(error);
    expect(text).toContain("company_missing");
    for (const internal of ["lead_entity_fk", "public", '"lead"']) {
      expect(text).not.toContain(internal);
    }
    // The exception is the one place the name is allowed to appear, and it is a 4xx, so the filter logs no
    // cause for it. What an operator keeps is the request id and the reason code in the response.
    expect(String((error as Error).message)).toContain("lead_entity_fk");
  });

  it("reports a constraint the reason table has never heard of without inventing a field", () => {
    const error = classifyDatabaseError(
      Object.assign(new Error("check constraint violated"), { code: "23514", constraint: "brand_new_rule" }),
    );
    const { status, body } = toErrorEnvelope(error, REQUEST_ID);
    expect(status).toBe(409);
    expect(body.error.details?.[0]?.path).toBe("$");
    expect(body.error.details?.[0]?.issue).toBeTruthy();
  });

  // The repository's compare-and-set throw is a plain `Error` with no status, which is exactly what the last
  // branch of `toErrorEnvelope` turns into a 500 with `retryable: true`. That is wrong twice over: a second
  // approval of the same campaign is the caller's collision, not the server's failure, and telling the client
  // to retry is how one double-click becomes a loop. Asserted against the real error class rather than a
  // stand-in, because the mapping depends on `instanceof` reaching the same class the repository threw.
  it("turns an approval that arrived too late into a 409 rather than a retryable 500", () => {
    const { status, body } = toErrorEnvelope(
      new CampaignNotApprovableError(
        "that plan version is not awaiting approval; re-read the campaign before approving",
      ),
      REQUEST_ID,
    );
    expect(status).toBe(409);
    expect(body.error.code).toBe("conflict");
    expect(body.error.retryable).toBe(false);
    expect(body.error.details).toEqual([{ path: "version", issue: "not_approvable" }]);
    // The repository's text is advice for an operator, and it names a column. The response says the same
    // thing in words a user acts on.
    expect(body.error.message).not.toContain("plan version");
    expect(bodyText(new CampaignNotApprovableError("internal schema wording"))).not.toContain("internal schema");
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

  it("names each rejected field when a request sends one that does not exist", () => {
    const schema = z.object({ entityId: z.uuid() }).strict();
    const parsed = schema.safeParse({ entityId: randomUUID(), origin: "research", addedByUserId: "someone" });
    if (parsed.success) throw new Error("fixture should not parse");

    const { body } = toErrorEnvelope(parsed.error, REQUEST_ID);
    // Zod reports an unknown key as one issue carrying a `keys` array and an empty path. Passed through
    // unchanged that would be `{"$": "unrecognized_keys"}` next to a body with five fields in it, so each key
    // becomes its own detail. Only the names appear: a value could be personal data.
    expect(body.error.details).toEqual([
      { path: "origin", issue: "unrecognized_keys" },
      { path: "addedByUserId", issue: "unrecognized_keys" },
    ]);
    expect(JSON.stringify(body)).not.toContain("research");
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
