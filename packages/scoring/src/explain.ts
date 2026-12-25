import type { LeadScore } from "./composite";
import type { DimensionScore, ScoreReason } from "./dimensions";
import { DIMENSION_ORDER, dimensionLabel } from "./dimensions";

/**
 * Plain-language rendering of a score for a user who has never seen the schema.
 * Unknowns are phrased as "not researched" so a gap in the data is never read as
 * a statement about the business.
 */
const formatPoints = (value: number): string =>
  value === 0 ? "0 points" : `${value > 0 ? "+" : ""}${value} points`;

const cite = (reason: ScoreReason): string =>
  reason.evidenceId === null ? "no evidence cited" : `evidence ${reason.evidenceId}`;

const describeDimension = (dimension: DimensionScore): string[] => {
  const label = dimensionLabel(dimension.dimension);
  if (dimension.value === null) {
    return [`${label}: not researched — no usable evidence exists, so this is unknown rather than low`];
  }
  const lines = [
    `${label}: ${Math.round(dimension.value)} of 100, from ${
      dimension.evidenceIds.length === 0 ? "no evidence records" : `${dimension.evidenceIds.length} evidence reference(s)`
    }`,
  ];
  for (const reason of dimension.reasons) {
    lines.push(`  - ${reason.factor}: ${reason.detail} — ${formatPoints(reason.contribution)} (${cite(reason)})`);
  }
  return lines;
};

export const explainScore = (leadScore: LeadScore): string[] => {
  const lines: string[] = [];

  if (leadScore.value === null) {
    const unknownLabels = leadScore.unknownDimensions.map(dimensionLabel);
    lines.push(
      `Overall score: none produced — only ${Math.round(leadScore.coverage * 100)}% of the weighting had supporting evidence, below the required minimum.`,
    );
    lines.push(
      unknownLabels.length === 0
        ? "Not enough weighting was evidenced to rank this lead without overstating it."
        : `Not researched yet: ${unknownLabels.join(", ")}. This is missing information, not a low rating.`,
    );
  } else {
    lines.push(
      `Overall score: ${leadScore.displayValue ?? 0} of 100, from ${Math.round(
        leadScore.coverage * 100,
      )}% evidenced weighting.`,
    );
    lines.push(
      leadScore.thresholdMet === true
        ? `At or above the ${leadScore.threshold} point threshold, so it is worth sales time now.`
        : `Below the ${leadScore.threshold} point threshold, so it does not warrant priority outreach yet.`,
    );
  }

  for (const reason of leadScore.reasons) {
    lines.push(`  - ${reason.factor}: ${reason.detail} — ${formatPoints(reason.contribution)}`);
  }

  for (const dimension of DIMENSION_ORDER) {
    const entry = leadScore.dimensions.find((candidate) => candidate.dimension === dimension);
    if (entry === undefined) continue;
    lines.push(...describeDimension(entry));
  }

  return lines;
};
