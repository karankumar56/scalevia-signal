import type { CampaignStatus } from "@scalevia/schemas";

/**
 * A campaign cannot run before its plan and budget are approved, and a cancelled
 * or budget-exhausted campaign cannot resume into spending without an explicit
 * new approval. This is the control that makes "no expensive unbounded research
 * without authorization" a code path rather than a policy document.
 */
const transitions: Record<CampaignStatus, readonly CampaignStatus[]> = {
  draft: ["awaiting_approval", "cancelled"],
  awaiting_approval: ["approved", "draft", "cancelled"],
  approved: ["running", "cancelled"],
  running: ["paused", "completed", "failed", "cancelled", "budget_exhausted"],
  paused: ["running", "cancelled"],
  budget_exhausted: ["awaiting_approval", "completed", "cancelled"],
  completed: [],
  cancelled: [],
  failed: ["awaiting_approval", "cancelled"],
};

export const allowedCampaignTransitions = (from: CampaignStatus): readonly CampaignStatus[] =>
  transitions[from];

export const canTransitionCampaign = (from: CampaignStatus, to: CampaignStatus): boolean =>
  transitions[from].includes(to);

/** Terminals are immutable: no re-queueing a completed or cancelled campaign. */
export const isTerminalCampaign = (status: CampaignStatus): boolean =>
  transitions[status].length === 0;

/** True while workers are still permitted to spend against this campaign. */
export const maySpend = (status: CampaignStatus): boolean => status === "running";
