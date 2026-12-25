import { z } from "zod";
import { isoDateTime, researchDepthSchema, slugSchema } from "./enums";

export const geographicTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("worldwide") }),
  z.object({ kind: z.literal("country"), country: z.string().length(2) }),
  z.object({ kind: z.literal("region"), country: z.string().length(2), region: z.string().min(1) }),
  z.object({ kind: z.literal("city"), country: z.string().length(2), city: z.string().min(1) }),
  z.object({
    kind: z.literal("radius"),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    radiusKm: z.number().positive().max(15000),
  }),
  z.object({ kind: z.literal("postal_codes"), country: z.string().length(2), codes: z.array(z.string().min(1)).min(1) }),
]);

export type GeographicTarget = z.infer<typeof geographicTargetSchema>;

export const geographicRuleSchema = z.object({
  mode: z.enum(["include", "exclude"]),
  target: geographicTargetSchema,
});

export type GeographicRule = z.infer<typeof geographicRuleSchema>;

/**
 * An ICP is customer-declared. The adaptive system may propose changes but must
 * never mutate this record silently - versions are stored instead.
 */
export const icpProfileSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  name: z.string().min(1).max(200),
  industries: z.array(slugSchema).default([]),
  customNiches: z.array(z.string().min(1).max(200)).default([]),
  buyerTypes: z.array(slugSchema).default([]),
  companySizeBands: z
    .array(z.object({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative().nullable() }))
    .default([]),
  decisionMakerRoles: z.array(z.string().min(1).max(200)).default([]),
  requiredSignals: z.array(slugSchema).default([]),
  growthSignals: z.array(slugSchema).default([]),
  excludedBusinessTypes: z.array(slugSchema).default([]),
  geography: z.array(geographicRuleSchema).default([]),
  /** Qualification gates applied before a lead reaches the user's list. */
  minIcpFit: z.number().min(0).max(100).default(60),
  minEvidenceConfidence: z.number().min(0).max(100).default(50),
  minContactability: z.number().min(0).max(100).default(0),
  requiredFields: z.array(slugSchema).default([]),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});

export type ICPProfile = z.infer<typeof icpProfileSchema>;

/**
 * Research preferences are hard limits enforced by the workers, not advisory.
 * Cost controls exist because unbounded crawling is both a legal and a billing
 * problem.
 */
export const researchPreferencesSchema = z.object({
  desiredLeadCount: z.number().int().positive().max(5000),
  depth: researchDepthSchema,
  maxPagesPerCompany: z.number().int().positive().max(200),
  maxCampaignPages: z.number().int().positive().max(200000),
  maxCampaignCostMinorUnits: z.number().int().nonnegative(),
  currency: z.string().length(3),
  refreshIntervalDays: z.number().int().positive().nullable(),
  preferredSourceKinds: z.array(slugSchema).default([]),
  exportFormat: z.enum(["csv", "xlsx", "json"]).default("csv"),
});

export type ResearchPreferences = z.infer<typeof researchPreferencesSchema>;
