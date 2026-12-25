import { describe, expect, it } from "vitest";
import { allowedCampaignTransitions, canTransitionCampaign, isTerminalCampaign, maySpend } from "./campaign";

describe("campaign approval gating", () => {
  it("cannot start spending without an approved plan", () => {
    expect(canTransitionCampaign("draft", "running")).toBe(false);
    expect(canTransitionCampaign("awaiting_approval", "running")).toBe(false);
    expect(canTransitionCampaign("approved", "running")).toBe(true);
  });

  it("must be re-approved after exhausting its budget", () => {
    expect(canTransitionCampaign("budget_exhausted", "running")).toBe(false);
    expect(canTransitionCampaign("budget_exhausted", "awaiting_approval")).toBe(true);
  });

  it("cannot be revived after cancellation or completion", () => {
    expect(canTransitionCampaign("cancelled", "running")).toBe(false);
    expect(canTransitionCampaign("completed", "running")).toBe(false);
    expect(isTerminalCampaign("completed")).toBe(true);
    expect(isTerminalCampaign("cancelled")).toBe(true);
    expect(allowedCampaignTransitions("cancelled")).toHaveLength(0);
  });

  it("allows a failed run to be replanned", () => {
    expect(canTransitionCampaign("failed", "awaiting_approval")).toBe(true);
  });
});

describe("maySpend", () => {
  it("permits spend only while running", () => {
    for (const status of ["draft", "awaiting_approval", "approved", "paused", "budget_exhausted", "cancelled", "completed", "failed"] as const) {
      expect(maySpend(status)).toBe(false);
    }
    expect(maySpend("running")).toBe(true);
  });
});
