import type { Result } from "@scalevia/shared";
import { err, ok } from "@scalevia/shared";

/**
 * Optional 10-point model described in PRODUCT-SPECIFICATION.md section 8. The
 * specification titles it after the founding tenant workspace; that name is
 * pending an owner decision, so no tenant identifier appears in any exported
 * name, id or label here. Opt-in only — it must never be forced on a workspace.
 *
 * SPEC FORBIDDEN INFERENCE: a business with weak or absent marketing is not
 * evidence that it has budget or willingness to buy. "Marketing affordability
 * indicators" is the one sub-score where a guess turns into a salesperson
 * wasting an afternoon, so `affordabilityRequiresEvidence` refuses a nonzero
 * affordability value that carries no evidence reference. A poor-looking website
 * can justify `marketing_gap`; it can never justify `affordability`.
 */
export type MarketingGap10SubScoreId =
  | "affordability"
  | "marketing_gap"
  | "demand_capacity"
  | "decision_maker_access";

export type AffordabilityScore = 0 | 1 | 2 | 3 | "unknown";
export type MarketingGapScore = 0 | 1 | 2 | 3 | "unknown";
export type DemandCapacityScore = 0 | 1 | 2 | "unknown";
export type DecisionMakerAccessScore = 0 | 1 | 2 | "unknown";

export type MarketingGapClassification =
  | "priority"
  | "nurture"
  | "low_priority"
  | "insufficient_evidence";

export const MARKETING_GAP_10_MAX = 10;

export interface MarketingGap10Input {
  readonly affordability: AffordabilityScore;
  readonly affordabilityEvidenceId: string | null;
  readonly marketingGap: MarketingGapScore;
  readonly marketingGapEvidenceId: string | null;
  readonly demandCapacity: DemandCapacityScore;
  readonly demandCapacityEvidenceId: string | null;
  readonly decisionMakerAccess: DecisionMakerAccessScore;
  readonly decisionMakerAccessEvidenceId: string | null;
}

export interface AffordabilityGuardInput {
  readonly affordability: AffordabilityScore;
  readonly affordabilityEvidenceId: string | null;
}

export type MarketingGap10RejectionCode =
  | "affordability_without_evidence"
  | "unknown_subscore_with_evidence";

export interface MarketingGap10Rejection {
  readonly code: MarketingGap10RejectionCode;
  readonly message: string;
  readonly subScore: MarketingGap10SubScoreId;
}

export interface MarketingGap10SubScoreResult {
  readonly id: MarketingGap10SubScoreId;
  readonly label: string;
  /** null when the sub-score was not assessed; never a silent 0. */
  readonly value: number | null;
  readonly max: number;
  readonly evidenceId: string | null;
  readonly detail: string;
}

export interface MarketingGap10Result {
  readonly presetId: "marketing-gap-10";
  /** Attained subtotal of the assessed sub-scores only. */
  readonly total: number;
  readonly max: number;
  /** True when at least one sub-score is unknown, so `total` understates the lead. */
  readonly partial: boolean;
  readonly unknownSubScores: readonly MarketingGap10SubScoreId[];
  readonly classification: MarketingGapClassification;
  /** Provisional whenever `partial`: the band can only rise as research completes. */
  readonly classificationProvisional: boolean;
  readonly subScores: readonly MarketingGap10SubScoreResult[];
}

/** Spec section 8 default bands, evaluated on the attained subtotal. */
export const classifyMarketingGap10 = (total: number): MarketingGapClassification => {
  if (total >= 7) return "priority";
  if (total >= 5) return "nurture";
  return "low_priority";
};

/**
 * Runtime guard, not a type trick: affordability is the sub-score a model is most
 * tempted to guess from "this business clearly is not spending on marketing".
 */
export const affordabilityRequiresEvidence = (
  input: AffordabilityGuardInput,
): Result<true, MarketingGap10Rejection> => {
  if (input.affordability === "unknown") return ok(true);
  if (input.affordability > 0 && (input.affordabilityEvidenceId === null || input.affordabilityEvidenceId.length === 0)) {
    return err({
      code: "affordability_without_evidence",
      message:
        "marketing affordability indicators scored " +
        `${input.affordability} without an evidence reference: poor marketing is not evidence of budget`,
      subScore: "affordability",
    });
  }
  return ok(true);
};

interface SubScoreSpec<T extends number> {
  readonly id: MarketingGap10SubScoreId;
  readonly label: string;
  readonly max: T;
  readonly value: T | "unknown";
  readonly evidenceId: string | null;
}

const assess = <T extends number>(spec: SubScoreSpec<T>): MarketingGap10SubScoreResult => {
  if (spec.value === "unknown") {
    return {
      id: spec.id,
      label: spec.label,
      value: null,
      max: spec.max,
      evidenceId: null,
      detail: "not researched, so it is left out of the subtotal instead of counted as 0",
    };
  }
  return {
    id: spec.id,
    label: spec.label,
    value: spec.value,
    max: spec.max,
    evidenceId: spec.evidenceId,
    detail:
      spec.evidenceId !== null && spec.evidenceId.length > 0
        ? `scored ${spec.value} of ${spec.max}`
        : `scored ${spec.value} of ${spec.max} without a cited evidence reference`,
  };
};

export const scoreMarketingGap10 = (
  input: MarketingGap10Input,
): Result<MarketingGap10Result, MarketingGap10Rejection> => {
  const guard = affordabilityRequiresEvidence(input);
  if (!guard.ok) return guard;

  const specs: readonly SubScoreSpec<number>[] = [
    {
      id: "affordability",
      label: "Marketing affordability indicators",
      max: 3,
      value: input.affordability,
      evidenceId: input.affordabilityEvidenceId,
    },
    {
      id: "marketing_gap",
      label: "Visible marketing gap",
      max: 3,
      value: input.marketingGap,
      evidenceId: input.marketingGapEvidenceId,
    },
    {
      id: "demand_capacity",
      label: "Ability to fulfil additional demand",
      max: 2,
      value: input.demandCapacity,
      evidenceId: input.demandCapacityEvidenceId,
    },
    {
      id: "decision_maker_access",
      label: "Decision-maker accessibility",
      max: 2,
      value: input.decisionMakerAccess,
      evidenceId: input.decisionMakerAccessEvidenceId,
    },
  ];

  // "unknown" alongside an evidence reference is a contradiction: either the
  // research found something or it did not.
  for (const spec of specs) {
    if (spec.value === "unknown" && spec.evidenceId !== null && spec.evidenceId.length > 0) {
      return err({
        code: "unknown_subscore_with_evidence",
        message: `${spec.id} is reported as unknown yet cites evidence ${spec.evidenceId}`,
        subScore: spec.id,
      });
    }
  }

  const subScores = specs.map(assess);
  const unknownSubScores = subScores
    .filter((subScore) => subScore.value === null)
    .map((subScore) => subScore.id);
  const total = subScores.reduce((sum, subScore) => sum + (subScore.value ?? 0), 0);
  const partial = unknownSubScores.length > 0;
  // An entirely unresearched lead has no subtotal to band: classifying it would be
  // the same overclaim the rest of this package exists to prevent.
  const classification: MarketingGapClassification =
    subScores.length === unknownSubScores.length ? "insufficient_evidence" : classifyMarketingGap10(total);

  return ok({
    presetId: "marketing-gap-10",
    total,
    max: MARKETING_GAP_10_MAX,
    partial,
    unknownSubScores,
    classification,
    classificationProvisional: partial,
    subScores,
  });
};

export interface MarketingGap10Preset {
  readonly id: "marketing-gap-10";
  readonly label: string;
  readonly max: number;
  readonly subScores: readonly { readonly id: MarketingGap10SubScoreId; readonly label: string; readonly max: number }[];
  readonly bands: readonly { readonly classification: MarketingGapClassification; readonly min: number; readonly max: number }[];
  readonly score: (input: MarketingGap10Input) => Result<MarketingGap10Result, MarketingGap10Rejection>;
}

export const marketingGap10Preset: MarketingGap10Preset = {
  id: "marketing-gap-10",
  label: "Marketing gap 10-point qualification model",
  max: MARKETING_GAP_10_MAX,
  subScores: [
    { id: "affordability", label: "Marketing affordability indicators", max: 3 },
    { id: "marketing_gap", label: "Visible marketing gap", max: 3 },
    { id: "demand_capacity", label: "Ability to fulfil additional demand", max: 2 },
    { id: "decision_maker_access", label: "Decision-maker accessibility", max: 2 },
  ],
  bands: [
    { classification: "priority", min: 7, max: 10 },
    { classification: "nurture", min: 5, max: 6 },
    { classification: "low_priority", min: 0, max: 4 },
  ],
  score: scoreMarketingGap10,
};
