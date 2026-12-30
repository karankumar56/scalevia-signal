import { z } from "zod";
import {
  campaignStatusSchema,
  connectorStateSchema,
  isoDateTime,
  jobStageSchema,
  jobStatusSchema,
  researchDepthSchema,
  slugSchema,
} from "./enums";
import { icpProfileSchema, researchPreferencesSchema } from "./targeting";

export const costEstimateSchema = z.object({
  currency: z.string().length(3),
  minorUnitsLow: z.number().int().nonnegative(),
  minorUnitsCap: z.number().int().nonnegative(),
  /** Itemised so the user sees what they are approving, not one opaque number. */
  breakdown: z
    .array(
      z.object({
        connectorId: slugSchema,
        state: connectorStateSchema,
        operation: slugSchema,
        estimatedCalls: z.number().int().nonnegative(),
        estimatedMinorUnits: z.number().int().nonnegative(),
        willRun: z.boolean(),
        /** Required when willRun is false: "requires_credentials", "disabled", etc. */
        reason: z.string().nullable(),
      }),
    )
    .min(1),
});

export type CostEstimate = z.infer<typeof costEstimateSchema>;

/**
 * The plan must be approved before spend happens. `sourcesActuallyPlanned`
 * excludes connectors that will not run, so the approval screen cannot overstate
 * coverage.
 */
export const researchPlanSchema = z.object({
  id: z.string().min(1),
  campaignId: z.string().min(1),
  version: z.number().int().positive(),
  summary: z.string().min(1).max(8000),
  searchQueries: z.array(z.string().min(1).max(500)).min(1),
  connectorIds: z.array(slugSchema).min(1),
  depth: researchDepthSchema,
  expectedLimits: z.object({
    maxCompanies: z.number().int().positive(),
    maxPages: z.number().int().positive(),
    maxIterations: z.number().int().positive().max(5),
  }),
  /** Honest disclosure of what the research cannot do for this request. */
  knownLimitations: z.array(z.string().min(1).max(1000)).default([]),
  estimatedCost: costEstimateSchema,
  approvedAt: isoDateTime.nullable(),
  approvedBy: z.string().nullable(),
  createdAt: isoDateTime,
});

export type ResearchPlan = z.infer<typeof researchPlanSchema>;

export const researchCampaignSchema = z.object({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().min(1),
  name: z.string().min(1).max(200),
  icp: icpProfileSchema,
  preferences: researchPreferencesSchema,
  status: campaignStatusSchema,
  /** Counts are persisted from real records so reporting never estimates them. */
  stats: z
    .object({
      candidatesDiscovered: z.number().int().nonnegative().default(0),
      uniqueCompanies: z.number().int().nonnegative().default(0),
      qualified: z.number().int().nonnegative().default(0),
      incomplete: z.number().int().nonnegative().default(0),
      disqualified: z.number().int().nonnegative().default(0),
      duplicatesMerged: z.number().int().nonnegative().default(0),
      pagesCrawled: z.number().int().nonnegative().default(0),
      spentMinorUnits: z.number().int().nonnegative().default(0),
    })
    .default({
      candidatesDiscovered: 0,
      uniqueCompanies: 0,
      qualified: 0,
      incomplete: 0,
      disqualified: 0,
      duplicatesMerged: 0,
      pagesCrawled: 0,
      spentMinorUnits: 0,
    }),
  startedAt: isoDateTime.nullable(),
  completedAt: isoDateTime.nullable(),
  /** Populated when the run fell short of the requested count. Never left blank. */
  shortfallReason: z.string().max(4000).nullable(),
});

export type ResearchCampaign = z.infer<typeof researchCampaignSchema>;

export const researchJobSchema = z.object({
  id: z.string().min(1),
  campaignId: z.string().min(1),
  stage: jobStageSchema,
  status: jobStatusSchema,
  attempt: z.number().int().positive(),
  /** Retry idempotency: a replayed job must not double-charge or duplicate a lead. */
  idempotencyKey: z.string().min(1),
  progress: z
    .object({
      processed: z.number().int().nonnegative(),
      total: z.number().int().nonnegative().nullable(),
      message: z.string().max(500),
    })
    .default({ processed: 0, total: null, message: "" }),
  error: z.string().max(2000).nullable(),
  startedAt: isoDateTime.nullable(),
  finishedAt: isoDateTime.nullable(),
});

export type ResearchJob = z.infer<typeof researchJobSchema>;

/**
 * What a client may ask the API to do with campaigns.
 *
 * The shapes above describe a record this product produces; these describe a request somebody is making of it,
 * which is why these are `.strict()` and those are not. A campaign row carries its status, its spend, its budget
 * cap and who approved it — every one of those is set by the server, so a contract that accepted them would be a
 * contract under which a caller can approve its own budget or mark a run complete.
 */

/**
 * Narrowing a campaign list.
 *
 * `status` is optional because the screen is "my campaigns" rather than "my drafts", and an unknown status is a
 * 422 rather than an empty page: a filter typo that quietly returns nothing reads to a user as "no campaigns" and
 * to a support agent as a broken pipeline.
 */
export const campaignListQuerySchema = z
  .object({
    status: campaignStatusSchema.optional(),
  })
  .strict();
export type CampaignListQuery = z.infer<typeof campaignListQuerySchema>;

/**
 * Approving the plan a campaign is waiting on.
 *
 * The body names a **version number**, not a plan id, and that is the security property of this shape. The route
 * already carries the campaign, so the lookup is `(campaign_id, version)`: a number nobody recorded for *this*
 * campaign answers "no such plan version". A `planVersionId` would have to be checked against the campaign before
 * it was used, and a check that has to be remembered is a check that eventually gets missed — a plan belonging
 * to a sibling campaign is a perfectly valid uuid inside the same workspace, and approving it would look like a
 * success.
 *
 * There is no budget field here. A campaign's cap is the number it was opened with; approving a plan confirms it,
 * it does not raise it. Raising a cap is a separate decision with its own trail, which is why the repository has
 * no "approve and change the budget" statement to reach for.
 */
export const approveCampaignSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();
export type ApproveCampaignInput = z.infer<typeof approveCampaignSchema>;

/**
 * A campaign id from a path segment.
 *
 * Checked before the driver, for the same reason the workspace guard checks its own: a value that is not a uuid
 * cannot match a row, and letting PostgreSQL answer `invalid input syntax for type uuid` turns a typo in a deep
 * link into a 500 and a logged query failure. The route reports a failure with the same 404 it uses for a
 * campaign that does not exist.
 */
export const campaignIdSchema = z.uuid();
