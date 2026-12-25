import { describe, expect, it } from "vitest";
import { allowedLeadTransitions, canTransitionLead, qualificationBlockers } from "./lead";

describe("lead transitions", () => {
  it("will not let a lead be contacted before it was researched", () => {
    expect(canTransitionLead("discovered", "contacted")).toBe(false);
    expect(canTransitionLead("researching", "contacted")).toBe(false);
    expect(canTransitionLead("qualified", "contacted")).toBe(true);
  });

  it("allows qualification from researching or after verification review", () => {
    expect(canTransitionLead("researching", "qualified")).toBe(true);
    expect(canTransitionLead("needs_verification", "qualified")).toBe(true);
  });

  it("treats converted as final and lets a wrong disqualification be reopened", () => {
    expect(allowedLeadTransitions("converted")).toHaveLength(0);
    expect(canTransitionLead("disqualified", "researching")).toBe(true);
  });
});

describe("qualification blockers", () => {
  it("blocks qualification with no contact route", () => {
    const blockers = qualificationBlockers({
      hasContactRoute: false,
      evidenceCount: 9,
      minEvidence: 3,
    });
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.reason).toContain("contact route");
  });

  it("blocks qualification on thin evidence and reports the actual counts", () => {
    const blockers = qualificationBlockers({
      hasContactRoute: true,
      evidenceCount: 1,
      minEvidence: 4,
    });
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.reason).toContain("1");
    expect(blockers[0]?.reason).toContain("4");
  });

  it("passes when both conditions hold", () => {
    expect(
      qualificationBlockers({ hasContactRoute: true, evidenceCount: 4, minEvidence: 4 }),
    ).toHaveLength(0);
  });
});
