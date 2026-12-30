import { describe, expect, it } from "vitest";
import {
  classifyDatabaseError,
  DatabaseConstraintError,
  KNOWN_CONSTRAINT_NAMES,
  type ConstraintReason,
} from "./constraint-errors";

/**
 * Classification is the only thing standing between a constraint in the schema and an answer a client can
 * act on. These cases follow the shapes the server was measured to send rather than a guess about them:
 * `23514`, `23505` and `23503` name the constraint, a NOT NULL rejection names a column and no constraint,
 * and a security refusal names neither.
 */

/** Builds what `pg` hands back, whose own fields are the only thing classification may read. */
const driverError = (fields: {
  code: string;
  constraint?: string;
  column?: string;
  message?: string;
}): Error =>
  Object.assign(new Error(fields.message ?? `the driver reported ${fields.code}`), {
    code: fields.code,
    ...(fields.constraint === undefined ? {} : { constraint: fields.constraint }),
    ...(fields.column === undefined ? {} : { column: fields.column }),
  });

const classified = (fields: Parameters<typeof driverError>[0]): DatabaseConstraintError => {
  const result = classifyDatabaseError(driverError(fields));
  if (!(result instanceof DatabaseConstraintError)) {
    throw new Error(`expected a DatabaseConstraintError, got ${String(result)}`);
  }
  return result;
};

describe("named constraints", () => {
  // Each row is a real constraint name from `./schema`, with the code the server reports for it.
  it.each([
    ["23514", "business_entity_confirmed_domain_needs_evidence", "confirmed_claim_needs_evidence", "domainEvidenceId"],
    ["23514", "business_entity_inferred_domain_uncited", "guessed_claim_carries_a_citation", "domainEvidenceId"],
    ["23514", "business_entity_absent_domain_has_no_value", "absent_claim_keeps_a_value", "domainStatus"],
    ["23514", "business_entity_display_name_not_blank", "company_name_blank", "displayName"],
    ["23514", "business_contact_confirmed_needs_evidence", "confirmed_claim_needs_evidence", "evidenceId"],
    ["23514", "business_contact_absent_has_no_value", "absent_claim_keeps_a_value", "dataStatus"],
    ["23514", "business_contact_kind_allowed", "contact_kind_not_allowed", "kind"],
    ["23514", "evidence_confidence_range", "evidence_confidence_out_of_range", "confidenceBps"],
    ["23514", "evidence_expiry_after_retrieval", "evidence_expiry_not_after_retrieval", "expiresAt"],
    ["23514", "evidence_unstorageable_must_expire", "evidence_kept_without_deletion_date", "expiresAt"],
    ["23514", "evidence_excerpt_within_cap", "evidence_excerpt_too_long", "excerpt"],
    ["23514", "evidence_url_not_blank", "evidence_url_blank", "url"],
    ["23505", "business_entity_domain_within_workspace", "duplicate_domain_in_workspace", "domainKey"],
    ["23505", "workspace_slug_within_organization", "duplicate_slug_in_organization", "slug"],
    ["23503", "business_entity_domain_evidence_fk", "evidence_from_another_workspace", "domainEvidenceId"],
    ["23503", "business_contact_entity_fk", "company_missing", "entityId"],
    ["23503", "business_entity_parent_fk", "parent_company_missing", "parentId"],
    ["23503", "business_entity_scope_fk", "tenant_scope_mismatch", undefined],
    ["23514", "audit_event_action_not_blank", "audit_action_blank", "action"],
    ["23503", "audit_event_scope_fk", "tenant_scope_mismatch", undefined],
    ["23503", "audit_event_actor_user_id_app_user_id_fk", "audit_actor_missing", "actorUserId"],
  ] as const)("%s / %s becomes %s", (code, constraint, reason, field) => {
    const problem = classified({ code, constraint });
    expect(problem.reason).toBe(reason satisfies ConstraintReason);
    expect(problem.field).toBe(field);
    expect(problem.constraint).toBe(constraint);
    expect(problem.postgresCode).toBe(code);
  });

  it("refuses to invent a reason for a check it has never seen, but keeps the name", () => {
    const problem = classified({ code: "23514", constraint: "brand_new_rule_from_migration_0009" });
    expect(problem.reason).toBe("constraint_violation");
    expect(problem.constraint).toBe("brand_new_rule_from_migration_0009");
  });
});

describe("a rejection that names a column instead of a constraint", () => {
  it("turns NOT NULL into the request field, because that is what the caller can fix", () => {
    // Measured on the live server: code 23502, `column` set, `constraint` absent.
    const problem = classified({
      code: "23502",
      column: "display_name",
      message: 'null value in column "display_name" of relation "business_entity" violates not-null constraint',
    });
    expect(problem.reason).toBe("required_field_missing");
    expect(problem.field).toBe("displayName");
    expect(problem.constraint).toBeUndefined();
    expect(problem.postgresCode).toBe("23502");
  });

  it("camel-cases a multi-word column the same way the inputs do", () => {
    expect(classified({ code: "23502", column: "confidence_bps" }).field).toBe("confidenceBps");
    expect(classified({ code: "23502", column: "entity_id" }).field).toBe("entityId");
  });

  it("still names the rule when the server reports no column", () => {
    const problem = classified({ code: "23502" });
    expect(problem.reason).toBe("required_field_missing");
    expect(problem.field).toBeUndefined();
  });
});

describe("refusals that name nothing", () => {
  it("reads a security refusal as a refusal", () => {
    // Measured: a cross-tenant write is stopped by the policy before the composite foreign key is reached.
    const problem = classified({
      code: "42501",
      message: 'new row violates row-level security policy for table "business_entity"',
    });
    expect(problem.reason).toBe("write_refused_by_security_rules");
    expect(problem.field).toBeUndefined();
  });

  it("reports a collision it cannot attribute as a collision", () => {
    expect(classified({ code: "23505" }).reason).toBe("duplicate_row");
  });

  it("maps an over-long or out-of-range value without quoting it", () => {
    expect(classified({ code: "22001" }).reason).toBe("value_out_of_range");
    expect(classified({ code: "22003" }).reason).toBe("value_out_of_range");
  });
});

describe("errors that are not data rules", () => {
  it.each([
    ["22012 division by zero", { code: "22012", message: "division by zero" }],
    ["25P02 aborted transaction", { code: "25P02", message: "current transaction is aborted" }],
    ["22P02 bad text representation", { code: "22P02", message: 'invalid input syntax for integer: "abc"' }],
  ])("passes %s through untouched", (_label, fields) => {
    const original = driverError(fields);
    // A server-side fault dressed up as a constraint would be answered with a client error and never
    // investigated. The 22xxx family in particular is not all value errors.
    expect(classifyDatabaseError(original)).toBe(original);
  });

  it("passes through an error with no PostgreSQL code at all", () => {
    const bug = new TypeError("session.query is not a function");
    expect(classifyDatabaseError(bug)).toBe(bug);
    expect(classifyDatabaseError(undefined)).toBeUndefined();
    expect(classifyDatabaseError("42501")).toBe("42501");
  });

  it("passes through a code this layer has no rule for", () => {
    const deadlock = driverError({ code: "40P01", message: "deadlock detected" });
    expect(classifyDatabaseError(deadlock)).toBe(deadlock);
  });
});

describe("what the error says out loud", () => {
  it("names the rule without repeating the personal data in the failed row", () => {
    const original = driverError({
      code: "23514",
      constraint: "business_contact_confirmed_needs_evidence",
      message: 'new row for relation "business_contact" violates check constraint "business_contact_confirmed_needs_evidence"',
      // The driver also carries the statement's values in some paths; none of it may reach the message.
    });
    Object.assign(original, { detail: "Failing row contains (someone@example.test, +92-300-0000000)." });

    const problem = classifyDatabaseError(original);
    if (!(problem instanceof DatabaseConstraintError)) throw new Error("expected a named refusal");
    expect(problem.message).toContain("confirmed_claim_needs_evidence");
    expect(problem.message).toContain("business_contact_confirmed_needs_evidence");
    expect(problem.message).not.toContain("someone@example.test");
    expect(problem.message).not.toContain("+92-300-0000000");
    expect(problem.message).not.toContain("Failing row");
    // The driver error stays reachable for the log, which is the place that redacts.
    expect(problem.cause).toBe(original);
  });

  it("keeps the driver error as the cause, which is what the log redacts", () => {
    const original = driverError({ code: "23514", constraint: "evidence_url_not_blank" });
    const problem = classifyDatabaseError(original);
    if (!(problem instanceof DatabaseConstraintError)) throw new Error("expected a named refusal");
    expect(problem.cause).toBe(original);
    expect(problem.name).toBe("DatabaseConstraintError");
  });
});

describe("the constraint tables themselves", () => {
  it("lists every name once, so a renamed constraint cannot hide behind a duplicate", () => {
    expect(KNOWN_CONSTRAINT_NAMES.length).toBe(new Set(KNOWN_CONSTRAINT_NAMES).size);
    for (const name of KNOWN_CONSTRAINT_NAMES) {
      expect(name.trim().length).toBeGreaterThan(0);
    }
  });

  it("covers the tenant-scope keys, because a misfiled row is the failure that matters most", () => {
    for (const name of [
      "business_entity_scope_fk",
      "business_contact_scope_fk",
      "evidence_record_scope_fk",
      "audit_event_scope_fk",
    ]) {
      expect(KNOWN_CONSTRAINT_NAMES).toContain(name);
    }
  });
});
