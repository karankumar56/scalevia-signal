import {
  createLead,
  listLeads,
  withTenantSession,
  type Database,
  type LeadRecord,
  type LeadStatus,
} from "@scalevia/database";
import type { CampaignId, CompanyId } from "@scalevia/shared";
import type { GrantedWorkspace } from "../auth/workspace";
import type { Principal } from "../auth/principal";

/**
 * The leads half of the tenant session.
 *
 * This file and `campaigns/campaigns.service.ts` are the only two in `apps/api` that call `withTenantSession`,
 * which is what makes the claim in `docs/architecture.md` checkable: one grep, two hits, and every tenant-scoped
 * statement in the product has to pass through one of them.
 *
 * Kept as functions rather than an injectable class: there is no state to hold, and a module with exactly two
 * exports is a smaller surface to grep for `withTenantSession` than a service whose methods can be added to
 * without anyone noticing. Both take a `GrantedWorkspace`, which only the guard can produce — so a caller that
 * invented a tenant pair would have to build that object by hand, and the type says which fields came from
 * where.
 *
 * Errors are not translated here. A `DatabaseConstraintError` already carries the reason and the field the
 * schema named, and the envelope is the one place that decides what a client is told.
 */

/**
 * `| undefined` spelled out on each key because the project compiles with `exactOptionalPropertyTypes`, and
 * the controller passes both fields straight from a parsed query where an absent parameter really is undefined.
 */
export type LeadFilter = {
  readonly status?: LeadStatus | undefined;
  readonly campaignId?: CampaignId | undefined;
};

/**
 * The leads in the granted workspace, newest first, capped at 100 by the repository.
 *
 * Nothing in the filter widens the tenant: `campaignId` narrows rows *inside* the scope, and the composite
 * foreign keys mean a campaign from another workspace matches nothing rather than leaking its leads.
 */
export const listGrantedLeads = async (
  where: GrantedWorkspace,
  database: Database,
  filter: LeadFilter,
): Promise<readonly LeadRecord[]> =>
  withTenantSession(database, where.scope, (session) =>
    // Spread rather than `status: filter.status`: the repository's own filter type leaves an absent key
    // genuinely absent, and under `exactOptionalPropertyTypes` handing it `status: undefined` is a different
    // thing from handing it no `status` at all.
    listLeads(session, {
      ...(filter.status === undefined ? {} : { status: filter.status }),
      ...(filter.campaignId === undefined ? {} : { campaignId: filter.campaignId }),
    }),
  );

/**
 * Files one hand-entered lead against a company the workspace already holds.
 *
 * `origin` is fixed to `manual` and the author is the principal. Both choices are the point of this function:
 * a client may not declare its lead "research" (that would claim a campaign did work it never did) and may not
 * name an author (that would let one person's judgement be recorded under somebody else's account). The
 * schema's `lead_non_research_origin_has_author` rule is satisfied here by construction, which is why the
 * response can never carry `manual_lead_author_missing`.
 */
export const addManualLead = async (
  where: GrantedWorkspace,
  database: Database,
  who: Principal,
  input: { readonly entityId: CompanyId },
): Promise<LeadRecord> =>
  withTenantSession(database, where.scope, (session) =>
    createLead(session, {
      entityId: input.entityId,
      origin: "manual",
      addedByUserId: who.userId,
    }),
  );
