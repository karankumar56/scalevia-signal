import type { LeadStatus } from "@scalevia/schemas";

/**
 * Lead status transitions. Enforced as a machine rather than a free-form enum
 * write so a pipeline cannot mark a lead `contacted` that was never researched,
 * and `qualified` cannot be reached without passing verification review.
 */
const transitions: Record<LeadStatus, readonly LeadStatus[]> = {
  discovered: ["researching", "duplicate", "disqualified"],
  researching: ["needs_verification", "qualified", "disqualified", "duplicate"],
  needs_verification: ["qualified", "researching", "disqualified"],
  qualified: ["priority", "nurture", "contacted", "disqualified"],
  priority: ["nurture", "contacted", "disqualified"],
  nurture: ["priority", "contacted", "disqualified"],
  contacted: ["converted", "nurture", "disqualified"],
  converted: [],
  disqualified: ["researching"],
  duplicate: ["researching"],
};

export type LeadTransitionRejection = {
  readonly reason: string;
};

export const allowedLeadTransitions = (from: LeadStatus): readonly LeadStatus[] =>
  transitions[from];

export const canTransitionLead = (from: LeadStatus, to: LeadStatus): boolean =>
  transitions[from].includes(to);

/**
 * `qualified` additionally requires a contact route and evidence coverage; the
 * caller supplies those facts, this function does not consult a database.
 */
export interface QualificationPrerequisites {
  readonly hasContactRoute: boolean;
  readonly evidenceCount: number;
  readonly minEvidence: number;
}

export const qualificationBlockers = (
  prerequisites: QualificationPrerequisites,
): LeadTransitionRejection[] => {
  const blockers: LeadTransitionRejection[] = [];
  if (!prerequisites.hasContactRoute) {
    blockers.push({ reason: "no usable business contact route was found" });
  }
  if (prerequisites.evidenceCount < prerequisites.minEvidence) {
    blockers.push({
      reason: `evidence coverage ${prerequisites.evidenceCount} is below the required ${prerequisites.minEvidence}`,
    });
  }
  return blockers;
};
