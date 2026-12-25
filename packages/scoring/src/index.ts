export type { DimensionId, DimensionScore, ScoreReason } from "./dimensions";
export type { ObservedField } from "./dimensions";
export type { ContactChannel, ContactRouteInput, ContactabilityInput } from "./dimensions";
export type { EvidenceConfidenceInput } from "./dimensions";
export type { ExclusionHit, GeographyAssessment, IcpDefinition, IcpFitInput, IcpSizeBand } from "./dimensions";
export type { OpportunityInput, OpportunitySignal } from "./dimensions";
export {
  DIMENSION_ORDER,
  contactability,
  dimensionLabel,
  evidenceConfidence,
  icpFit,
  notFoundField,
  notResearchedField,
  observed,
  observedInference,
  opportunity,
} from "./dimensions";

export type { LeadScore } from "./composite";
export { computeLeadScore, displayScore } from "./composite";

export type { ScoringConfig, WeightRejection, WeightRejectionCode } from "./weights";
export { WEIGHT_SUM_TOLERANCE, defaultScoringConfig, validateWeights } from "./weights";

export type {
  AffordabilityGuardInput,
  AffordabilityScore,
  DecisionMakerAccessScore,
  DemandCapacityScore,
  MarketingGap10Input,
  MarketingGap10Preset,
  MarketingGap10Rejection,
  MarketingGap10RejectionCode,
  MarketingGap10Result,
  MarketingGap10SubScoreId,
  MarketingGap10SubScoreResult,
  MarketingGapClassification,
  MarketingGapScore,
} from "./presets/marketing-gap-10";
export {
  MARKETING_GAP_10_MAX,
  affordabilityRequiresEvidence,
  classifyMarketingGap10,
  marketingGap10Preset,
  scoreMarketingGap10,
} from "./presets/marketing-gap-10";

export { explainScore } from "./explain";
