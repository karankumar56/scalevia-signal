import { describe, expect, it } from "vitest";
import type { Result } from "@scalevia/shared";
import {
  assertNotInferredAsVerified,
  checkDomainMx,
  classifyEmailType,
  detectPatternInferred,
  freeMailDomains,
  normalizeEmail,
  roleLocalParts,
  systemMxResolver,
  validateEmailSyntax,
  type EmailRejection,
  type MxResolver,
} from "./email";

const expectOk = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.value;
};

const reasonOf = <T, E extends { reason: string }>(result: Result<T, E>): string => {
  if (result.ok) throw new Error("expected a rejection");
  return result.error.reason;
};

const emailErr = (result: Result<string, EmailRejection>): EmailRejection => {
  if (result.ok) throw new Error(`expected a rejection, got ${result.value}`);
  return result.error;
};

describe("normalizeEmail", () => {
  it("strips a mailto: prefix in any case and trims surrounding space", () => {
    expect(expectOk(normalizeEmail("  MAILTO:Jane.Smith@ACME.com  "))).toBe("Jane.Smith@acme.com");
    expect(expectOk(normalizeEmail("mailto:research@acme.co.uk"))).toBe("research@acme.co.uk");
  });

  it("lowercases the domain but preserves local-part case", () => {
    expect(expectOk(normalizeEmail("John.Smith@Example.COM"))).toBe("John.Smith@example.com");
    expect(expectOk(normalizeEmail("john.smith@example.com"))).toBe("john.smith@example.com");
    expect(expectOk(normalizeEmail("A.B@X-Y.co"))).toBe("A.B@x-y.co");
  });

  it("refuses internal whitespace and control characters instead of sanitising them", () => {
    expect(reasonOf(normalizeEmail("john @acme.com"))).toBe("whitespace");
    expect(reasonOf(normalizeEmail("jo\nhn@acme.com"))).toBe("control_character");
    expect(reasonOf(normalizeEmail("john@acme\t.com"))).toBe("control_character");
  });

  it("rejects a non-ASCII local part with a named reason", () => {
    expect(reasonOf(normalizeEmail("josé@acme.com"))).toBe("non_ascii_local_part");
    expect(reasonOf(normalizeEmail("日本語@acme.com"))).toBe("non_ascii_local_part");
  });

  it("converts an internationalised domain to punycode explicitly", () => {
    expect(expectOk(normalizeEmail("info@münchen.de"))).toBe("info@xn--mnchen-3ya.de");
  });

  it("rejects an unbracketed IP domain and accepts a public bracketed literal", () => {
    expect(reasonOf(normalizeEmail("user@192.168.1.10"))).toBe("ip_literal_required");
    expect(reasonOf(normalizeEmail("user@[192.168.1.10]"))).toBe("private_address_literal");
    expect(reasonOf(normalizeEmail("user@[127.0.0.1]"))).toBe("private_address_literal");
    expect(reasonOf(normalizeEmail("user@[10.0.0.5]"))).toBe("private_address_literal");
    expect(reasonOf(normalizeEmail("user@[999.1.1.1]"))).toBe("address_literal_invalid");
    expect(reasonOf(normalizeEmail("user@[]"))).toBe("address_literal_invalid");
    expect(expectOk(normalizeEmail("user@[8.8.8.8]"))).toBe("user@[8.8.8.8]");
    expect(expectOk(normalizeEmail("hostmaster@[IPv6:2001:DB8::1]"))).toBe(
      "hostmaster@[IPv6:2001:db8::1]",
    );
    expect(reasonOf(normalizeEmail("hostmaster@[IPv6:zz01::1]"))).toBe("address_literal_invalid");
  });

  it("refuses structural junk rather than guessing a fix", () => {
    expect(reasonOf(normalizeEmail(""))).toBe("empty");
    expect(reasonOf(normalizeEmail("   "))).toBe("empty");
    expect(reasonOf(normalizeEmail("johnexample.com"))).toBe("missing_at");
    expect(reasonOf(normalizeEmail("a@b@example.com"))).toBe("multiple_at");
    expect(reasonOf(normalizeEmail("@acme.com"))).toBe("local_part_invalid");
    expect(reasonOf(normalizeEmail("john@"))).toBe("domain_empty");
    expect(reasonOf(normalizeEmail("john@localhost"))).toBe("domain_invalid");
    expect(reasonOf(normalizeEmail(".john@acme.com"))).toBe("local_part_invalid");
    expect(reasonOf(normalizeEmail("john..smith@acme.com"))).toBe("local_part_invalid");
    expect(reasonOf(normalizeEmail(`${"x".repeat(65)}@acme.com`))).toBe("local_part_too_long");
    expect(emailErr(normalizeEmail("john@localhost")).detail.length).toBeGreaterThan(0);
  });
});

describe("validateEmailSyntax", () => {
  it("accepts plain addresses and rejects malformed ones", () => {
    expect(validateEmailSyntax("john.smith@acme.com")).toBe(true);
    expect(validateEmailSyntax("a+b@example.co.uk")).toBe(true);
    expect(validateEmailSyntax("john@@acme.com")).toBe(false);
    expect(validateEmailSyntax("john@acme..com")).toBe(false);
    expect(validateEmailSyntax("john@-acme.com")).toBe(false);
    expect(validateEmailSyntax("")).toBe(false);
    expect(validateEmailSyntax("   ")).toBe(false);
  });
});

describe("classifyEmailType", () => {
  it("maps the documented generic, departmental and role words", () => {
    expect(classifyEmailType("info@acme.com")).toBe("general_inquiry");
    expect(classifyEmailType("hello@acme.com")).toBe("general_inquiry");
    expect(classifyEmailType("Contact@acme.com")).toBe("general_inquiry");
    expect(classifyEmailType("office@acme.com")).toBe("general_inquiry");
    expect(classifyEmailType("sales@acme.com")).toBe("departmental");
    expect(classifyEmailType("support@acme.com")).toBe("departmental");
    expect(classifyEmailType("marketing@acme.com")).toBe("departmental");
    expect(classifyEmailType("owner@acme.com")).toBe("role_based");
    expect(classifyEmailType("manager@acme.com")).toBe("role_based");
    expect(classifyEmailType("admin@acme.com")).toBe("role_based");
    expect(roleLocalParts).toContain("owner");
  });

  it("lets a caller add workspace-known role words", () => {
    expect(classifyEmailType("estimator@acme.com")).toBe("unknown");
    expect(classifyEmailType("estimator@acme.com", { knownRoleWords: ["estimator"] })).toBe("role_based");
  });

  it("labels free-mail as personal even when the local part looks like a name", () => {
    expect(freeMailDomains).toContain("gmail.com");
    expect(classifyEmailType("john.smith@gmail.com")).toBe("personal");
    expect(classifyEmailType("jane@outlook.com")).toBe("personal");
    expect(classifyEmailType("sales@hotmail.com")).toBe("personal");
  });

  it("labels a name-shaped local part on a business domain as individual_business", () => {
    expect(classifyEmailType("john.smith@acme.com")).toBe("individual_business");
    expect(classifyEmailType("mary-jones@acme.com")).toBe("individual_business");
    expect(classifyEmailType("smith.jane@acme.com", { displayName: "Jane Smith" })).toBe(
      "individual_business",
    );
  });

  it("does not read a company label or a numbered mailbox as a person's name", () => {
    expect(classifyEmailType("acme@acme.com")).toBe("unknown");
    expect(classifyEmailType("user2024@acme.com")).toBe("unknown");
    expect(classifyEmailType("newsletter@acme.com")).toBe("unknown");
  });

  it("prefers the derivation flag over every other classification", () => {
    expect(classifyEmailType("john.smith@acme.com", { inferred: true })).toBe("inferred_pattern");
    expect(classifyEmailType("john.smith@acme.com", { displayName: "John Smith" })).toBe(
      "inferred_pattern",
    );
    expect(classifyEmailType("info@acme.com", { displayName: "John Smith" })).toBe("general_inquiry");
  });

  it("returns unknown for anything that cannot be parsed", () => {
    expect(classifyEmailType("not-an-email")).toBe("unknown");
    expect(classifyEmailType("")).toBe("unknown");
  });
});

describe("detectPatternInferred", () => {
  it("matches the documented naming constructions exactly", () => {
    expect(detectPatternInferred("john.smith@acme.com", "acme.com", "John Smith")).toBe(true);
    expect(detectPatternInferred("johnsmith@acme.com", "acme.com", "John Smith")).toBe(true);
    expect(detectPatternInferred("johns@acme.com", "acme.com", "John Smith")).toBe(true);
    expect(detectPatternInferred("jsmith@acme.com", "acme.com", "John Smith")).toBe(true);
    expect(detectPatternInferred("john-smith@acme.com", "acme.com", "John Smith")).toBe(true);
    expect(detectPatternInferred("john@acme.com", "acme.com", "John Smith")).toBe(true);
    expect(detectPatternInferred("jose.smith@acme.com", "acme.com", "José Smith")).toBe(true);
  });

  it("stays false for near misses and when no display name is evidenced", () => {
    expect(detectPatternInferred("jack.smith@acme.com", "acme.com", "John Smith")).toBe(false);
    expect(detectPatternInferred("john.smith@acme.com", "acme.com", null)).toBe(false);
    expect(detectPatternInferred("info@acme.com", "acme.com", "John Smith")).toBe(false);
    expect(detectPatternInferred("john.smith@acme.com", "acme.com", "  ")).toBe(false);
    expect(detectPatternInferred("j.smith@acme.com", "acme.com", "John Smith")).toBe(false);
  });
});

describe("assertNotInferredAsVerified", () => {
  it("refuses every positive status for a pattern-derived address", () => {
    expect(assertNotInferredAsVerified("provider_verified", true).ok).toBe(false);
    expect(assertNotInferredAsVerified("domain_mx_checked", true).ok).toBe(false);
    expect(assertNotInferredAsVerified("syntax_valid", true).ok).toBe(false);
    expect(assertNotInferredAsVerified("publicly_listed", true).ok).toBe(false);
    expect(reasonOf(assertNotInferredAsVerified("provider_verified", true))).toBe(
      "inferred_pattern_as_verified",
    );
  });

  it("allows only statuses that assert nothing, and never constrains real evidence", () => {
    expect(assertNotInferredAsVerified("unverified", true).ok).toBe(true);
    expect(assertNotInferredAsVerified("unknown", true).ok).toBe(true);
    expect(assertNotInferredAsVerified("provider_verified", false).ok).toBe(true);
  });
});

describe("checkDomainMx", () => {
  it("reports true when the injected resolver returns a usable record", async () => {
    const calls: string[] = [];
    const resolver: MxResolver = async (domain) => {
      calls.push(domain);
      return [{ exchange: "mx1.acme.com", priority: 10 }];
    };
    await expect(checkDomainMx("acme.com", resolver)).resolves.toEqual({ ok: true, value: true });
    expect(calls).toEqual(["acme.com"]);
  });

  it("reports false for an empty answer and errors instead of guessing on a throwing resolver", async () => {
    await expect(checkDomainMx("acme.com", async () => [])).resolves.toEqual({ ok: true, value: false });
    await expect(
      checkDomainMx("acme.com", async () => [{ exchange: " ", priority: 0 }]),
    ).resolves.toEqual({ ok: true, value: false });
    const failing: MxResolver = async () => {
      throw new Error("SERVFAIL");
    };
    const result = await checkDomainMx("acme.com", failing);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.reason).toBe("resolver_failed");
  });

  it("rejects a bad domain or an address literal without touching the resolver", async () => {
    let touched = 0;
    const resolver: MxResolver = async (domain) => {
      touched += 1;
      return [{ exchange: domain, priority: 1 }];
    };
    expect(await checkDomainMx("not a domain", resolver)).toMatchObject({
      ok: false,
      error: { reason: "invalid_domain" },
    });
    expect(await checkDomainMx("[8.8.8.8]", resolver)).toMatchObject({
      ok: false,
      error: { reason: "address_literal_domain" },
    });
    expect(touched).toBe(0);
  });

  it("flags a resolver that does not answer with an array", async () => {
    const broken = async () => 42 as unknown as readonly { exchange: string; priority: number }[];
    expect(await checkDomainMx("acme.com", broken)).toMatchObject({
      ok: false,
      error: { reason: "resolver_misconfigured" },
    });
  });

  it("keeps node:dns behind the injectable resolver so tests need no network", () => {
    expect(typeof systemMxResolver).toBe("function");
    expect(freeMailDomains.length).toBeGreaterThan(10);
  });
});
