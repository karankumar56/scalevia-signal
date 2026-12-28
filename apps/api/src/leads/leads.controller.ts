import { Body, Controller, Get, Header, Inject, Post, Query } from "@nestjs/common";
import { createManualLeadSchema, leadListQuerySchema } from "@scalevia/schemas";
import type { Database, LeadRecord } from "@scalevia/database";
import { asCampaignId, asCompanyId } from "@scalevia/shared";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { CurrentWorkspace, type GrantedWorkspace } from "../auth/workspace";
import { addManualLead, listGrantedLeads } from "./leads.service";
import { DATABASE_HANDLE } from "../http/tokens";

/**
 * One lead as the API publishes it.
 *
 * Every id is a plain string and every timestamp is ISO text: a branded `LeadId` has no meaning past this
 * boundary, and a `Date` serialises to a form with an explicit offset rather than whatever `JSON.stringify`
 * decides. The nullability is kept because it carries product meaning — `campaignId: null` is the difference
 * between a hand-entered lead and one a campaign produced.
 */
export type LeadResponse = {
  readonly id: string;
  readonly entityId: string;
  readonly campaignId: string | null;
  readonly createdByJobId: string | null;
  readonly origin: string;
  readonly status: string;
  readonly addedByUserId: string | null;
  readonly scoreVersionId: string | null;
  readonly duplicateOfLeadId: string | null;
  readonly decidedByUserId: string | null;
  readonly decisionReason: string | null;
  readonly decidedAt: string | null;
  readonly firstContactedAt: string | null;
  readonly convertedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type LeadListResponse = { readonly leads: readonly LeadResponse[] };

const stamp = (value: Date | null): string | null => value?.toISOString() ?? null;

const toResponse = (lead: LeadRecord): LeadResponse => ({
  id: lead.id,
  entityId: lead.entityId,
  campaignId: lead.campaignId,
  createdByJobId: lead.createdByJobId,
  origin: lead.origin,
  status: lead.status,
  addedByUserId: lead.addedByUserId,
  scoreVersionId: lead.scoreVersionId,
  duplicateOfLeadId: lead.duplicateOfLeadId,
  decidedByUserId: lead.decidedByUserId,
  decisionReason: lead.decisionReason,
  decidedAt: stamp(lead.decidedAt),
  firstContactedAt: stamp(lead.firstContactedAt),
  convertedAt: stamp(lead.convertedAt),
  createdAt: lead.createdAt.toISOString(),
  updatedAt: lead.updatedAt.toISOString(),
});

/**
 * The first business routes in the product.
 *
 * Both are mounted under `/workspaces/:workspaceId`, which is what makes them safe to write: that path segment
 * is the only tenant input anywhere in the request, `WorkspaceGuard` turns it into a grant or refuses the call,
 * and the scope the repository receives is built from the columns of the row behind that grant. A client cannot
 * file a lead in a workspace it was not added to, and cannot read one out of a workspace a link pointed it at.
 *
 * Two things are *not* decided here, both deliberately rather than by omission. An account in
 * `pending_verification` or `deletion_requested` may use these routes: `SessionGuard` refuses suspended and
 * deleted accounts and lets those two through on purpose, so the screens that finish verification and cancel a
 * deletion stay reachable — and nothing here asks `who.status` yet. And an archived workspace stays writable,
 * because no policy and no check treats `workspace.archived_at` as a rule; it is a display column. Both are
 * recorded in docs/security.md.
 */
@Controller("workspaces/:workspaceId/leads")
export class LeadsController {
  constructor(@Inject(DATABASE_HANDLE) private readonly database: Database) {}

  @Get()
  @Header("cache-control", "no-store")
  async list(
    @CurrentWorkspace() where: GrantedWorkspace,
    @Query() query: unknown,
  ): Promise<LeadListResponse> {
    const filter = leadListQuerySchema.parse(query);
    const leads = await listGrantedLeads(where, this.database, {
      status: filter.status,
      // `z.uuid()` infers `string`, and the repository wants the branded id. The parse already proved the
      // shape, so this is a label rather than a check — which is why it happens here and not deeper.
      campaignId: filter.campaignId === undefined ? undefined : asCampaignId(filter.campaignId),
    });
    return { leads: leads.map(toResponse) };
  }

  /**
   * 201 with the stored row, not 204 and not an id alone.
   *
   * The row comes back because the database decided several of its fields — status default, timestamps, the
   * tenant pair it was filed under — and a client that has to re-read what it just wrote will re-read it with
   * a stale cache. `no-store` is on the write for the same reason it is on the read.
   */
  @Post()
  @Header("cache-control", "no-store")
  async add(
    @CurrentWorkspace() where: GrantedWorkspace,
    @CurrentPrincipal() who: Principal,
    @Body() body: unknown,
  ): Promise<LeadResponse> {
    const input = createManualLeadSchema.parse(body);
    const created = await addManualLead(where, this.database, who, {
      entityId: asCompanyId(input.entityId),
    });
    return toResponse(created);
  }
}
