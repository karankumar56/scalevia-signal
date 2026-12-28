import { describe, expect, it } from "vitest";
import {
  campaignStatusSchema,
  dataStatusSchema,
  dealStageKindSchema,
  jobStageSchema,
  jobStatusSchema,
  leadStatusSchema,
  organizationRoleSchema,
  researchDepthSchema,
  sourceKindSchema,
} from "@scalevia/schemas";
import { DIMENSION_ORDER } from "@scalevia/scoring";
import {
  campaignStatusEnum,
  crmStageKindEnum,
  dataStatusEnum,
  jobStageEnum,
  jobStatusEnum,
  leadOriginEnum,
  leadStatusEnum,
  organizationRoleEnum,
  researchDepthEnum,
  scoreDimensionEnum,
  sourceKindEnum,
} from "./enums";

/**
 * The column types and the wire contracts are two lists of the same words, written at different times.
 *
 * Every one of them is a "mirrors `xSchema`" claim made in a comment above the declaration, and a drift is
 * silent in both directions: a value the enum lacks makes a valid API request fail as a database refusal, and a
 * value the schema lacks makes a stored row unrepresentable in a response. Order matters too for
 * `score_dimension`, because `repositories/leads.ts` reads the four rows back in declaration order.
 *
 * `user_status` and `invitation_status` are deliberately absent: they exist only in the database, and the
 * identity layer has no contract for them yet.
 */
const mirrors = [
  ["organization_role", organizationRoleEnum, organizationRoleSchema],
  ["data_status", dataStatusEnum, dataStatusSchema],
  ["source_kind", sourceKindEnum, sourceKindSchema],
  ["research_depth", researchDepthEnum, researchDepthSchema],
  ["campaign_status", campaignStatusEnum, campaignStatusSchema],
  ["job_stage", jobStageEnum, jobStageSchema],
  ["job_status", jobStatusEnum, jobStatusSchema],
  ["lead_status", leadStatusEnum, leadStatusSchema],
  // The one enum whose value changes what a report means: `open` keeps a deal inside the pipeline total,
  // `won` and `lost` end it. A fifth value would be silently neither.
  ["crm_stage_kind", crmStageKindEnum, dealStageKindSchema],
] as const;

describe("the column enums and the wire schemas", () => {
  for (const [name, column, contract] of mirrors) {
    it(`${name} accepts exactly what the contract accepts`, () => {
      expect([...column.enumValues]).toEqual([...contract.options]);
    });
  }

  it("scores the four dimensions scoring actually computes, in its order", () => {
    expect([...scoreDimensionEnum.enumValues]).toEqual([...DIMENSION_ORDER]);
  });

  it("keeps every lead origin traceable to something", () => {
    // Not mirrored by a schema, so the rule asserted here is the one the table depends on: there is no
    // origin that means "we do not know where this came from".
    expect([...leadOriginEnum.enumValues]).toEqual(["research", "manual", "import"]);
  });
});
