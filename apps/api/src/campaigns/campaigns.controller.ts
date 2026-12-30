import { Body, Controller, Get, Header, Inject, NotFoundException, Param, Post, Query, Req } from "@nestjs/common";
import { approveCampaignSchema, campaignIdSchema, campaignListQuerySchema } from "@scalevia/schemas";
import type { CampaignRow, Database, PlanVersionRow } from "@scalevia/database";
import { asCampaignId } from "@scalevia/shared";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { CurrentWorkspace, type GrantedWorkspace } from "../auth/workspace";
import { requestIdFrom, type RequestWithId } from "../http/request-context";
import { approveGrantedCampaign, listGrantedCampaigns, readGrantedCampaign } from "./campaigns.service";
import { DATABASE_HANDLE } from "../http/tokens";

/**
 * A campaign as the API publishes it: plain strings for ids, ISO text for every instant.
 *
 * The budget fields stay visible because they are the numbers a user approved and then watches being spent —
 * hiding `budgetCapMinorUnits` from the screen that shows `spentMinorUnits` would make the cap uncheckable.
 * `approvedByUserId` is the account's own id, not an email: this is a workspace listing, and the person reading
 * it already knows who they are.
 */
export type CampaignResponse = {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly requestedCount: number;
  readonly qualifiedCount: number;
  readonly budgetCurrency: string;
  readonly budgetCapMinorUnits: number;
  readonly spentMinorUnits: number;
  readonly approvedAt: string | null;
  readonly approvedByUserId: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly shortfallReason: string | null;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

/**
 * A plan the caller may approve.
 *
 * The estimate is shown in full — low, cap, and the limits it was computed under — because the product's rule is
 * that a user approves a plan knowing what it will cost and what it cannot deliver. `knownLimitations` is here for
 * the same reason `docs/PRODUCT-SPECIFICATION.md` requires it on the approval screen.
 */
export type PlanResponse = {
  readonly id: string;
  readonly version: number;
  readonly summary: string;
  readonly depth: string;
  readonly searchQueries: readonly string[];
  readonly knownLimitations: readonly string[];
  readonly maxCompanies: number;
  readonly maxPages: number;
  readonly maxIterations: number;
  readonly estimatedCurrency: string;
  readonly estimatedLowMinorUnits: number;
  readonly estimatedCapMinorUnits: number;
  readonly approvedAt: string | null;
  readonly approvedByUserId: string | null;
  readonly createdAt: string;
};

export type CampaignListResponse = { readonly campaigns: readonly CampaignResponse[] };
export type CampaignDetailResponse = {
  readonly campaign: CampaignResponse;
  readonly plans: readonly PlanResponse[];
};
export type ApprovalResponse = {
  readonly campaign: CampaignResponse;
  readonly plan: PlanResponse;
  readonly approval: { readonly id: string; readonly action: string; readonly recordedAt: string };
};

const stamp = (value: Date | null): string | null => value?.toISOString() ?? null;

const toCampaign = (campaign: CampaignRow): CampaignResponse => ({
  id: campaign.id,
  name: campaign.name,
  status: campaign.status,
  requestedCount: campaign.requestedCount,
  qualifiedCount: campaign.qualifiedCount,
  budgetCurrency: campaign.budgetCurrency,
  budgetCapMinorUnits: campaign.budgetCapMinorUnits,
  spentMinorUnits: campaign.spentMinorUnits,
  approvedAt: stamp(campaign.approvedAt),
  approvedByUserId: campaign.approvedByUserId,
  startedAt: stamp(campaign.startedAt),
  completedAt: stamp(campaign.completedAt),
  shortfallReason: campaign.shortfallReason,
  archived: campaign.archived,
  createdAt: campaign.createdAt.toISOString(),
  updatedAt: campaign.updatedAt.toISOString(),
});

const toPlan = (plan: PlanVersionRow): PlanResponse => ({
  id: plan.id,
  version: plan.version,
  summary: plan.summary,
  depth: plan.depth,
  searchQueries: plan.searchQueries,
  knownLimitations: plan.knownLimitations,
  maxCompanies: plan.maxCompanies,
  maxPages: plan.maxPages,
  maxIterations: plan.maxIterations,
  estimatedCurrency: plan.estimatedCurrency,
  estimatedLowMinorUnits: plan.estimatedLowMinorUnits,
  estimatedCapMinorUnits: plan.estimatedCapMinorUnits,
  approvedAt: stamp(plan.approvedAt),
  approvedByUserId: plan.approvedByUserId,
  createdAt: plan.createdAt.toISOString(),
});

/**
 * One sentence for both "that is not an id" and "that is not your campaign", for the same reason the workspace
 * guard has one for a workspace: a message that distinguishes them is a way to ask which campaigns exist.
 */
const NO_SUCH_CAMPAIGN = "No campaign in this workspace has that identifier.";

/**
 * Reading a workspace's campaigns, and approving the plan that lets one of them spend.
 *
 * Mounted under `/workspaces/:workspaceId`, so `WorkspaceGuard` decides before any of these handlers runs
 * whether this caller belongs to the named workspace, and — for the approval — whether its role writes and the
 * workspace still takes writes. The campaign id in a path is checked against `campaignIdSchema` before it
 * reaches PostgreSQL, and a failure answers with the same 404 sentence as an id from another tenant: the routes
 * are built so that "does not exist", "is not yours", and "is not an id" cannot be told apart from outside.
 *
 * Everything reads through the same grant the leads routes use, so the role promise is one rule in
 * `auth/workspace.ts` rather than a check repeated per endpoint. `no-store` on all three: a campaign's status
 * changes while the approval screen is open, and a cached listing is how somebody ends up approving twice.
 */
@Controller("workspaces/:workspaceId/campaigns")
export class CampaignsController {
  constructor(@Inject(DATABASE_HANDLE) private readonly database: Database) {}

  @Get()
  @Header("cache-control", "no-store")
  async list(
    @CurrentWorkspace() where: GrantedWorkspace,
    @Query() query: unknown,
  ): Promise<CampaignListResponse> {
    const filter = campaignListQuerySchema.parse(query);
    const campaigns = await listGrantedCampaigns(where, this.database, { status: filter.status });
    return { campaigns: campaigns.map(toCampaign) };
  }

  /**
   * The campaign and its plans, or a 404 that could only ever be this workspace's problem.
   *
   * A malformed id is refused here rather than by the driver, and reported exactly as a foreign one is: the
   * handler is the place that knows the difference between "you typed it wrong" and "not in your workspace",
   * and it deliberately does not tell.
   */
  @Get(":campaignId")
  @Header("cache-control", "no-store")
  async detail(
    @CurrentWorkspace() where: GrantedWorkspace,
    @Param("campaignId") campaignId: string,
  ): Promise<CampaignDetailResponse> {
    const found = campaignIdSchema.safeParse(campaignId);
    if (!found.success) throw new NotFoundException(NO_SUCH_CAMPAIGN);
    const read = await readGrantedCampaign(where, this.database, asCampaignId(found.data));
    if (read === undefined) throw new NotFoundException(NO_SUCH_CAMPAIGN);
    return { campaign: toCampaign(read.campaign), plans: read.plans.map(toPlan) };
  }

  /**
   * Approves plan version `version` of this campaign.
   *
   * 201, not 200: the call creates the record that money was agreed to be spent, and the body returns the
   * trail entry's id so a client can see that the agreement was written down rather than merely accepted.
   * A second approval of the same campaign cannot succeed — the repository's update is conditional — and the
   * envelope turns that into 409 `conflict`, which is what a client that has to re-read and decide does with a
   * collision.
   */
  @Post(":campaignId/approvals")
  @Header("cache-control", "no-store")
  async approve(
    @CurrentWorkspace() where: GrantedWorkspace,
    @CurrentPrincipal() who: Principal,
    @Param("campaignId") campaignId: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ): Promise<ApprovalResponse> {
    const found = campaignIdSchema.safeParse(campaignId);
    if (!found.success) throw new NotFoundException(NO_SUCH_CAMPAIGN);
    const input = approveCampaignSchema.parse(body);

    const outcome = await approveGrantedCampaign(
      where,
      this.database,
      who,
      asCampaignId(found.data),
      input.version,
      requestIdFrom(request),
    );
    if (!outcome.ok) {
      // Both misses are 404, and neither says what was looked for beyond the field the caller controls. The
      // version case names the field because the caller *can* fix it; it never names a version that does exist,
      // which would turn a typo into a way to enumerate a campaign's plans without reading it.
      throw new NotFoundException(
        outcome.reason === "campaign_missing"
          ? NO_SUCH_CAMPAIGN
          : "This campaign has no plan with that version number.",
      );
    }

    return {
      campaign: toCampaign(outcome.campaign),
      plan: toPlan(outcome.plan),
      approval: {
        id: outcome.audit.id,
        action: outcome.audit.action,
        recordedAt: outcome.audit.createdAt.toISOString(),
      },
    };
  }
}
