import { describe, expect, it } from "vitest";
import { fixedClock } from "@scalevia/shared";
import {
  freshnessLabel,
  nextVerificationStatus,
  stampVerification,
  verificationLadder,
  type LadderRejection,
  type VerificationEvidenceInput,
} from "./verification";
import type { VerificationStatus } from "@scalevia/schemas";

const expectErr = (result: ReturnType<typeof nextVerificationStatus>): LadderRejection => {
  if (result.ok) throw new Error(`expected a rejection, got ${result.value}`);
  return result.error;
};

const expectStep = (from: VerificationStatus, evidence: VerificationEvidenceInput): VerificationStatus => {
  const result = nextVerificationStatus(from, evidence);
  if (!result.ok) throw new Error(`expected a transition, got ${JSON.stringify(result.error)}`);
  return result.value;
};

describe("nextVerificationStatus", () => {
  it("walks the ladder one check at a time", () => {
    expect(verificationLadder).toEqual([
      "unverified",
      "syntax_valid",
      "domain_mx_checked",
      "provider_verified",
    ]);
    expect(expectStep("unverified", { method: "syntax_only" })).toBe("syntax_valid");
    expect(
      expectStep("syntax_valid", { method: "domain_mx", mxRecordsPresent: true }),
    ).toBe("domain_mx_checked");
    expect(
      expectStep("domain_mx_checked", {
        method: "provider",
        verifiedBy: "hunter",
        outcome: "valid",
      }),
    ).toBe("provider_verified");
  });

  it("refuses unverified -> provider_verified and names the skipped checks", () => {
    const rejection = expectErr(
      nextVerificationStatus("unverified", {
        method: "provider",
        verifiedBy: "hunter",
        outcome: "valid",
      }),
    );
    expect(rejection.reason).toBe("forward_jump");
    expect(rejection.missing).toEqual(["syntax_valid", "domain_mx_checked"]);
    expect(rejection.detail).toContain("syntax_valid -> domain_mx_checked");
  });

  it("refuses syntax_valid -> provider_verified for want of an MX check", () => {
    const rejection = expectErr(
      nextVerificationStatus("syntax_valid", {
        method: "provider",
        verifiedBy: "pdl",
        outcome: "valid",
      }),
    );
    expect(rejection.reason).toBe("forward_jump");
    expect(rejection.missing).toEqual(["domain_mx_checked"]);
  });

  it("will not treat an unanswered MX lookup as a check", () => {
    expect(
      expectErr(nextVerificationStatus("syntax_valid", { method: "domain_mx" })).reason,
    ).toBe("missing_evidence");
    expect(
      expectStep("syntax_valid", { method: "domain_mx", mxRecordsPresent: false }),
    ).toBe("risky");
  });

  it("requires a named provider and a recognised outcome", () => {
    expect(
      expectErr(
        nextVerificationStatus("domain_mx_checked", { method: "provider", outcome: "valid" }),
      ).reason,
    ).toBe("missing_verifier");
    expect(
      expectErr(
        nextVerificationStatus("domain_mx_checked", {
          method: "provider",
          verifiedBy: "  ",
          outcome: "valid",
        }),
      ).reason,
    ).toBe("missing_verifier");
    expect(
      expectErr(
        nextVerificationStatus("domain_mx_checked", { method: "provider", verifiedBy: "hunter" }),
      ).reason,
    ).toBe("missing_evidence");
  });

  it("lets provider and bounce evidence degrade a status", () => {
    expect(
      expectStep("domain_mx_checked", {
        method: "provider",
        verifiedBy: "hunter",
        outcome: "invalid",
      }),
    ).toBe("invalid");
    expect(
      expectStep("provider_verified", {
        method: "provider",
        verifiedBy: "hunter",
        outcome: "catch_all",
      }),
    ).toBe("risky");
    expect(expectStep("provider_verified", { method: "bounce_report" })).toBe("invalid");
    expect(expectStep("provider_verified", { method: "syntax_only" })).toBe("syntax_valid");
  });

  it("treats a public listing as a side transition that still cannot skip MX", () => {
    expect(
      expectStep("unverified", {
        method: "public_page",
        listingUrl: "https://acme.example/team",
      }),
    ).toBe("publicly_listed");
    expect(
      expectErr(nextVerificationStatus("unverified", { method: "public_page" })).reason,
    ).toBe("missing_evidence");
    expect(
      expectErr(
        nextVerificationStatus("publicly_listed", {
          method: "provider",
          verifiedBy: "hunter",
          outcome: "valid",
        }),
      ).missing,
    ).toEqual(["domain_mx_checked"]);
  });

  it("locks a pattern-derived email out of every positive status", () => {
    for (const status of ["syntax_valid", "domain_mx_checked", "provider_verified"] as const) {
      const from: VerificationStatus = status === "syntax_valid" ? "unverified" : "syntax_valid";
      const evidence: VerificationEvidenceInput =
        status === "provider_verified"
          ? { method: "provider", verifiedBy: "hunter", outcome: "valid", inferredPattern: true }
          : status === "domain_mx_checked"
            ? { method: "domain_mx", mxRecordsPresent: true, inferredPattern: true }
            : { method: "syntax_only", inferredPattern: true };
      expect(expectErr(nextVerificationStatus(from, evidence)).reason).toBe(
        "inferred_pattern_as_verified",
      );
    }
    expect(
      expectStep("unverified", { method: "none", inferredPattern: true }),
    ).toBe("unverified");
  });

  it("refuses input it cannot interpret", () => {
    expect(
      expectErr(
        nextVerificationStatus("unverified", { method: "carrier_lookup" as never }),
      ).reason,
    ).toBe("unknown_method");
    expect(
      expectErr(nextVerificationStatus("sorta_verified" as never, { method: "syntax_only" })).reason,
    ).toBe("unknown_source_status");
  });
});

describe("stampVerification", () => {
  const clock = fixedClock("2026-03-01T09:00:00.000Z");

  it("records the date from the injected clock", () => {
    const stamped = stampVerification("domain_mx_checked", clock);
    if (!stamped.ok) throw new Error("expected a stamp");
    expect(stamped.value).toEqual({
      status: "domain_mx_checked",
      verifiedAt: "2026-03-01T09:00:00.000Z",
      verifiedBy: null,
    });
  });

  it("cannot stamp provider_verified without a provider", () => {
    expect(stampVerification("provider_verified", clock).ok).toBe(false);
    expect(stampVerification("provider_verified", clock, " ").ok).toBe(false);
    const stamped = stampVerification("provider_verified", clock, "hunter");
    if (!stamped.ok) throw new Error("expected a stamp");
    expect(stamped.value.verifiedBy).toBe("hunter");
    expect(stamped.value.status).toBe("provider_verified");
  });
});

describe("freshnessLabel", () => {
  const clock = fixedClock("2026-01-20T00:00:00.000Z");

  it("never reports fresh for a missing or unreadable check date", () => {
    expect(freshnessLabel(null, 30, clock)).toBe("unknown");
    expect(freshnessLabel(undefined, 30, clock)).toBe("unknown");
    expect(freshnessLabel("", 30, clock)).toBe("unknown");
    expect(freshnessLabel("not-a-date", 30, clock)).toBe("unknown");
    expect(freshnessLabel("2026-01-19T00:00:00.000Z", 0, clock)).toBe("unknown");
  });

  it("does not trust a check date in the future", () => {
    expect(freshnessLabel("2026-02-01T00:00:00.000Z", 30, clock)).toBe("unknown");
  });

  it("splits the window into fresh, aging and stale", () => {
    expect(freshnessLabel("2026-01-19T00:00:00.000Z", 30, clock)).toBe("fresh");
    expect(freshnessLabel("2026-01-01T00:00:00.000Z", 30, clock)).toBe("aging");
    expect(freshnessLabel("2025-12-28T00:00:00.000Z", 30, clock)).toBe("aging");
    expect(freshnessLabel("2025-12-01T00:00:00.000Z", 30, clock)).toBe("stale");
    expect(freshnessLabel("2026-01-19T12:00:00.000Z", 1, clock)).toBe("fresh");
  });
});
