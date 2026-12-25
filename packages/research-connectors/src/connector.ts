import { z } from "zod";
import {
  confidenceSchema,
  connectorStateSchema,
  isoDateTime,
  slugSchema,
  sourceKindSchema,
} from "@scalevia/schemas";

/**
 * What a connector declares about itself. `docs/PRODUCT-SPECIFICATION.md` §5.1
 * requires this to be explicit so the UI can never imply coverage the provider
 * does not actually offer.
 */
export const connectorDescriptorSchema = z.object({
  id: slugSchema,
  provider: z.string().min(1),
  kind: sourceKindSchema,
  /** Operation names this connector really implements, e.g. "web_search". */
  operations: z.array(slugSchema).min(1),
  /** ISO-3166 alpha-2 codes, or ["*"] when genuinely worldwide. */
  countries: z.array(z.string().length(2)).or(z.literal(["*"])),
  /** Null when the provider has not published a limit - unknown is not unlimited. */
  rateLimitPerMinute: z.number().int().positive().nullable(),
  dailyQuota: z.number().int().positive().nullable(),
  maxConcurrency: z.number().int().positive().default(1),
  /** Estimated cost in minor units per operation. */
  costEstimate: z.record(slugSchema, z.number().nonnegative()).default({}),
  /** Field names the provider can return; anything absent stays unknown. */
  availableFields: z.array(slugSchema).default([]),
  /** Identifier of the SourcePolicy enforcing this provider's terms. */
  policyId: slugSchema,
  state: connectorStateSchema,
  lastProbedAt: isoDateTime.nullable(),
  lastError: z.string().nullable(),
});

export type ConnectorDescriptor = z.infer<typeof connectorDescriptorSchema>;

/** Result of an actual `probe()`. Reported from a live call, never assumed. */
export const healthReportSchema = z.object({
  connectorId: slugSchema,
  reachable: z.boolean(),
  authenticated: z.boolean(),
  latencyMs: z.number().nonnegative().nullable(),
  /** Which of the connector's operations the probe exercised. */
  operationsVerified: z.array(slugSchema).default([]),
  message: z.string(),
  probedAt: isoDateTime,
});

export type HealthReport = z.infer<typeof healthReportSchema>;

export const normalizedQuerySchema = z.object({
  text: z.string().min(1),
  country: z.string().length(2).nullable(),
  language: z.string().min(2).max(8).nullable(),
  /** Bounded by the campaign plan; a connector must not exceed it on its own. */
  limit: z.number().int().positive().max(200),
  variant: slugSchema.nullable(),
});

export type NormalizedQuery = z.infer<typeof normalizedQuerySchema>;

/**
 * One candidate company as returned by a connector, before identity resolution.
 * Absent information is absent, never guessed.
 */
export const candidateCompanySchema = z.object({
  name: z.string().min(1),
  websiteUrl: z.url().nullable(),
  country: z.string().length(2).nullable(),
  region: z.string().nullable(),
  city: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  description: z.string().max(2000).nullable(),
  /** Where this candidate came from, so resolution can keep provenance. */
  sourceUrl: z.url(),
  sourceKind: sourceKindSchema,
  observedAt: isoDateTime,
  confidence: confidenceSchema,
});

export type CandidateCompany = z.infer<typeof candidateCompanySchema>;

export const normalizedResultSchema = z.object({
  connectorId: slugSchema,
  operation: slugSchema,
  query: normalizedQuerySchema,
  candidates: z.array(candidateCompanySchema),
  /** Actual usage, not an estimate: this is what the campaign was billed for. */
  unitsConsumed: z.number().nonnegative(),
  /** Result-set truncation reported rather than hidden from the user. */
  truncated: z.boolean(),
  completedAt: isoDateTime,
});

export type NormalizedResult = z.infer<typeof normalizedResultSchema>;
