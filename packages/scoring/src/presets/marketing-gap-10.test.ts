import { describe, expect, it } from "vitest";
import {
  affordabilityRequiresEvidence,
  classifyMarketingGap10,
  marketingGap10Preset,
  scoreMarketingGap10,
  type MarketingGap10Input,
} from "./marketing-gap-10";

const base: MarketingGap10Input = {
  affordability: 3,
  affordabilityEvidenceId: "ev-financials",
  marketingGap: 3,
  marketingGapEvidenceId: "ev-site",
  demandCapacity: 2,
  demandCapacityEvidenceId: "ev-hiring",
  decisionMakerAccess: 2,
  decisionMakerAccessEvidenceId: "ev-linkedin",
};

const withoutAffordabilityEvidence: MarketingGap10Input = {
  ...base,
  affordability: 2,
  affordabilityEvidenceId: null,
};

describe("affordabilityRequiresEvidence", () => {
  it("rejects a nonzero affordability claim that cites nothing", () => {
    const result = affordabilityRequiresEvidence({
      affordability: 1,
      affordabilityEvidenceId: null,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("affordability_without_evidence");
    expect(result.error.message).toContain("budget");
  });

  it("accepts an evidenced affordability score and a zero or unknown one", () => {
    expect(
      affordabilityRequiresEvidence({ affordability: 3, affordabilityEvidenceId: "ev-financials" }).ok,
    ).toBe(true);
    expect(affordabilityRequiresEvidence({ affordability: 0, affordabilityEvidenceId: null }).ok).toBe(true);
    expect(affordabilityRequiresEvidence({ affordability: "unknown", affordabilityEvidenceId: null }).ok).toBe(true);
  });

  it("refuses the same input through the preset entry point", () => {
    const result = scoreMarketingGap10(withoutAffordabilityEvidence);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.subScore).toBe("affordability");
  });
});

describe("scoreMarketingGap10", () => {
  it("totals a fully evidenced lead at 10 and bands it priority", () => {
    const result = scoreMarketingGap10(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.total).toBe(10);
    expect(result.value.max).toBe(10);
    expect(result.value.partial).toBe(false);
    expect(result.value.classification).toBe("priority");
    expect(result.value.unknownSubScores).toEqual([]);
  });

  it("keeps an unknown sub-score out of the subtotal and flags the total as partial", () => {
    const result = scoreMarketingGap10({
      ...base,
      affordability: 1,
      affordabilityEvidenceId: "ev-financials",
      marketingGap: "unknown",
      marketingGapEvidenceId: null,
      demandCapacity: 1,
      decisionMakerAccess: 1,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.partial).toBe(true);
    expect(result.value.total).toBe(3);
    expect(result.value.unknownSubScores).toEqual(["marketing_gap"]);
    expect(result.value.classificationProvisional).toBe(true);
    const gap = result.value.subScores.find((subScore) => subScore.id === "marketing_gap");
    expect(gap?.value).toBeNull();
    expect(gap?.value).not.toBe(0);
  });

  it("refuses to band a lead whose sub-scores are all unknown", () => {
    const result = scoreMarketingGap10({
      affordability: "unknown",
      affordabilityEvidenceId: null,
      marketingGap: "unknown",
      marketingGapEvidenceId: null,
      demandCapacity: "unknown",
      demandCapacityEvidenceId: null,
      decisionMakerAccess: "unknown",
      decisionMakerAccessEvidenceId: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.classification).toBe("insufficient_evidence");
    expect(result.value.partial).toBe(true);
    expect(result.value.total).toBe(0);
  });

  it("rejects an unknown sub-score that still cites evidence", () => {
    const result = scoreMarketingGap10({ ...base, demandCapacity: "unknown" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("unknown_subscore_with_evidence");
  });

  it("marks a positive sub-score that cites nothing in its detail", () => {
    const result = scoreMarketingGap10({ ...base, decisionMakerAccessEvidenceId: "" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const access = result.value.subScores.find((subScore) => subScore.id === "decision_maker_access");
    expect(access?.evidenceId).toBe("");
    expect(access?.detail).toContain("without a cited evidence reference");
  });
});

describe("classifyMarketingGap10", () => {
  it("bands the section 8 boundaries inclusively at 7 and 5", () => {
    expect(classifyMarketingGap10(10)).toBe("priority");
    expect(classifyMarketingGap10(7)).toBe("priority");
    expect(classifyMarketingGap10(6.99)).toBe("nurture");
    expect(classifyMarketingGap10(6)).toBe("nurture");
    expect(classifyMarketingGap10(5)).toBe("nurture");
    expect(classifyMarketingGap10(4.99)).toBe("low_priority");
    expect(classifyMarketingGap10(0)).toBe("low_priority");
  });
});

describe("marketingGap10Preset", () => {
  it("is opt-in, ten points across four sub-scores", () => {
    expect(marketingGap10Preset.id).toBe("marketing-gap-10");
    expect(marketingGap10Preset.max).toBe(10);
    expect(marketingGap10Preset.subScores.map((subScore) => subScore.max).reduce((a, b) => a + b, 0)).toBe(10);
    expect(marketingGap10Preset.score(base).ok).toBe(true);
  });

  it("carries no tenant name in any identifier or label", () => {
    const serialized = JSON.stringify(marketingGap10Preset).toLowerCase();
    expect(serialized).not.toContain("sfs");
    expect(serialized).not.toContain("innovations");
  });
});
