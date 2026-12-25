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
