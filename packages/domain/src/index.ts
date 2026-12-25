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
  domainKey,
  identityMatch,
  normalizeCompanyName,
  twoPartSuffixes,
  type IdentityMatch,
} from "./identity";
