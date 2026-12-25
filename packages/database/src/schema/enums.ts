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
