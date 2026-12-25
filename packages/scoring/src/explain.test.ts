import { describe, expect, it } from "vitest";
import type { DimensionScore } from "./dimensions";
import { computeLeadScore } from "./composite";
import { defaultScoringConfig } from "./weights";
import { explainScore } from "./explain";

const dimension = (
  dimensionId: DimensionScore["dimension"],
  value: number | null,
  factors: readonly (readonly [string, number, string, string | null])[] = [],
): DimensionScore => ({
  dimension: dimensionId,
  value,
  reasons: factors.map(([factor, contribution, detail, evidenceId]) => ({
    factor,
    contribution,
    detail,
    evidenceId,
  })),
  evidenceIds: value === null ? [] : [`ev-${dimensionId}`],
});

const rich = (): DimensionScore[] => [
  dimension("icp_fit", 90, [
    ["industry_match", 60, 'observed industry matches the target industry "dental clinic"', "ev-industry"],
    ["geography", 30, "located inside the targeted region", "ev-geo"],
    ["company_size", 0, "headcount was not researched, so it is excluded from this score", null],
  ]),
  dimension("evidence_confidence", 70, [
    ["source_kind_diversity", 40, "evidence spans 3 distinct source kinds", "ev-dir"],
    ["contradictions", -12, "1 contradicted field remains unresolved", null],
  ]),
  dimension("opportunity", null, [
    ["observed_signals", 0, "the opportunity stage has not been researched", null],
  ]),
  dimension("contactability", 50, [["best_route_verification", 50, "best route is publicly listed only", "ev-email"]]),
];

describe("explainScore", () => {
  it("names the score, the coverage and the evidence behind each factor", () => {
    const lines = explainScore(computeLeadScore(rich(), defaultScoringConfig));
    expect(lines[0]).toMatch(/^Overall score: \d+ of 100, from \d+% evidenced weighting\.$/);
    expect(lines.some((line) => line.includes("ICP fit: 90 of 100"))).toBe(true);
    expect(lines.some((line) => line.includes("evidence ev-industry"))).toBe(true);
    expect(lines.some((line) => line.includes("contradictions"))).toBe(true);
    expect(lines.some((line) => line.includes("-12 points"))).toBe(true);
  });

  it("phrases an unevidenced dimension as not researched, never as a low score", () => {
    const lines = explainScore(computeLeadScore(rich(), defaultScoringConfig));
    const opportunityLines = lines.filter((line) => line.includes("Opportunity"));
    expect(opportunityLines.length).toBeGreaterThan(0);
    expect(opportunityLines.every((line) => line.includes("not researched"))).toBe(true);
    expect(opportunityLines.some((line) => line.includes("unknown rather than low"))).toBe(true);
  });

  it("says plainly when the data is too thin to rank and lists what is missing", () => {
    const leadScore = computeLeadScore(
      [dimension("icp_fit", 90, [["industry_match", 100, "matched the target industry", "ev-industry"]])],
      defaultScoringConfig,
    );
    const lines = explainScore(leadScore);
    expect(lines[0]).toContain("none produced");
    expect(lines[0]).toContain("35%");
    expect(lines[1]).toContain("Not researched yet: Evidence confidence, Opportunity, Contactability");
    expect(lines.some((line) => line.includes("insufficient_coverage"))).toBe(true);
  });

  it("distinguishes meeting the threshold from missing it", () => {
    const above = explainScore(computeLeadScore(rich(), defaultScoringConfig));
    expect(above.some((line) => line.includes("worth sales time now"))).toBe(true);
    const weak = explainScore(
      computeLeadScore(
        [
          dimension("icp_fit", 10),
          dimension("evidence_confidence", 10),
          dimension("opportunity", 10),
          dimension("contactability", 10),
        ],
        defaultScoringConfig,
      ),
    );
    expect(weak.some((line) => line.includes("does not warrant priority outreach"))).toBe(true);
  });
});
