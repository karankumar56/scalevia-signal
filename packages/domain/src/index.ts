export {
  allowedLeadTransitions,
  canTransitionLead,
  qualificationBlockers,
  type LeadTransitionRejection,
} from "./lead";

export {
  allowedCampaignTransitions,
  canTransitionCampaign,
  isTerminalCampaign,
  maySpend,
} from "./campaign";

export {
  allowedDealStageKinds,
  canMoveDeal,
  dealIsClosed,
  DEFAULT_PIPELINE_STAGES,
  isClosedDealStage,
} from "./deal";

export {
  domainKey,
  identityMatch,
  normalizeCompanyName,
  twoPartSuffixes,
  type IdentityMatch,
} from "./identity";
