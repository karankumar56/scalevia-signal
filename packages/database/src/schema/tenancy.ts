import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { timestamptz } from "./common";
import {
  invitationStatusEnum,
  organizationRoleEnum,
  userStatusEnum,
} from "./enums";

export const organization = pgTable("organization", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  closedAt: timestamptz("closed_at"),
}, (table) => [
  uniqueIndex("organization_slug_unique").on(table.slug),
  check("organization_name_not_blank", sql`length(trim(${table.name})) > 0`),
]);

export const workspace = pgTable("workspace", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  locale: text("locale").notNull().default("en"),
  /** The first workspace of an organization; the UI may not delete it. */
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  archivedAt: timestamptz("archived_at"),
}, (table) => [
  uniqueIndex("workspace_slug_within_organization").on(table.organizationId, table.slug),
  index("workspace_organization_idx").on(table.organizationId),
  // Target of the composite tenant key used by every scoped table below. A table-level
  // unique *constraint*, not a unique index: Drizzle emits indexes after foreign keys, and
  // PostgreSQL requires the referenced key to exist when the constraint is created.
  unique("workspace_organization_id_pair").on(table.organizationId, table.id),
  uniqueIndex("workspace_one_default_per_organization")
    .on(table.organizationId)
    .where(sql`${table.isDefault}`),
]);

/**
 * Tenant scope is duplicated on every owned row, and `tenantScopeKey` makes the pair a
 * real foreign key into `workspace (organization_id, id)`. That is what stops a row
 * being filed under a workspace that belongs to a different organization — validating
 * `workspace_id` alone lets the mismatch through, so the design document's promise
 * would be a comment rather than a constraint.
 */
export const tenantColumns = {
  organizationId: uuid("organization_id").notNull(),
  workspaceId: uuid("workspace_id").notNull(),
};

export const tenantScopeKey = (name: string, columns: [AnyPgColumn, AnyPgColumn]) =>
  foreignKey({
    name,
    columns,
    foreignColumns: [workspace.organizationId, workspace.id],
  })
    .onUpdate("cascade")
    .onDelete("restrict");

/**
 * A person, as the application sees them. There is deliberately no password, verifier or
 * provider-token column: `identitySubject` is the opaque identifier the identity provider
 * issues — a GoTrue subject since that decision was made on 2026-12-28, and whatever any
 * other OIDC-compatible provider returns if this is ever re-pointed. Storing credential
 * material here would contradict the specification's rule against inventing password
 * handling; it would also make this the one table worth stealing.
 *
 * `email` is a copy of what the provider asserted at the last sign-in, kept so records can
 * name a person. It is not the key that resolves an account: an address can be released and
 * re-registered by someone else, and treating it as an identity would hand that person the
 * previous owner's companies, leads and history.
 */
export const appUser = pgTable("app_user", {
  id: uuid("id").primaryKey().defaultRandom(),
  identitySubject: text("identity_subject").notNull(),
  email: text("email").notNull(),
  displayName: text("display_name"),
  status: userStatusEnum("status").notNull().default("pending_verification"),
  emailVerifiedAt: timestamptz("email_verified_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  lastSignInAt: timestamptz("last_sign_in_at"),
  deletedAt: timestamptz("deleted_at"),
}, (table) => [
  uniqueIndex("app_user_identity_subject_unique").on(table.identitySubject),
  // Case-insensitive uniqueness without citext, which Supabase does not enable by default.
  uniqueIndex("app_user_email_unique").on(sql`lower(${table.email})`),
]);

export const membership = pgTable("membership", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => appUser.id, { onDelete: "cascade" }),
  role: organizationRoleEnum("role").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  revokedAt: timestamptz("revoked_at"),
}, (table) => [
  uniqueIndex("membership_one_per_user_and_organization").on(table.organizationId, table.userId),
  index("membership_user_idx").on(table.userId),
]);

/**
 * Workspace-level access. Organization roles say what a member may do; this says which
 * workspaces they may do it in, so a manager on one customer account cannot reach
 * another customer's data through an organization-wide grant.
 */
export const workspaceMember = pgTable("workspace_member", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  userId: uuid("user_id").notNull().references(() => appUser.id, { onDelete: "cascade" }),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  revokedAt: timestamptz("revoked_at"),
}, (table) => [
  uniqueIndex("workspace_member_unique").on(table.workspaceId, table.userId),
  index("workspace_member_user_idx").on(table.userId),
  tenantScopeKey("workspace_member_scope_fk", [table.organizationId, table.workspaceId]),
]);

export const invitation = pgTable("invitation", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  email: text("email").notNull(),
  role: organizationRoleEnum("role").notNull(),
  status: invitationStatusEnum("status").notNull().default("pending"),
  invitedByUserId: uuid("invited_by_user_id").references(() => appUser.id, { onDelete: "set null" }),
  /**
   * Only the digest of the invitation token is stored, so a leaked table dump is not a
   * list of usable accept links.
   */
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamptz("expires_at").notNull(),
  acceptedAt: timestamptz("accepted_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("invitation_token_hash_unique").on(table.tokenHash),
  index("invitation_pending_by_email").on(table.organizationId, sql`lower(${table.email})`),
  index("invitation_workspace_idx").on(table.workspaceId),
  tenantScopeKey("invitation_scope_fk", [table.organizationId, table.workspaceId]),
  check("invitation_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
]);

/**
 * Append-only. A revocation, role change or export that cannot be attributed later is
 * not evidence, which is what the specification's server-side protection requirement
 * is for. There is no intended update path.
 */
export const auditEvent = pgTable("audit_event", {
  id: uuid("id").primaryKey().defaultRandom(),
  ...tenantColumns,
  actorUserId: uuid("actor_user_id").references(() => appUser.id, { onDelete: "set null" }),
  /** Names the operation, not free prose: `workspace.member_revoked`. */
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  detail: text("detail"),
  requestId: text("request_id"),
  actorIp: text("actor_ip"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
}, (table) => [
  index("audit_event_scope_time_idx").on(table.workspaceId, table.createdAt),
  index("audit_event_actor_idx").on(table.actorUserId, table.createdAt),
  index("audit_event_target_idx").on(table.targetType, table.targetId),
  tenantScopeKey("audit_event_scope_fk", [table.organizationId, table.workspaceId]),
  check("audit_event_action_not_blank", sql`length(trim(${table.action})) > 0`),
]);

export type OrganizationRow = typeof organization.$inferSelect;
export type WorkspaceRow = typeof workspace.$inferSelect;
export type AppUserRow = typeof appUser.$inferSelect;
export type MembershipRow = typeof membership.$inferSelect;
