export { loadDatabaseConfig, type DatabaseConfig } from "./config";
export {
  applyMigrations,
  closeDatabase,
  createDatabase,
  migrationsFolder,
  probeDatabase,
  type Database,
} from "./client";
export { schema } from "./schema/index";
export * from "./schema/enums";
export {
  appUser,
  auditEvent,
  invitation,
  membership,
  organization,
  tenantColumns,
  tenantScopeKey,
  workspace,
  workspaceMember,
} from "./schema/tenancy";
export { evidenceRecord, sameWorkspaceEvidenceKey } from "./schema/evidence";
export { businessContact, businessEntity } from "./schema/company";
export { timestamptz, textArray } from "./schema/common";
export {
  assertTenantScope,
  TENANT_ROLE,
  TenantCommitRefusedError,
  TenantScopeError,
  withTenantSession,
  type AttemptOutcome,
  type TenantSession,
} from "./session";
export {
  classifyDatabaseError,
  DatabaseConstraintError,
  KNOWN_CONSTRAINT_NAMES,
  type ConstraintProblem,
  type ConstraintReason,
} from "./constraint-errors";
export {
  CONTACT_KINDS,
  findCompany,
  findCompanyByDomainKey,
  findCompanyWithDomainEvidence,
  findEvidence,
  listContacts,
  recordCompany,
  recordContact,
  recordEvidence,
  type CompanyRow,
  type ContactClaim,
  type ContactKind,
  type ContactRow,
  type DataStatus,
  type DomainClaim,
  type EvidenceRow,
  type NewCompany,
  type NewEvidence,
  type SourceKind,
} from "./repositories/index";
