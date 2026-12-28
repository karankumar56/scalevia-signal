import { pgEnum } from "drizzle-orm/pg-core";

/** Mirrors `organizationRoleSchema` in `@scalevia/schemas`; the enum is asserted equal in tests. */
export const organizationRoleEnum = pgEnum("organization_role", [
  "owner",
  "administrator",
  "manager",
  "researcher",
  "sales_representative",
  "viewer",
]);

/** Mirrors `dataStatusSchema`. Unknown is always explicit, never a silent null. */
export const dataStatusEnum = pgEnum("data_status", [
  "confirmed",
  "estimated",
  "inferred",
  "not_found",
  "unknown",
]);

/** Mirrors `sourceKindSchema`. `fixture` is for tests; production writes are rejected by policy. */
export const sourceKindEnum = pgEnum("source_kind", [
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

export const userStatusEnum = pgEnum("user_status", [
  "pending_verification",
  "active",
  "suspended",
  "deletion_requested",
  "deleted",
]);

export const invitationStatusEnum = pgEnum("invitation_status", [
  "pending",
  "accepted",
  "revoked",
  "expired",
]);

/** Mirrors `campaignStatusSchema`. `awaiting_approval` and `budget_exhausted` exist so approval is a state, not a vibe. */
export const campaignStatusEnum = pgEnum("campaign_status", [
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

/** Mirrors `jobStageSchema` — the six resumable phases in architecture.md. */
export const jobStageEnum = pgEnum("job_stage", [
  "plan",
  "discover",
  "resolve",
  "investigate",
  "verify",
  "qualify",
]);

/** Mirrors `jobStatusSchema`. `partial` is separate from `failed` because a short run still cost calls. */
export const jobStatusEnum = pgEnum("job_status", [
  "queued",
  "running",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
]);

/** Mirrors `researchDepthSchema`; the depth chosen is what the approved estimate was for. */
export const researchDepthEnum = pgEnum("research_depth", [
  "quick",
  "standard",
  "deep",
  "comprehensive",
]);

/**
 * What actually happened when a query was sent somewhere.
 *
 * There is deliberately no `planned` value: a row here exists only after an attempt, and the
 * absence of a row is how "this source was never searched" is recorded. A state that looks like
 * a search but was not one is the exact failure specification §"never claim coverage" forbids.
 */
export const queryRunStatusEnum = pgEnum("query_run_status", [
  "executed",
  "refused",
  "failed",
]);
