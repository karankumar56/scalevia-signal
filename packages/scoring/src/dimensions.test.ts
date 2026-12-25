import { describe, expect, it } from "vitest";
import type { EvidenceRecord } from "@scalevia/schemas";
import { fixedClock } from "@scalevia/shared";
import {
  contactability,
  evidenceConfidence,
  icpFit,
  notFoundField,
  notResearchedField,
  observed,
  observedInference,
  opportunity,
} from "./dimensions";
import type { ContactRouteInput, IcpFitInput, ObservedField, OpportunitySignal } from "./dimensions";

const clock = fixedClock("2026-12-25T00:00:00.000Z");

const record = (overrides: Partial<EvidenceRecord> & { id: string }): EvidenceRecord => ({
  url: "https://source.example/page",
  sourceName: "Source Example",
  sourceKind: "directory",
  retrievedAt: "2026-12-20T00:00:00.000Z",
  publishedAt: null,
  excerpt: "verbatim supporting text",
  fieldName: "official_website",
  dataStatus: "confirmed",
  confidence: 0.9,
  restrictions: [],
  ...overrides,
});

const tenFromOneSource: EvidenceRecord[] = Array.from({ length: 10 }, (_unused, index) =>
  record({ id: `ev-crawl-${index}`, sourceName: "acme.example", sourceKind: "crawl" }),
);

const fourAcrossThreeKinds: EvidenceRecord[] = [
  record({ id: "ev-crawl", sourceName: "acme.example", sourceKind: "crawl" }),
  record({ id: "ev-dir", sourceName: "Directories Ltd", sourceKind: "directory" }),
  record({ id: "ev-val", sourceName: "Verify Co", sourceKind: "validation" }),
  record({ id: "ev-crawl-2", sourceName: "acme.example/blog", sourceKind: "crawl" }),
];

const emptyIcp: IcpFitInput["icp"] = {
  industries: [],
  customNiches: [],
  companySizeBands: [],
  excludedBusinessTypes: [],
};

const unresearchedCompany: IcpFitInput["company"] = {
  industry: notResearchedField<string>(),
  subIndustry: notResearchedField<string>(),
  services: notResearchedField<readonly string[]>(),
  nicheTerms: notResearchedField<readonly string[]>(),
  headcount: notResearchedField<number>(),
  geography: { outcome: "not_researched", detail: "the company location was not researched", evidenceId: null },
  exclusionHits: [],
};

describe("icpFit", () => {
  it("collapses to exactly zero on an exclusion hit instead of only docking points", () => {
    const score = icpFit({
      icp: { ...emptyIcp, industries: ["dental-clinic"], excludedBusinessTypes: ["charity"] },
      company: {
        ...unresearchedCompany,
        industry: observed("dental clinic", "ev-industry"),
        geography: { outcome: "in_range", detail: "located in the target city", evidenceId: "ev-geo" },
        exclusionHits: [
          { term: "charity", evidenceId: "ev-charity", detail: "the site states it is a registered charity" },
        ],
      },
    });
    expect(score.value).toBe(0);
    expect(score.dimension).toBe("icp_fit");
    const exclusion = score.reasons.find((reason) => reason.factor === "excluded_business_type");
    expect(exclusion?.detail).toContain("charity");
    expect(exclusion?.evidenceId).toBe("ev-charity");
    expect(score.evidenceIds).toContain("ev-charity");
    // The veto is explicit, not an arithmetic accident a later weight change could undo.
    expect(score.reasons.some((reason) => reason.factor === "exclusion_rule")).toBe(true);
  });

  it("reports unknown when nothing about the company was researched", () => {
    const score = icpFit({
      icp: { ...emptyIcp, industries: ["dental-clinic"], companySizeBands: [{ min: 10, max: 50 }] },
      company: unresearchedCompany,
    });
    expect(score.value).toBeNull();
    expect(score.value).not.toBe(0);
    expect(score.reasons.every((reason) => reason.contribution === 0)).toBe(true);
    expect(score.reasons.some((reason) => reason.detail.includes("not researched"))).toBe(true);
  });

  it("reaches 100 when every researched factor matches", () => {
    const score = icpFit({
      icp: { ...emptyIcp, industries: ["dental-clinic"], companySizeBands: [{ min: 10, max: 50 }] },
      company: {
        ...unresearchedCompany,
        industry: observed("dental clinic", "ev-industry"),
        headcount: observedInference(25, "ev-headcount"),
        geography: { outcome: "in_range", detail: "inside the targeted region", evidenceId: "ev-geo" },
      },
    });
    expect(score.value).toBe(100);
    expect(score.evidenceIds).toEqual(["ev-industry", "ev-geo", "ev-headcount"]);
  });

  it("treats a researched absence as zero for that factor, not as missing data", () => {
    const score = icpFit({
      icp: { ...emptyIcp, industries: ["dental-clinic"], companySizeBands: [{ min: 10, max: 50 }] },
      company: {
        ...unresearchedCompany,
        industry: observed("dental clinic", "ev-industry"),
        headcount: notFoundField<number>(),
        geography: { outcome: "out_of_range", detail: "outside every targeted country", evidenceId: "ev-geo" },
      },
    });
    // industry 45 of 85 assessable weight, geography and size researched and missed.
    expect(score.value).toBeCloseTo(52.9, 1);
    expect(score.reasons.find((reason) => reason.factor === "company_size")).toBeDefined();
  });

  it("never lets a contribution total drift away from the reported value", () => {
    const score = icpFit({
      icp: { ...emptyIcp, industries: ["dental-clinic"], customNiches: ["ortho"] },
      company: {
        ...unresearchedCompany,
        industry: observed("dental clinic", "ev-industry"),
        nicheTerms: observed(["ortho", "implants"], "ev-niche"),
      },
    });
    const total = score.reasons.reduce((sum, reason) => sum + reason.contribution, 0);
    expect(score.value).not.toBeNull();
    expect(total).toBeCloseTo(score.value ?? 0, 0);
  });
});

describe("evidenceConfidence", () => {
  it("values three independent source kinds over ten records from one crawler", () => {
    const crowded = evidenceConfidence({ evidence: tenFromOneSource, contradictionCount: 0, clock });
    const corroborated = evidenceConfidence({
      evidence: fourAcrossThreeKinds,
      contradictionCount: 0,
      clock,
    });
    expect(crowded.value).not.toBeNull();
    expect(corroborated.value).not.toBeNull();
    expect((corroborated.value ?? 0) - (crowded.value ?? 0)).toBeGreaterThan(5);
  });

  it("stays unknown with no evidence instead of claiming zero", () => {
    const score = evidenceConfidence({ evidence: [], contradictionCount: 0, clock });
    expect(score.value).toBeNull();
    expect(score.evidenceIds).toEqual([]);
  });

  it("deduplicates repeated evidence ids and penalises contradictions", () => {
    const clean = evidenceConfidence({ evidence: fourAcrossThreeKinds, contradictionCount: 0, clock });
    const doubled = evidenceConfidence({
      evidence: [...fourAcrossThreeKinds, ...fourAcrossThreeKinds],
      contradictionCount: 0,
      clock,
    });
    expect(doubled.value).toBe(clean.value);

    const contradicted = evidenceConfidence({ evidence: fourAcrossThreeKinds, contradictionCount: 2, clock });
    expect((clean.value ?? 0) - (contradicted.value ?? 0)).toBeCloseTo(24, 0);
    expect(contradicted.reasons.some((reason) => reason.factor === "contradictions")).toBe(true);
  });

  it("ranks fresh evidence above stale evidence using the injected clock only", () => {
    const stale = evidenceConfidence({
      evidence: [record({ id: "ev-old", retrievedAt: "2024-01-01T00:00:00.000Z" })],
      contradictionCount: 0,
      clock,
    });
    const fresh = evidenceConfidence({
      evidence: [record({ id: "ev-new", retrievedAt: "2026-12-24T00:00:00.000Z" })],
      contradictionCount: 0,
      clock,
    });
    expect((fresh.value ?? 0) - (stale.value ?? 0)).toBeGreaterThanOrEqual(15);
  });
});

describe("opportunity", () => {
  const signal = (overrides: Partial<OpportunitySignal> & { kind: string }): OpportunitySignal => ({
    detail: "observed on the company site",
    evidenceId: "ev-signal",
    strength: 0.8,
    ...overrides,
  });

  it("returns null, not zero, when no signals were observed", () => {
    const score = opportunity({ signals: [], requiredSignals: ["hiring"], researchCompleted: false });
    expect(score.value).toBeNull();
    expect(score.value).not.toBe(0);
    expect(score.evidenceIds).toEqual([]);
  });

  it("still returns null when signals were recorded without any evidence", () => {
    const score = opportunity({
      signals: [signal({ kind: "hiring", evidenceId: null })],
      requiredSignals: [],
      researchCompleted: true,
    });
    expect(score.value).toBeNull();
    expect(score.reasons[0]?.detail).toContain("no evidence-backed signals");
  });

  it("scores evidence-backed signals and credits required signal coverage", () => {
    const score = opportunity({
      signals: [
        signal({ kind: "hiring", evidenceId: "ev-hiring" }),
        signal({ kind: "new_website", evidenceId: "ev-site", strength: 0.6 }),
        signal({ kind: "funding", evidenceId: "ev-funding", strength: 1 }),
      ],
      requiredSignals: ["hiring", "funding", "owner_contact"],
      researchCompleted: true,
    });
    expect(score.value).not.toBeNull();
    expect(score.evidenceIds.length).toBeGreaterThanOrEqual(3);
    const coverage = score.reasons.find((reason) => reason.factor === "required_signal_coverage");
    expect(coverage?.detail).toContain("2 of 3");
  });
});

describe("contactability", () => {
  const emailRoute = (overrides: Partial<ContactRouteInput>): ContactRouteInput => ({
    channel: "email",
    verification: "syntax_valid",
    emailType: "role_based",
    evidenceId: "ev-email",
    ...overrides,
  });

  it("puts a provider verified email far above a publicly listed one", () => {
    const verified = contactability({
      routes: [emailRoute({ verification: "provider_verified" })],
      contactSearchCompleted: true,
      decisionMaker: notResearchedField<string>(),
    });
    const listed = contactability({
      routes: [emailRoute({ verification: "publicly_listed" })],
      contactSearchCompleted: true,
      decisionMaker: notResearchedField<string>(),
    });
    expect((verified.value ?? 0) - (listed.value ?? 0)).toBeGreaterThan(30);
  });

  it("is unknown while the contact stage has not run, and zero when it found nothing", () => {
    const untouched = contactability({
      routes: [],
      contactSearchCompleted: false,
      decisionMaker: notResearchedField<string>(),
    });
    expect(untouched.value).toBeNull();

    const nothingFound = contactability({
      routes: [],
      contactSearchCompleted: true,
      decisionMaker: notFoundField<string>(),
    });
    expect(nothingFound.value).toBe(0);
  });

  it("refuses to credit a route that carries no evidence reference", () => {
    const unevidenced = contactability({
      routes: [emailRoute({ verification: "provider_verified", evidenceId: null })],
      contactSearchCompleted: true,
      decisionMaker: observed("Jane Owner", "ev-dm"),
    });
    expect(unevidenced.value).toBeNull();
    expect(unevidenced.evidenceIds).toEqual([]);
  });

  it("rewards independent routes more than a second copy of the same channel", () => {
    const duplicates = contactability({
      routes: [
        emailRoute({ evidenceId: "ev-a" }),
        emailRoute({ evidenceId: "ev-b" }),
        emailRoute({ evidenceId: "ev-c" }),
      ],
      contactSearchCompleted: true,
      decisionMaker: observed("Jane Owner", "ev-dm"),
    });
    const spread = contactability({
      routes: [
        emailRoute({ evidenceId: "ev-a" }),
        { channel: "phone", verification: "publicly_listed", emailType: null, evidenceId: "ev-p" },
        { channel: "contact_form", verification: "publicly_listed", emailType: null, evidenceId: "ev-f" },
      ],
      contactSearchCompleted: true,
      decisionMaker: observed("Jane Owner", "ev-dm"),
    });
    expect((spread.value ?? 0) - (duplicates.value ?? 0)).toBeGreaterThanOrEqual(5);
    expect(spread.evidenceIds).toContain("ev-f");
  });
});

describe("unknown versus zero", () => {
  it("keeps null and 0 distinguishable for every dimension", () => {
    const unknown: ObservedField<string> = notResearchedField<string>();
    expect(unknown.dataStatus).toBe("unknown");
    expect(notFoundField<string>().dataStatus).toBe("not_found");
    const score = icpFit({ icp: emptyIcp, company: unresearchedCompany });
    expect(score.value).toBeNull();
    const excluded = icpFit({
      icp: { ...emptyIcp, excludedBusinessTypes: ["charity"] },
      company: {
        ...unresearchedCompany,
        exclusionHits: [{ term: "charity", evidenceId: "ev-1", detail: "stated on the about page" }],
      },
    });
    expect(excluded.value).toBe(0);
    expect(excluded.value).not.toEqual(score.value);
  });
});
