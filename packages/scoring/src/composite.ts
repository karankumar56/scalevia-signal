import type { DimensionId, DimensionScore, ScoreReason } from "./dimensions";
import { DIMENSION_ORDER, dimensionLabel } from "./dimensions";
import type { ScoringConfig } from "./weights";

export interface LeadScore {
  /** Raw weighted mean of the evidenced dimensions, null when not rankable. */
  readonly value: number | null;
  /** Integer shown to the user; clamped so rounding can never exceed the scale. */
  readonly displayValue: number | null;
  /** Share (0-1) of the configured weighting that actually had evidence. */
  readonly coverage: number;
  readonly unknownDimensions: readonly DimensionId[];
  readonly threshold: number;
  readonly thresholdMet: boolean | null;
  /** Composite-level factors: each contributes the points it added to `value`. */
  readonly reasons: readonly ScoreReason[];
  readonly dimensions: readonly DimensionScore[];
}

const roundPoints = (value: number): number => Math.round(value * 10) / 10;

/** Output always lists dimensions in the configured order, so input order cannot change the result. */
const inCanonicalOrder = (dimensions: readonly DimensionScore[]): DimensionScore[] =>
  DIMENSION_ORDER.map((dimension) => dimensions.find((entry) => entry.dimension === dimension)).filter(
    (entry): entry is DimensionScore => entry !== undefined,
  );

/** 99.6 displays as 100 and 100.4 still displays as 100 — never above the scale. */
export const displayScore = (value: number | null): number | null =>
  value === null ? null : Math.max(0, Math.min(100, Math.round(value)));

export const computeLeadScore = (
  dimensions: readonly DimensionScore[],
  config: ScoringConfig,
): LeadScore => {
  const reasons: ScoreReason[] = [];
  const unknownDimensions: DimensionId[] = [];
  const adopted: DimensionScore[] = [];
  const ordered = inCanonicalOrder(dimensions);

  // Fixed traversal order keeps the floating point accumulation reproducible;
  // input order must never change the number a lead ranks with.
  for (const dimension of DIMENSION_ORDER) {
    const matches = dimensions.filter((entry) => entry.dimension === dimension);
    const entry = matches[0];
    if (matches.length > 1) {
      reasons.push({
        factor: "duplicate_dimension_result",
        contribution: 0,
        detail: `${matches.length} results were supplied for ${dimensionLabel(dimension)}; only the first was used`,
        evidenceId: null,
      });
    }
    if (entry === undefined || entry.value === null) {
      unknownDimensions.push(dimension);
      reasons.push({
        factor: dimensionLabel(dimension),
        contribution: 0,
        detail:
          entry === undefined
            ? "no result was produced for this dimension, so it is not counted"
            : "not researched: this dimension has no evidence, so it is excluded rather than scored as zero",
        evidenceId: null,
      });
      continue;
    }
    adopted.push(entry);
  }

  const weightOf = (dimension: DimensionId): number => {
    const weight = config.weights[dimension];
    return Number.isFinite(weight) && weight > 0 ? weight : 0;
  };
  const totalWeight = DIMENSION_ORDER.reduce((total, dimension) => total + weightOf(dimension), 0);
  const consideredWeight = adopted.reduce((total, entry) => total + weightOf(entry.dimension), 0);
  const coverageRatio = totalWeight === 0 ? 0 : consideredWeight / totalWeight;
  // Rounded for reporting only: the minCoverage gate compares against the true share.
  const coverage = Math.round(coverageRatio * 1000) / 1000;

  if (totalWeight === 0) {
    return {
      value: null,
      displayValue: null,
      coverage: 0,
      unknownDimensions: [...DIMENSION_ORDER],
      threshold: config.threshold,
      thresholdMet: null,
      reasons: [
        ...reasons,
        {
          factor: "configuration",
          contribution: 0,
          detail: "every dimension weight is zero, so no composite score exists",
          evidenceId: null,
        },
      ],
      dimensions: ordered,
    };
  }

  if (consideredWeight === 0) {
    return {
      value: null,
      displayValue: null,
      coverage: 0,
      unknownDimensions,
      threshold: config.threshold,
      thresholdMet: null,
      reasons,
      dimensions: ordered,
    };
  }

  let weightedTotal = 0;
  for (const entry of adopted) {
    const weight = weightOf(entry.dimension);
    const points = roundPoints((weight / consideredWeight) * (entry.value ?? 0));
    weightedTotal += points;
    const label = dimensionLabel(entry.dimension);
    const evidenceId = entry.evidenceIds[0] ?? null;
    reasons.push({
      factor: label,
      contribution: points,
      detail:
        evidenceId === null
          ? `${label} scored ${entry.value ?? 0} of 100 at ${Math.round(
              (weight / consideredWeight) * 100,
            )}% of the evidenced weighting, but cites no evidence`
          : `${label} scored ${entry.value ?? 0} of 100 at ${Math.round(
              (weight / consideredWeight) * 100,
            )}% of the evidenced weighting`,
      evidenceId,
    });
  }

  const belowMinCoverage = coverageRatio < config.minCoverage;
  if (belowMinCoverage) {
    // Thin data must not be ranked: an unranked lead is an honest outcome, a
    // confident score on one evidence record is the failure the spec forbids.
    reasons.push({
      factor: "insufficient_coverage",
      contribution: 0,
      detail: `only ${Math.round(coverage * 100)}% of the weighting was evidenced, below the required ${
        Math.round(config.minCoverage * 100)
      }%; the dimensions ${unknownDimensions.map(dimensionLabel).join(", ") || "none"} stayed unknown`,
      evidenceId: null,
    });
    return {
      value: null,
      displayValue: null,
      coverage,
      unknownDimensions,
      threshold: config.threshold,
      thresholdMet: null,
      reasons,
      dimensions: ordered,
    };
  }

  const value = Math.max(0, Math.min(100, roundPoints(weightedTotal)));
  return {
    value,
    displayValue: displayScore(value),
    coverage,
    unknownDimensions,
    threshold: config.threshold,
    thresholdMet: value >= config.threshold,
    reasons,
    dimensions: ordered,
  };
};
