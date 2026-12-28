import type { DealStageKind } from "@scalevia/schemas";

/**
 * The stage list a workspace starts with, from specification §11.
 *
 * It is a constant rather than a seeded table because each workspace owns its own pipeline and may rename
 * or delete stages: writing rows into every new workspace would put fifteen stages in front of someone who
 * wants a two-stage board, and deleting seeded rows is worse than never creating them. The API passes this
 * list to `createPipeline` when the user accepts the standard board.
 *
 * Every name in §11 appears exactly once. The *order* is this file's choice, not the specification's — it
 * lists the stages, it does not number them — and the order becomes each new stage's `position`, so the two
 * terminal stages sit where a board reader expects to find them instead of mid-pipeline.
 *
 * `Nurture` is open and `Disqualified` is lost, which is the judgement worth reading twice. A nurture deal
 * is parked, not finished, so it belongs in the pipeline total; a disqualified one is finished without a
 * win, and leaving it open would keep dead opportunities inside "sales pipeline value" forever — the
 * inflated metric §11 exists to avoid. Being a `lost` stage, it also inherits the rule that a closed
 * opportunity says why.
 */
export const DEFAULT_PIPELINE_STAGES: readonly {
  readonly name: string;
  readonly kind: DealStageKind;
}[] = [
  { name: "Discovered", kind: "open" },
  { name: "Researching", kind: "open" },
  { name: "Qualified", kind: "open" },
  { name: "Priority", kind: "open" },
  { name: "Ready for contact", kind: "open" },
  { name: "Outreach drafted", kind: "open" },
  { name: "Contacted", kind: "open" },
  { name: "Replied", kind: "open" },
  { name: "Interested", kind: "open" },
  { name: "Meeting booked", kind: "open" },
  { name: "Proposal sent", kind: "open" },
  { name: "Negotiation", kind: "open" },
  { name: "Nurture", kind: "open" },
  { name: "Disqualified", kind: "lost" },
  { name: "Won", kind: "won" },
  { name: "Lost", kind: "lost" },
];

/** A stage that takes the deal off the open board, so its outcome is counted in the reports. */
export const isClosedDealStage = (kind: DealStageKind): boolean => kind !== "open";

/**
 * Where a deal may go, given the kind of stage it is standing in.
 *
 * Closing is final. A deal already counted as won or lost in someone's revenue figure cannot be moved back
 * to an open stage by editing it, because the correction itself would have to be an event and the event
 * tables (`activity`, `field_history`) are Phase 4. Until they exist, the honest rule is the one that
 * refuses the silent rewrite rather than the one that performs it and loses the trail.
 */
export const allowedDealStageKinds = (from: DealStageKind): readonly DealStageKind[] =>
  from === "open" ? ["open", "won", "lost"] : [];

export const canMoveDeal = (from: DealStageKind, to: DealStageKind): boolean =>
  allowedDealStageKinds(from).includes(to);

/**
 * Whether a stored deal still counts toward the open pipeline, read from its stamps rather than from its
 * stage. The two are kept in agreement by `repositories/crm.ts`, but the stamps are what the reports
 * aggregate, so they are what a move consults.
 */
export const dealIsClosed = (deal: {
  readonly wonAt: Date | null;
  readonly lostAt: Date | null;
}): boolean => deal.wonAt !== null || deal.lostAt !== null;
