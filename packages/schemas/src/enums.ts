import { z } from "zod";

/** Kept as a refine rather than z.iso.datetime() so the check is version-stable. */
export const isoDateTime = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "expected an ISO-8601 timestamp");

const slug = /^[a-z0-9][a-z0-9-]*$/;
export const slugSchema = z.string().regex(slug, "expected a lowercase slug");

/**
 * A connector's operational state. The UI renders these verbatim: a provider
 * that has never passed a live probe cannot be presented as connected, and
 * `not_yet_integrated` keeps roadmap items honest instead of implying coverage.
 */
export const connectorStateSchema = z.enum([
  "available",
  "connected",
  "active",
  "disabled",
  "requires_credentials",
  "temporarily_unavailable",
  "rate_limited",
  "not_yet_integrated",
  "restricted_by_source_policy",
]);
export type ConnectorState = z.infer<typeof connectorStateSchema>;

export const sourceKindSchema = z.enum([
  "search",
  "crawl",
  "directory",
  "registry",
  "social",
  "enrichment",
  "validation",
  "dataset",
  "fixture",
]);
export type SourceKind = z.infer<typeof sourceKindSchema>;

/** `fixture` exists for tests only; production config must reject it. */
export const researchDepthSchema = z.enum(["quick", "standard", "deep", "comprehensive"]);
export type ResearchDepth = z.infer<typeof researchDepthSchema>;

export const leadStatusSchema = z.enum([
  "discovered",
  "researching",
  "needs_verification",
  "qualified",
  "priority",
  "nurture",
  "disqualified",
  "duplicate",
  "contacted",
  "converted",
]);
export type LeadStatus = z.infer<typeof leadStatusSchema>;

/**
 * What a stage does to a deal's place in the numbers. `open` is everything a pipeline is still working
 * on; `won` and `lost` are the two outcomes the win-rate and pipeline-value reports count, so a board can
 * have many open stages and still have exactly one set of terminals.
 */
export const dealStageKindSchema = z.enum(["open", "won", "lost"]);
export type DealStageKind = z.infer<typeof dealStageKindSchema>;

/**
 * Ordered ladder. `provider_verified` is only reachable through a validation
 * provider response; nothing may jump to it from `syntax_valid`.
 */
export const verificationStatusSchema = z.enum([
  "publicly_listed",
  "syntax_valid",
  "domain_mx_checked",
  "provider_verified",
  "unverified",
  "risky",
  "invalid",
  "unknown",
]);
export type VerificationStatus = z.infer<typeof verificationStatusSchema>;

export const emailTypeSchema = z.enum([
  "general_inquiry",
  "departmental",
  "role_based",
  "individual_business",
  "inferred_pattern",
  "personal",
  "unknown",
]);
export type EmailType = z.infer<typeof emailTypeSchema>;

export const campaignStatusSchema = z.enum([
  "draft",
  "awaiting_approval",
  "approved",
  "running",
  "paused",
  "completed",
  "cancelled",
  "failed",
  "budget_exhausted",
]);
export type CampaignStatus = z.infer<typeof campaignStatusSchema>;

export const jobStageSchema = z.enum([
  "plan",
  "discover",
  "resolve",
  "investigate",
  "verify",
  "qualify",
]);
export type JobStage = z.infer<typeof jobStageSchema>;

export const jobStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const dataStatusSchema = z.enum([
  "confirmed",
  "estimated",
  "inferred",
  "not_found",
  "unknown",
]);
export type DataStatus = z.infer<typeof dataStatusSchema>;

export const organizationRoleSchema = z.enum([
  "owner",
  "administrator",
  "manager",
  "researcher",
  "sales_representative",
  "viewer",
]);
export type OrganizationRole = z.infer<typeof organizationRoleSchema>;

export const confidenceSchema = z.number().min(0).max(1);
export type Confidence = z.infer<typeof confidenceSchema>;
