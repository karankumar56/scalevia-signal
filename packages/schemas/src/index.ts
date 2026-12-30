export {
  campaignStatusSchema,
  confidenceSchema,
  connectorStateSchema,
  dataStatusSchema,
  dealStageKindSchema,
  emailTypeSchema,
  isoDateTime,
  jobStageSchema,
  jobStatusSchema,
  leadStatusSchema,
  organizationRoleSchema,
  researchDepthSchema,
  slugSchema,
  sourceKindSchema,
  verificationStatusSchema,
} from "./enums";

export type {
  CampaignStatus,
  Confidence,
  ConnectorState,
  DataStatus,
  DealStageKind,
  EmailType,
  JobStage,
  JobStatus,
  LeadStatus,
  OrganizationRole,
  ResearchDepth,
  SourceKind,
  VerificationStatus,
} from "./enums";

export { evidencedFieldSchema, evidenceRecordSchema } from "./evidence";
export type { EvidenceRecord } from "./evidence";
export type { Evidenced } from "./evidence";

export {
  businessContactSchema,
  businessEntitySchema,
  businessLocationSchema,
  socialProfileSchema,
} from "./company";
export type {
  BusinessContact,
  BusinessEntity,
  BusinessLocation,
  SocialProfile,
} from "./company";

export {
  geographicRuleSchema,
  geographicTargetSchema,
  icpProfileSchema,
  researchPreferencesSchema,
} from "./targeting";
export type {
  GeographicRule,
  GeographicTarget,
  ICPProfile,
  ResearchPreferences,
} from "./targeting";

export {
  approveCampaignSchema,
  campaignIdSchema,
  campaignListQuerySchema,
  costEstimateSchema,
  researchCampaignSchema,
  researchJobSchema,
  researchPlanSchema,
} from "./campaign";
export type {
  ApproveCampaignInput,
  CampaignListQuery,
  CostEstimate,
  ResearchCampaign,
  ResearchJob,
  ResearchPlan,
} from "./campaign";

export { createManualLeadSchema, leadListQuerySchema } from "./lead";
export type { CreateManualLeadInput, LeadListQuery } from "./lead";
