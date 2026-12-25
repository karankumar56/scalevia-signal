import type { Result } from "@scalevia/shared";
import { err, ok } from "@scalevia/shared";
import type { DimensionId } from "./dimensions";
import { DIMENSION_ORDER } from "./dimensions";

/**
 * Customer-tunable ranking rules. Weights are relative shares of the composite,
 * never absolute points, so an explanation can state how much of the outcome a
 * dimension was allowed to decide.
 */
export interface ScoringConfig {
  readonly weights: Readonly<Record<DimensionId, number>>;
  /** Composite at or above which a lead is worth sales time now. */
  readonly threshold: number;
  /** Share of the weighting that must be evidenced before any score is produced. */
  readonly minCoverage: number;
}

export type WeightRejectionCode =
  | "weight_not_finite"
  | "weight_negative"
  | "weights_all_zero"
  | "weights_outside_tolerance"
  | "threshold_out_of_range"
  | "min_coverage_out_of_range";

export interface WeightRejection {
  readonly code: WeightRejectionCode;
  readonly message: string;
  readonly dimension: DimensionId | null;
  readonly received: number;
}

/** Hand-entered weights such as 0.33/0.33/0.34 must pass; a 1.4 total must not. */
export const WEIGHT_SUM_TOLERANCE = 1e-3;

export const defaultScoringConfig: ScoringConfig = {
  weights: {
    icp_fit: 0.35,
    evidence_confidence: 0.25,
    opportunity: 0.2,
    contactability: 0.2,
  },
  threshold: 60,
  minCoverage: 0.5,
};

const reject = (
  code: WeightRejectionCode,
  message: string,
  dimension: DimensionId | null,
  received: number,
): Result<ScoringConfig, WeightRejection> => err({ code, message, dimension, received });

export const validateWeights = (config: ScoringConfig): Result<ScoringConfig, WeightRejection> => {
  let total = 0;
  for (const dimension of DIMENSION_ORDER) {
    const weight = config.weights[dimension];
    if (typeof weight !== "number" || !Number.isFinite(weight)) {
      return reject("weight_not_finite", `weight for ${dimension} is not a finite number`, dimension, Number.NaN);
    }
    if (weight < 0) {
      return reject("weight_negative", `weight for ${dimension} is negative`, dimension, weight);
    }
    total += weight;
  }

  if (total === 0) {
    return reject("weights_all_zero", "every dimension weight is zero, so no lead can be ranked", null, 0);
  }
  if (Math.abs(total - 1) > WEIGHT_SUM_TOLERANCE) {
    return reject(
      "weights_outside_tolerance",
      `weights sum to ${total}, which is more than ${WEIGHT_SUM_TOLERANCE} away from 1`,
      null,
      total,
    );
  }
  if (!Number.isFinite(config.threshold) || config.threshold < 0 || config.threshold > 100) {
    return reject("threshold_out_of_range", "threshold must sit inside the 0-100 scale", null, config.threshold);
  }
  if (!Number.isFinite(config.minCoverage) || config.minCoverage < 0 || config.minCoverage > 1) {
    return reject(
      "min_coverage_out_of_range",
      "minCoverage is a share of the weighting and must sit between 0 and 1",
      null,
      config.minCoverage,
    );
  }

  // Normalise so rounding cannot drift between evaluation and explanation.
  const normalized: Record<DimensionId, number> = {
    icp_fit: config.weights.icp_fit / total,
    evidence_confidence: config.weights.evidence_confidence / total,
    opportunity: config.weights.opportunity / total,
    contactability: config.weights.contactability / total,
  };
  return ok({ weights: normalized, threshold: config.threshold, minCoverage: config.minCoverage });
};
