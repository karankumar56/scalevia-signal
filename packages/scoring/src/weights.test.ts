import { describe, expect, it } from "vitest";
import { WEIGHT_SUM_TOLERANCE, defaultScoringConfig, validateWeights } from "./weights";

const weights = (icp: number, evidence: number, opportunity: number, contact: number) => ({
  icp_fit: icp,
  evidence_confidence: evidence,
  opportunity,
  contactability: contact,
});

describe("validateWeights", () => {
  it("accepts the shipped default configuration", () => {
    const result = validateWeights(defaultScoringConfig);
    expect(result.ok).toBe(true);
  });

  it("rejects weights that do not sum to 1", () => {
    const result = validateWeights({
      weights: weights(0.5, 0.5, 0.5, 0.5),
      threshold: 60,
      minCoverage: 0.5,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("weights_outside_tolerance");
    expect(result.error.message).toContain("2");
  });

  it("rejects a total below 1 as loudly as above it", () => {
    const result = validateWeights({
      weights: weights(0.2, 0.2, 0.1, 0.1),
      threshold: 50,
      minCoverage: 0.5,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("weights_outside_tolerance");
  });

  it("tolerates hand entered rounding but nothing larger", () => {
    const okConfig = validateWeights({
      weights: weights(0.33, 0.33, 0.34, WEIGHT_SUM_TOLERANCE / 2),
      threshold: 50,
      minCoverage: 0.5,
    });
    expect(okConfig.ok).toBe(true);
    const tooFar = validateWeights({
      weights: weights(0.33, 0.33, 0.34, WEIGHT_SUM_TOLERANCE * 4),
      threshold: 50,
      minCoverage: 0.5,
    });
    expect(tooFar.ok).toBe(false);
  });

  it("names the offending dimension for negative and non finite weights", () => {
    const negative = validateWeights({
      weights: weights(-0.1, 0.4, 0.4, 0.3),
      threshold: 50,
      minCoverage: 0.5,
    });
    expect(negative.ok).toBe(false);
    if (negative.ok) return;
    expect(negative.error.code).toBe("weight_negative");
    expect(negative.error.dimension).toBe("icp_fit");

    const nan = validateWeights({
      weights: weights(Number.NaN, 0.34, 0.33, 0.33),
      threshold: 50,
      minCoverage: 0.5,
    });
    expect(nan.ok).toBe(false);
    if (nan.ok) return;
    expect(nan.error.code).toBe("weight_not_finite");
  });

  it("refuses an all zero configuration that could rank nothing", () => {
    const result = validateWeights({ weights: weights(0, 0, 0, 0), threshold: 50, minCoverage: 0.5 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("weights_all_zero");
  });

  it("keeps thresholds and coverage inside their scales", () => {
    const threshold = validateWeights({ weights: defaultScoringConfig.weights, threshold: 140, minCoverage: 0.5 });
    expect(threshold.ok).toBe(false);
    if (threshold.ok) return;
    expect(threshold.error.code).toBe("threshold_out_of_range");

    const coverage = validateWeights({ weights: defaultScoringConfig.weights, threshold: 60, minCoverage: 1.5 });
    expect(coverage.ok).toBe(false);
    if (coverage.ok) return;
    expect(coverage.error.code).toBe("min_coverage_out_of_range");
  });

  it("normalises accepted weights so they sum to exactly 1", () => {
    const result = validateWeights({
      weights: weights(0.35, 0.25, 0.2, 0.2),
      threshold: 60,
      minCoverage: 0.5,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const total = Object.values(result.value.weights).reduce((sum, weight) => sum + weight, 0);
    expect(Math.abs(total - 1)).toBeLessThan(1e-12);
  });
});
