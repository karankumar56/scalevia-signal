import { daysBetween, err, ok, systemClock, type Clock, type Result } from "@scalevia/shared";
import type { VerificationStatus } from "@scalevia/schemas";
import { assertNotInferredAsVerified } from "./email";

/** Ordered trust ladder. A status may never exceed the check that produced it. */
export const verificationLadder: readonly VerificationStatus[] = [
  "unverified",
  "syntax_valid",
  "domain_mx_checked",
  "provider_verified",
];

export type VerificationMethod =
  | "none"
  | "syntax_only"
  | "domain_mx"
  | "provider"
  | "public_page"
  | "bounce_report";

export type ProviderOutcome = "valid" | "invalid" | "risky" | "catch_all" | "unknown";

export type VerificationEvidenceInput = {
  readonly method: VerificationMethod;
  /** Validation provider id. Mandatory whenever evidence could yield `provider_verified`. */
  readonly verifiedBy?: string | null | undefined;
  readonly outcome?: ProviderOutcome | undefined;
  readonly mxRecordsPresent?: boolean | undefined;
  readonly listingUrl?: string | null | undefined;
  readonly inferredPattern?: boolean | undefined;
};

export type LadderRejectionReason =
  | "unknown_source_status"
  | "unknown_method"
  | "missing_evidence"
  | "missing_verifier"
  | "forward_jump"
  | "inferred_pattern_as_verified";

export type LadderRejection = {
  readonly reason: LadderRejectionReason;
  readonly detail: string;
  readonly missing?: readonly VerificationStatus[] | undefined;
};

/**
 * Negative and unknown states assert nothing positive, so they sit at the bottom
 * of the ladder: leaving them requires walking the checks again.
 * `publicly_listed` is deliberately level 1: being printed on a page is not
 * evidence that the address is deliverable.
 */
const RANK: Record<VerificationStatus, number> = {
  unverified: 0,
  unknown: 0,
  risky: 0,
  invalid: 0,
  syntax_valid: 1,
  publicly_listed: 1,
  domain_mx_checked: 2,
  provider_verified: 3,
};

const textOrNull = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const missingSteps = (fromRank: number, toRank: number): VerificationStatus[] =>
  verificationLadder.slice(fromRank + 1, toRank) as VerificationStatus[];

const providerTarget = (
  evidence: VerificationEvidenceInput,
): Result<VerificationStatus, LadderRejection> => {
  if (textOrNull(evidence.verifiedBy) === null) {
    return err({
      reason: "missing_verifier",
      detail: "provider evidence must identify which validation provider produced it",
    });
  }
  const outcome = evidence.outcome ?? "unknown";
  if (outcome === "valid") return ok("provider_verified");
  if (outcome === "invalid") return ok("invalid");
  if (outcome === "risky" || outcome === "catch_all") return ok("risky");
  return err({
    reason: "missing_evidence",
    detail: "provider returned no recognised outcome, so no status can be claimed",
  });
};

const targetForEvidence = (
  evidence: VerificationEvidenceInput,
): Result<VerificationStatus, LadderRejection> => {
  if (evidence.method === "none") return ok("unverified");
  if (evidence.method === "syntax_only") return ok("syntax_valid");
  if (evidence.method === "bounce_report") return ok("invalid");
  if (evidence.method === "public_page") {
    return textOrNull(evidence.listingUrl) === null
      ? err({
          reason: "missing_evidence",
          detail: "public_page evidence must name the listing URL where the contact is published",
        })
      : ok("publicly_listed");
  }
  if (evidence.method === "domain_mx") {
    return typeof evidence.mxRecordsPresent !== "boolean"
      ? err({
          reason: "missing_evidence",
          detail: "domain_mx evidence must state whether MX records were returned; an unanswered lookup is not a check",
        })
      : ok(evidence.mxRecordsPresent ? "domain_mx_checked" : "risky");
  }
  if (evidence.method === "provider") return providerTarget(evidence);
  return err({
    reason: "unknown_method",
    detail: `${JSON.stringify(evidence.method)} is not a check this ladder understands`,
  });
};

const KNOWN_METHODS: readonly VerificationMethod[] = [
  "none",
  "syntax_only",
  "domain_mx",
  "provider",
  "public_page",
  "bounce_report",
];

export const nextVerificationStatus = (
  from: VerificationStatus,
  evidence: VerificationEvidenceInput,
): Result<VerificationStatus, LadderRejection> => {
  const fromRank = Object.hasOwn(RANK, from) ? RANK[from] : Number.NaN;
  if (Number.isNaN(fromRank)) {
    return err({
      reason: "unknown_source_status",
      detail: `${JSON.stringify(from)} is not a verification status, so no transition can be judged`,
    });
  }
  if (!KNOWN_METHODS.includes(evidence.method)) {
    return err({
      reason: "unknown_method",
      detail: `${JSON.stringify(evidence.method)} is not a check this ladder understands`,
    });
  }
  const target = targetForEvidence(evidence);
  if (!target.ok) return target;

  if (evidence.inferredPattern === true) {
    const guard = assertNotInferredAsVerified(target.value, true);
    if (!guard.ok) {
      return err({ reason: "inferred_pattern_as_verified", detail: guard.error.detail });
    }
  }

  const toRank = RANK[target.value];
  if (toRank > fromRank + 1) {
    const missing = missingSteps(fromRank, toRank);
    return err({
      reason: "forward_jump",
      detail: `${from} -> ${target.value} is a forward jump; no evidence recorded for ${missing.join(" -> ")}`,
      missing,
    });
  }
  return ok(target.value);
};

export type StampedVerification<S extends VerificationStatus = VerificationStatus> = {
  readonly status: S;
  readonly verifiedAt: string;
  readonly verifiedBy: S extends "provider_verified" ? string : string | null;
};

/**
 * Callers own the date so a re-check cannot be backdated; `provider_verified`
 * without a named provider is unrepresentable here.
 */
export const stampVerification = <S extends VerificationStatus>(
  status: S,
  clock: Clock = systemClock,
  verifiedBy?: string | null,
): Result<StampedVerification<S>, LadderRejection> => {
  const verifier = textOrNull(verifiedBy);
  if (status === "provider_verified" && verifier === null) {
    return err({
      reason: "missing_verifier",
      detail: "provider_verified must record which provider issued it",
    });
  }
  return ok({
    status,
    verifiedAt: clock.nowIso(),
    verifiedBy: verifier,
  } as StampedVerification<S>);
};

const AGING_RATIO = 0.6;

export type Freshness = "fresh" | "aging" | "stale" | "unknown";

/** An absent or unreadable check date is `unknown`, never `fresh`. */
export const freshnessLabel = (
  verifiedAtIso: string | null | undefined,
  maxAgeDays: number,
  clock: Clock = systemClock,
): Freshness => {
  if (typeof verifiedAtIso !== "string") return "unknown";
  const value = verifiedAtIso.trim();
  if (value.length === 0) return "unknown";
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return "unknown";
  const now = clock.nowIso();
  if (Number.isNaN(Date.parse(value)) || Number.isNaN(Date.parse(now))) return "unknown";
  const ageDays = daysBetween(value, now);
  // A check date in the future is corrupt data, not a brand-new verification.
  if (ageDays < 0) return "unknown";
  if (ageDays > maxAgeDays) return "stale";
  return ageDays > maxAgeDays * AGING_RATIO ? "aging" : "fresh";
};
