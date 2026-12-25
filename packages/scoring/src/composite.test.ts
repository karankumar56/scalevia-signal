import { describe, expect, it } from "vitest";
import type { DimensionId, DimensionScore } from "./dimensions";
import { computeLeadScore, displayScore } from "./composite";
import type { ScoringConfig } from "./weights";
import { defaultScoringConfig, validateWeights } from "./weights";

const config: ScoringConfig = defaultScoringConfig;

const dim = (dimension: DimensionId, value: number | null): DimensionScore => ({
  dimension,
  value,
  reasons: [
    {
      factor: `${dimension}_factor`,
      contribution: value ?? 0,
      detail: "synthetic",
      evidenceId: value === null ? null : `ev-${dimension}`,
    },
  ],
  evidenceIds: value === null ? [] : [`ev-${dimension}`],
});

const allFour = (...values: readonly (number | null)[]): DimensionScore[] =>
  (["icp_fit", "evidence_confidence", "opportunity", "contactability"] as const).map((dimension, index) =>
    dim(dimension, values[index] ?? null),
  );

describe("computeLeadScore", () => {
  it("excludes unknown dimensions from the weighted average", () => {
    const result = computeLeadScore(allFour(80, 40, null, null), config);
    // Known half of the weighting only: (0.35*80 + 0.25*40) / 0.6.
    expect(result.value).toBeCloseTo(63.4, 1);
    expect(result.value).toBeGreaterThan(55);
    expect(result.coverage).toBeCloseTo(0.6, 3);
    expect(result.unknownDimensions).toEqual(["opportunity", "contactability"]);
    expect(result.thresholdMet).toBe(true);
  });

  it("refuses to rank below minCoverage while naming what stayed unknown", () => {
    const result = computeLeadScore(allFour(80, null, null, null), config);
    expect(result.value).toBeNull();
    expect(result.displayValue).toBeNull();
    expect(result.coverage).toBeCloseTo(0.35, 3);
    expect(result.unknownDimensions).toEqual(["evidence_confidence", "opportunity", "contactability"]);
    expect(result.thresholdMet).toBe(null);
    expect(result.reasons.some((reason) => reason.factor === "insufficient_coverage")).toBe(true);
  });

  it("ranks the same thin data once the operator lowers minCoverage", () => {
    const lenient = { ...config, minCoverage: 0.3 };
    const result = computeLeadScore(allFour(80, null, null, null), lenient);
    expect(result.value).toBe(80);
    expect(result.coverage).toBeCloseTo(0.35, 3);
  });

  it("scores a fully evidenced lead on all four dimensions", () => {
    const result = computeLeadScore(allFour(100, 100, 100, 100), config);
    expect(result.value).toBe(100);
    expect(result.displayValue).toBe(100);
    expect(result.coverage).toBe(1);
    expect(result.unknownDimensions).toEqual([]);
  });

  it("keeps a below threshold lead unmet rather than rounding it up", () => {
    const result = computeLeadScore(allFour(20, 20, 20, 20), config);
    expect(result.value).toBeCloseTo(20, 0);
    expect(result.thresholdMet).toBe(false);
  });

  it("treats a completely missing dimension entry the same as an unknown one", () => {
    const result = computeLeadScore([dim("icp_fit", 90), dim("evidence_confidence", 90)], config);
    expect(result.unknownDimensions).toEqual(["opportunity", "contactability"]);
    expect(result.coverage).toBeCloseTo(0.6, 3);
  });

  it("ignores a duplicated dimension result and says so", () => {
    const result = computeLeadScore([...allFour(100, 100, 100, 100), dim("icp_fit", 0)], config);
    expect(result.reasons.some((reason) => reason.factor === "duplicate_dimension_result")).toBe(true);
    expect(result.value).toBe(100);
  });

  it("is deterministic for identical input and for reordered input", () => {
    const dimensions = allFour(81, 63, 47, 92);
    const first = computeLeadScore(dimensions, config);
    const second = computeLeadScore(dimensions, config);
    expect(second).toEqual(first);

    const shuffled = [...dimensions].reverse();
    const reordered = computeLeadScore(shuffled, config);
    expect(reordered.value).toEqual(first.value);
    expect(reordered.displayValue).toEqual(first.displayValue);
    expect(reordered.coverage).toEqual(first.coverage);
    expect(reordered.reasons).toEqual(first.reasons);
    expect(reordered.dimensions.map((entry) => entry.dimension)).toEqual([
      "icp_fit",
      "evidence_confidence",
      "opportunity",
      "contactability",
    ]);
  });

  it("reports composite reasons whose contributions add up to the value", () => {
    const result = computeLeadScore(allFour(77, 55, 33, 11), config);
    const total = result.reasons
      .filter((reason) => reason.factor !== "duplicate_dimension_result")
      .reduce((sum, reason) => sum + reason.contribution, 0);
    expect(result.value).not.toBeNull();
    expect(total).toBeCloseTo(result.value ?? 0, 0);
  });

  it("validates weights, and still bounds the score if a caller skips that step", () => {
    const unnormalised: ScoringConfig = {
      weights: { icp_fit: 0.7, evidence_confidence: 0.5, opportunity: 0.4, contactability: 0.4 },
      threshold: 60,
      minCoverage: 0.5,
    };
    expect(validateWeights(unnormalised).ok).toBe(false);
    const result = computeLeadScore(allFour(100, 100, 100, 100), unnormalised);
    expect(result.value).toBe(100);
    expect(result.coverage).toBe(1);
  });
});

describe("displayScore", () => {
  it("rounds 99.6 up to a full 100 and never past the scale", () => {
    expect(displayScore(99.6)).toBe(100);
    expect(displayScore(99.4)).toBe(99);
    expect(displayScore(100)).toBe(100);
    expect(displayScore(100.4)).toBe(100);
    expect(displayScore(140)).toBe(100);
    expect(displayScore(-3)).toBe(0);
    expect(displayScore(null)).toBe(null);
  });

  it("keeps a composite that rounds to 100 inside the scale", () => {
    const result = computeLeadScore(allFour(99.6, 99.6, 99.6, 99.6), config);
    expect(result.displayValue).toBe(100);
    expect(result.value).not.toBeNull();
    expect(result.value ?? 0).toBeLessThanOrEqual(100);
    expect(result.value ?? 0).toBeGreaterThanOrEqual(99.5);
  });
});
