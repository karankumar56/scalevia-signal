import {
  approveCampaign,
  findCampaign,
  findPlanVersion,
  listCampaigns,
  listPlanVersions,
  recordAuditEvent,
  withTenantSession,
  type AuditEventRow,
  type CampaignRow,
  type CampaignStatus,
  type Database,
  type PlanVersionRow,
} from "@scalevia/database";
import type { CampaignId } from "@scalevia/shared";
import type { GrantedWorkspace } from "../auth/workspace";
import type { Principal } from "../auth/principal";

/**
 * The campaign half of the tenant session.
 *
 * `leads/leads.service.ts` is the other file in this process allowed to call `withTenantSession`, and the pair
 * is what `docs/architecture.md` claims is auditable: two files and one grep. Every function here takes a
 * `GrantedWorkspace`, which only `WorkspaceGuard` produces, so a caller that wanted a different tenant would
 * have to build that object by hand from a membership row it does not have.
 *
 * Errors are not translated here either. A `DatabaseConstraintError` carries the reason and the field the
 * schema named, a `CampaignNotApprovableError` carries the sequence problem, and the envelope is the one place
 * that decides what a client is told.
 */

/** `| undefined` spelled out because the project compiles with `exactOptionalPropertyTypes`. */
export type CampaignFilter = {
  readonly status?: CampaignStatus | undefined;
};

/** A campaign and the plan versions recorded against it, read inside one tenant session. */
export type CampaignDetail = {
  readonly campaign: CampaignRow;
  readonly plans: readonly PlanVersionRow[];
};

/** The campaigns in the granted workspace, newest first, capped at 100 by the repository. */
export const listGrantedCampaigns = async (
  where: GrantedWorkspace,
  database: Database,
  filter: CampaignFilter,
): Promise<readonly CampaignRow[]> =>
  withTenantSession(database, where.scope, (session) =>
    listCampaigns(session, filter.status === undefined ? {} : { status: filter.status }),
  );

/**
 * One campaign with the plans it can be approved against, or nothing.
 *
 * "Nothing" is the whole contract: another tenant's campaign is invisible to this session because the row-level
 * security policy hides it, so the caller cannot tell a campaign that does not exist from one it may not see —
 * which is the enumeration answer the workspace guard already gives for a workspace id.
 *
 * The plan listing rides along rather than getting its own route because both reads belong to one decision —
 * approve *this* version — and an endpoint that returns the campaign without the versions forces the client to
 * ask twice and then act on two answers that may have come from two different instants. One session, one
 * snapshot, and the version numbers a later approval names are the ones shown here.
 */
export const readGrantedCampaign = async (
  where: GrantedWorkspace,
  database: Database,
  campaignId: CampaignId,
): Promise<CampaignDetail | undefined> =>
  withTenantSession(database, where.scope, async (session) => {
    const campaign = await findCampaign(session, campaignId);
    if (campaign === undefined) return undefined;
    return { campaign, plans: await listPlanVersions(session, campaignId) };
  });

/**
 * What an approval attempt ended as.
 *
 * A missing campaign and a missing plan version are both refusals the caller should hear about as "not found",
 * and they are named apart here so the controller can pick the field to report. The distinction never reaches
 * the response for another tenant's campaign, which arrives here as a miss rather than as a refusal.
 */
export type ApprovalOutcome =
  | { readonly ok: true; readonly campaign: CampaignRow; readonly plan: PlanVersionRow; readonly audit: AuditEventRow }
  | { readonly ok: false; readonly reason: "campaign_missing" | "plan_version_missing" };

/**
 * Approves a campaign's plan and writes the trail row for it, in one transaction.
 *
 * The ordering is the design. The plan is looked up by `(campaign, version)` so a number from a sibling
 * campaign cannot be approved; the approval is a compare-and-set inside the repository, so two people clicking
 * at the same moment produce one approval and one conflict; and the audit row is written *after* it, in the
 * same session, so an approval that failed cannot leave behind a trail entry claiming it happened. Nothing here
 * is a read-then-write on a value the caller supplied: the approver is the verified principal and the instant is
 * this server's clock, because an approval timestamp a client chooses is not evidence of anything.
 *
 * `CampaignNotApprovableError` is left to propagate. Rolling the transaction back is what removes the audit row,
 * so catching it here would be the bug.
 */
export const approveGrantedCampaign = async (
  where: GrantedWorkspace,
  database: Database,
  who: Principal,
  campaignId: CampaignId,
  version: number,
  requestId: string,
): Promise<ApprovalOutcome> =>
  withTenantSession(database, where.scope, async (session) => {
    const campaign = await findCampaign(session, campaignId);
    if (campaign === undefined) return { ok: false, reason: "campaign_missing" };

    const plan = await findPlanVersion(session, campaignId, version);
    if (plan === undefined) return { ok: false, reason: "plan_version_missing" };

    const approved = await approveCampaign(session, {
      campaignId,
      planVersionId: plan.id,
      approvedByUserId: who.userId,
      approvedAt: new Date(),
    });

    // What was agreed, not just that something was agreed: a cost dispute six months later is about the cap and
    // the target, and the campaign row's own copy of those can be edited by a later decision. The numbers are
    // small and they are business data, so they go in the entry rather than a pointer to a row that may change.
    const audit = await recordAuditEvent(session, {
      action: "campaign.approved",
      targetType: "campaign",
      targetId: approved.id,
      detail: JSON.stringify({
        planVersion: plan.version,
        requestedCount: approved.requestedCount,
        budgetCurrency: approved.budgetCurrency,
        budgetCapMinorUnits: approved.budgetCapMinorUnits,
      }),
      requestId,
    });

    return { ok: true, campaign: approved, plan, audit };
  });
