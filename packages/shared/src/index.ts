export type { DataStatus, Valued } from "./valued";
export {
  asFact,
  confirmed,
  estimated,
  inferred,
  isEvidenced,
  mapValued,
  notFound,
  unknownValue,
} from "./valued";

export type { Err, Ok, Result } from "./result";
export { allResults, err, mapError, mapResult, ok, partitionResults } from "./result";

export type { Clock } from "./clock";
export { daysBetween, fixedClock, isStale, systemClock } from "./clock";

export type { Money } from "./money";
export { addMoney, fromMajor, isWithinBudget, money, totalMoney } from "./money";

export type {
  Brand,
  CampaignId,
  CompanyId,
  ContactId,
  DealId,
  DealStageId,
  EvidenceId,
  JobId,
  LeadId,
  LeadScoreVersionId,
  OrganizationId,
  PipelineId,
  PlanVersionId,
  QueryRunId,
  TenantScope,
  UserId,
  WorkspaceId,
} from "./ids";

export {
  asCampaignId,
  asCompanyId,
  asContactId,
  asDealId,
  asDealStageId,
  asEvidenceId,
  asJobId,
  asLeadId,
  asLeadScoreVersionId,
  asOrganizationId,
  asPipelineId,
  asPlanVersionId,
  asQueryRunId,
  asUserId,
  asWorkspaceId,
} from "./ids";
