export * from "./enums";
export * from "./common";
export * from "./tenancy";
export * from "./evidence";
export * from "./company";
export * from "./campaign";
export * from "./job";
export * from "./lead";
export * from "./crm";

import { businessContact, businessEntity } from "./company";
import { researchCampaign, researchPlanVersion } from "./campaign";
import { crmDeal, crmPipeline, crmStage } from "./crm";
import { evidenceRecord } from "./evidence";
import { researchJob, sourceQueryRun } from "./job";
import { lead, leadScoreDimension, leadScoreReason, leadScoreVersion } from "./lead";
import {
  appUser,
  auditEvent,
  invitation,
  membership,
  organization,
  workspace,
  workspaceMember,
} from "./tenancy";

/** Everything `drizzle-kit` and the migration tests iterate over. */
export const schema = {
  organization,
  workspace,
  appUser,
  membership,
  workspaceMember,
  invitation,
  auditEvent,
  evidenceRecord,
  businessEntity,
  businessContact,
  researchCampaign,
  researchPlanVersion,
  researchJob,
  sourceQueryRun,
  lead,
  leadScoreVersion,
  leadScoreDimension,
  leadScoreReason,
  crmPipeline,
  crmStage,
  crmDeal,
};
