/**
 * Ids stay opaque so a caller cannot pass a raw string where a company id is
 * expected, or confuse a workspace id with an organization id across tenants.
 */
export type Brand<T, B extends string> = T & { readonly __brand: B };

export type OrganizationId = Brand<string, "OrganizationId">;
export type WorkspaceId = Brand<string, "WorkspaceId">;
export type UserId = Brand<string, "UserId">;
export type CampaignId = Brand<string, "CampaignId">;
export type JobId = Brand<string, "JobId">;
export type PlanVersionId = Brand<string, "PlanVersionId">;
export type QueryRunId = Brand<string, "QueryRunId">;
export type CompanyId = Brand<string, "CompanyId">;
export type ContactId = Brand<string, "ContactId">;
export type LeadId = Brand<string, "LeadId">;
export type LeadScoreVersionId = Brand<string, "LeadScoreVersionId">;
export type PipelineId = Brand<string, "PipelineId">;
export type DealStageId = Brand<string, "DealStageId">;
export type DealId = Brand<string, "DealId">;
export type EvidenceId = Brand<string, "EvidenceId">;

const UUID_OR_OPAQUE = /^[A-Za-z0-9_-]{8,128}$/;

const parse = <T>(label: string, raw: string): T => {
  if (!UUID_OR_OPAQUE.test(raw)) {
    throw new Error(`${label} rejected: ${JSON.stringify(raw)}`);
  }
  return raw as T;
};

export const asOrganizationId = (raw: string): OrganizationId => parse("OrganizationId", raw);
export const asWorkspaceId = (raw: string): WorkspaceId => parse("WorkspaceId", raw);
export const asUserId = (raw: string): UserId => parse("UserId", raw);
export const asCampaignId = (raw: string): CampaignId => parse("CampaignId", raw);
export const asJobId = (raw: string): JobId => parse("JobId", raw);
export const asPlanVersionId = (raw: string): PlanVersionId => parse("PlanVersionId", raw);
export const asQueryRunId = (raw: string): QueryRunId => parse("QueryRunId", raw);
export const asCompanyId = (raw: string): CompanyId => parse("CompanyId", raw);
export const asContactId = (raw: string): ContactId => parse("ContactId", raw);
export const asLeadId = (raw: string): LeadId => parse("LeadId", raw);
export const asLeadScoreVersionId = (raw: string): LeadScoreVersionId =>
  parse("LeadScoreVersionId", raw);
export const asPipelineId = (raw: string): PipelineId => parse("PipelineId", raw);
export const asDealStageId = (raw: string): DealStageId => parse("DealStageId", raw);
export const asDealId = (raw: string): DealId => parse("DealId", raw);
export const asEvidenceId = (raw: string): EvidenceId => parse("EvidenceId", raw);

/** Tenant scope threaded through every repository call; never inferred from a session alone. */
export interface TenantScope {
  readonly organizationId: OrganizationId;
  readonly workspaceId: WorkspaceId;
  /**
   * The verified person behind the request, when there is one. Both tenant ids are PostgreSQL `uuid`
   * columns, so this is a UUID rather than any opaque id a provider might hand out: an `app_user.id` is
   * minted here, and a claim that cannot be cast is a claim that silently matches no row.
   *
   * A queued job has no user, so the field is absent rather than a placeholder: the identity-keyed
   * row-level-security policies are false without it, which is the fail-closed direction. When present it
   * comes from a token the identity layer verified — never from an id a caller supplied, because a scope
   * whose actor is chosen by the actor is not a scope.
   */
  readonly userId?: UserId | undefined;
}
