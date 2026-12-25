import { describe, expect, it } from "vitest";
import { fixedClock } from "@scalevia/shared";
import {
  allPolicyPresets,
  derivePresetForConnector,
  policyPresetNames,
  policyPresets,
} from "./presets";
import { evaluatePolicy } from "./evaluate";
import { requiredDeletions } from "./retention";
import { validatePolicy } from "./policy";
import type { PolicyPresetName } from "./presets";

const expectedKinds: Record<PolicyPresetName, string> = {
  "search-default": "search",
  "crawl-default": "crawl",
  "directory-default": "directory",
  "registry-default": "registry",
  "social-default": "social",
  "enrichment-default": "enrichment",
  "validation-default": "validation",
  "dataset-default": "dataset",
};

describe("policy preset self-check", () => {
  it("covers every source kind the registry can hold, except fixtures", () => {
    expect(policyPresetNames).toHaveLength(8);
    for (const name of policyPresetNames) {
      expect(policyPresets[name].sourceKind).toBe(expectedKinds[name]);
    }
  });

  it("every preset is a structurally valid policy", () => {
    for (const preset of allPolicyPresets()) {
      const result = validatePolicy(preset);
      expect(result.ok, preset.id).toBe(true);
      if (!result.ok) throw new Error(`${preset.id}: ${result.error.join("; ")}`);
    }
  });

  it("every preset names the fields it may collect", () => {
    for (const preset of allPolicyPresets()) {
      expect(preset.collect.length, preset.id).toBeGreaterThan(0);
      expect(preset.collect.some((rule) => rule.allowed), preset.id).toBe(true);
      for (const rule of preset.collect) {
        expect(rule.reason.trim().length, `${preset.id}.${rule.field}`).toBeGreaterThan(0);
      }
    }
  });

  it("every preset honours robots.txt with no way to switch it off", () => {
    for (const preset of allPolicyPresets()) {
      expect(preset.robotsMustBeHonored, preset.id).toBe(true);
    }
  });

  it("no preset can ever permit resale", () => {
    for (const preset of allPolicyPresets()) {
      expect(preset.share.permittedWithThirdParties, preset.id).toBe(false);
      const result = evaluatePolicy(preset, { action: "share", shareTarget: "third_party" });
      expect(result.ok, preset.id).toBe(false);
      if (!result.ok) expect(result.error.code, preset.id).toBe("third_party_share_prohibited");
    }
  });

  it("every preset is marked as a draft awaiting legal review", () => {
    for (const preset of allPolicyPresets()) {
      expect(preset.notes, preset.id).toMatch(/DRAFT/);
      expect(preset.notes, preset.id).toMatch(/legal review/i);
      expect(preset.notes, preset.id).toMatch(/unverified|no .*verified/i);
    }
  });

  it("every storage-permitting preset states a retention window", () => {
    for (const preset of allPolicyPresets()) {
      if (preset.store.permitted) {
        expect(preset.store.retentionDays, preset.id).not.toBeNull();
      } else {
        expect(preset.store.retentionDays, preset.id).toBeNull();
      }
      if (preset.export.permitted) expect(preset.export.formats.length, preset.id).toBeGreaterThan(0);
    }
  });

  it("refuses an attempt to store a record beyond its window", () => {
    const enrichment = policyPresets["enrichment-default"];
    const result = evaluatePolicy(enrichment, { action: "store", requestedRetentionDays: 400 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/at most 90 days/);
  });
});

describe("preset behaviour", () => {
  it("crawl permits a published business contact route and blocks a gated page", () => {
    const crawl = policyPresets["crawl-default"];
    expect(
      evaluatePolicy(crawl, { action: "collect", field: "business_phone", robotsDisposition: "allowed" }).ok,
    ).toBe(true);
    expect(
      evaluatePolicy(crawl, { action: "collect", field: "paywalled_content", robotsDisposition: "allowed" }).ok,
    ).toBe(false);
    expect(
      evaluatePolicy(crawl, { action: "export", field: "business_email", evidenceRestrictions: ["no-export"] }).ok,
    ).toBe(false);
  });

  it("directory data is displayable, attributed and never exportable", () => {
    const directory = policyPresets["directory-default"];
    expect(evaluatePolicy(directory, { action: "display", field: "company_name" }).ok).toBe(true);
    expect(evaluatePolicy(directory, { action: "export", field: "company_name" }).ok).toBe(false);
    expect(directory.attribution.required).toBe(true);
    expect(directory.attribution.text).not.toBeNull();
  });

  it("registry and dataset rows keep a deletion schedule a sweep can act on", () => {
    const policies = [policyPresets["registry-default"], policyPresets["dataset-default"]];
    const deletions = requiredDeletions(
      [
        { id: "reg_1", policyId: "registry-default", observedAt: "2021-01-01T00:00:00.000Z" },
        { id: "ds_1", policyId: "dataset-default", observedAt: "2026-01-01T00:00:00.000Z" },
      ],
      policies,
      fixedClock("2026-06-01T00:00:00.000Z"),
    );
    expect(deletions.map((entry) => entry.recordId)).toEqual(["reg_1"]);
  });

  it("social only accepts a licensed access route", () => {
    const social = policyPresets["social-default"];
    expect(social.permittedAccessBases).toEqual([
      "official_api",
      "authorized_connection",
      "licensed_provider",
    ]);
    expect(
      evaluatePolicy(social, {
        action: "collect",
        field: "announcement_text",
        accessBasis: "scraped",
        liveProbePassed: true,
      }).ok,
    ).toBe(false);
  });

  it("validation stores the verdict, never the provider payload", () => {
    const validation = policyPresets["validation-default"];
    expect(evaluatePolicy(validation, { action: "collect", field: "verification_status", liveProbePassed: true }).ok).toBe(
      true,
    );
    expect(evaluatePolicy(validation, { action: "store", field: "provider_response_body" }).ok).toBe(false);
    expect(evaluatePolicy(validation, { action: "collect", field: "provider_response_body", liveProbePassed: true }).ok).toBe(
      false,
    );
  });

  it("dataset exports are permitted with attribution", () => {
    const dataset = policyPresets["dataset-default"];
    expect(evaluatePolicy(dataset, { action: "export", field: "business_email", format: "csv" }).ok).toBe(true);
    expect(dataset.attribution.required).toBe(true);
    expect(dataset.store.retentionDays).toBe(365);
  });
});

describe("derivePresetForConnector", () => {
  it("renames the policy and pins the two fields no provider review may widen", () => {
    const derived = derivePresetForConnector("crawl-default", "acme-crawler", { maxRequestsPerMinute: 3 });
    expect(derived.connectorId).toBe("acme-crawler");
    expect(derived.id).toBe("crawl-default-acme-crawler");
    expect(derived.maxRequestsPerMinute).toBe(3);
    expect(derived.robotsMustBeHonored).toBe(true);
    expect(derived.share).toEqual({ permittedWithCustomer: true, permittedWithThirdParties: false });
    expect(validatePolicy(derived).ok).toBe(true);
  });

  it("leaves the shared preset untouched", () => {
    derivePresetForConnector("search-default", "brave-search", { notes: "reviewed by legal on 2026-12-01" });
    expect(policyPresets["search-default"].notes).toMatch(/DRAFT/);
    expect(policyPresets["search-default"].connectorId).toBe("search-default");
  });
});
