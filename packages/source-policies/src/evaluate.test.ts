import { describe, expect, it } from "vitest";
import { aggregateExportPermissions, evaluatePolicy } from "./evaluate";
import { policyPresets } from "./presets";
import type { SourcePolicy } from "./policy";

const crawl = policyPresets["crawl-default"];
const social = policyPresets["social-default"];
const validation = policyPresets["validation-default"];
const dataset = policyPresets["dataset-default"];
const directory = policyPresets["directory-default"];

/** A small valid policy the presets do not cover: displayable-but-not-exportable fields. */
const fixturePolicy: SourcePolicy = {
  id: "fixture-search",
  connectorId: "fixture-search",
  sourceKind: "search",
  collect: [
    { field: "company_name", allowed: true, reason: "names the business" },
    { field: "personal_email", allowed: false, reason: "person-level data is not a business contact route" },
    { field: "internal_note", allowed: true, reason: "extraction working notes" },
  ],
  process: [{ field: "company_name", allowed: true, reason: "identity resolution" }],
  display: [
    { field: "company_name", allowed: true, reason: "result row label" },
    { field: "internal_note", allowed: false, reason: "working notes are never shown to a user" },
  ],
  store: { permitted: true, retentionDays: 30, mustDeleteAfterDays: null },
  export: { permitted: true, formats: ["csv"] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: { required: false, text: null },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 60,
  requiresLiveProbeBeforeUse: false,
  notes: "fixture policy for tests only",
  permittedAccessBases: null,
};

/** The collect call a crawler makes after robots.txt has actually been read. */
const collect = (policy: SourcePolicy, field: string) =>
  evaluatePolicy(policy, { action: "collect", field, robotsDisposition: "allowed" });

describe("evaluatePolicy collect", () => {
  it("denies an unlisted field instead of assuming permission", () => {
    const result = collect(crawl, "annual_revenue_disclosed_to_investors_only");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("field_not_permitted");
      expect(result.error.message).toMatch(/unlisted field is refused/);
      expect(result.error.field).toBe("annual_revenue_disclosed_to_investors_only");
      expect(result.error.policyId).toBe("crawl-default");
    }
  });

  it("refuses a blank field name as unlisted", () => {
    expect(collect(crawl, "").ok).toBe(false);
  });

  it("honours an explicit deny rule and surfaces its reason", () => {
    const result = collect(fixturePolicy, "personal_email");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/person-level data/);
  });

  it("permits a listed field and reports the rule that allowed it", () => {
    const result = collect(crawl, "business_email");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        action: "collect",
        field: "business_email",
        allowed: true,
        reason: "A published business contact route is the product's legitimate output.",
        policyId: "crawl-default",
      });
    }
  });

  it("will not fetch page content before the robots directive is known", () => {
    expect(evaluatePolicy(crawl, { action: "collect", field: "business_email" }).ok).toBe(false);
    const unknown = evaluatePolicy(crawl, {
      action: "collect",
      field: "business_email",
      robotsDisposition: "unknown",
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe("robots_status_unknown");
  });

  it("denies a disallowed path even when the field is permitted", () => {
    const result = evaluatePolicy(crawl, {
      action: "collect",
      field: "business_email",
      robotsDisposition: "disallowed",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("robots_disallowed");
  });

  it("does not gate a contracted API on robots.txt", () => {
    const result = evaluatePolicy(policyPresets["search-default"], {
      action: "collect",
      field: "company_name",
      liveProbePassed: true,
    });
    expect(result.ok).toBe(true);
  });

  it("refuses a probe-gated connector that has not actually been probed", () => {
    const result = evaluatePolicy(validation, { action: "collect", field: "verification_status" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("live_probe_required");
  });
});

describe("evaluatePolicy access basis", () => {
  it("denies a scraped social profile even for a permitted field", () => {
    const result = evaluatePolicy(social, {
      action: "collect",
      field: "profile_url",
      accessBasis: "scraped",
      liveProbePassed: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("access_basis_not_permitted");
      expect(result.error.message).toMatch(/not a permitted access basis/);
    }
  });

  it("denies public_page_link, which the schema allows and §5.5 does not", () => {
    const result = evaluatePolicy(social, {
      action: "collect",
      field: "profile_url",
      accessBasis: "public_page_link",
      liveProbePassed: true,
    });
    expect(result.ok).toBe(false);
  });

  it("fails closed when the access basis is not stated at all", () => {
    const result = evaluatePolicy(social, { action: "collect", field: "profile_url" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("access_basis_required");
  });

  it("allows an official API basis for a permitted field", () => {
    const result = evaluatePolicy(social, {
      action: "collect",
      field: "profile_url",
      accessBasis: "official_api",
      liveProbePassed: true,
    });
    expect(result.ok).toBe(true);
  });

  it("refuses a scraped basis for storing data already in hand", () => {
    const result = evaluatePolicy(social, { action: "store", field: "profile_url", accessBasis: "scraped" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("access_basis_not_permitted");
  });
});

describe("evaluatePolicy store", () => {
  it("refuses storage under a no-storage policy", () => {
    const noStore: SourcePolicy = {
      ...fixturePolicy,
      store: { permitted: false, retentionDays: null, mustDeleteAfterDays: null },
    };
    const result = evaluatePolicy(noStore, { action: "store", field: "company_name" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("storage_forbidden");
  });

  it("keeps the raw provider response out of the database by denying it at collect", () => {
    const body = evaluatePolicy(validation, { action: "store", field: "provider_response_body" });
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.error.code).toBe("cascade_not_permitted");
    expect(evaluatePolicy(validation, { action: "store", field: "verification_status" }).ok).toBe(true);
  });

  it("caps requested retention at the tighter of our window and the provider obligation", () => {
    const tooLong = evaluatePolicy(social, {
      action: "store",
      requestedRetentionDays: 90,
      accessBasis: "official_api",
    });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.error.code).toBe("retention_exceeds_policy");
      expect(tooLong.error.message).toMatch(/at most 30 days/);
    }
    expect(
      evaluatePolicy(social, {
        action: "store",
        requestedRetentionDays: 30,
        accessBasis: "official_api",
      }).ok,
    ).toBe(true);
  });
});

describe("evaluatePolicy export and share", () => {
  it("denies export when any included evidence record carries a no-export condition", () => {
    for (const spelling of ["no-export", "NO_EXPORT", "bulk export prohibited"]) {
      const result = evaluatePolicy(crawl, {
        action: "export",
        field: "business_email",
        evidenceRestrictions: [spelling],
      });
      expect(result.ok, spelling).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("evidence_restriction");
    }
  });

  it("denies export when no permitted format matches the request", () => {
    const result = evaluatePolicy(dataset, { action: "export", format: "xlsx" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("export_format_unsupported");
  });

  it("refuses to export a field that may not even be displayed", () => {
    const result = evaluatePolicy(fixturePolicy, { action: "export", field: "internal_note" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("field_rule_denied");
      expect(result.error.message).toMatch(/working notes are never shown/);
    }
  });

  it("can never allow sharing with a third party, whatever the policy says", () => {
    const result = evaluatePolicy(fixturePolicy, { action: "share", shareTarget: "third_party" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("third_party_share_prohibited");
      expect(result.error.message).toMatch(/regardless of connector terms/);
    }
    expect(evaluatePolicy(fixturePolicy, { action: "share", shareTarget: "customer" }).ok).toBe(true);
  });

  it("refuses an unrecognised source condition on the way out but not on the way in", () => {
    const restrictions = ["see-attached-licence-schedule-9"];
    const blocked = evaluatePolicy(crawl, {
      action: "export",
      field: "business_email",
      evidenceRestrictions: restrictions,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.message).toMatch(/unrecognised condition/);

    const collected = evaluatePolicy(crawl, {
      action: "collect",
      field: "business_email",
      robotsDisposition: "allowed",
      evidenceRestrictions: restrictions,
    });
    expect(collected.ok).toBe(true);
  });

  it("refuses a jurisdiction-restricted source for a blocked country and an unstated one", () => {
    const restricted: SourcePolicy = { ...fixturePolicy, geographicRestrictions: ["DE"] };
    expect(
      evaluatePolicy(restricted, { action: "collect", field: "company_name", country: "de" }).ok,
    ).toBe(false);
    const unstated = evaluatePolicy(restricted, { action: "collect", field: "company_name" });
    expect(unstated.ok).toBe(false);
    if (!unstated.ok) expect(unstated.error.code).toBe("country_required");
    expect(
      evaluatePolicy(restricted, { action: "collect", field: "company_name", country: "US" }).ok,
    ).toBe(true);
  });
});

describe("aggregateExportPermissions", () => {
  const fields = ["company_name", "business_email", "page_title", "member_email_list", "tax_id"];
  const policies = [crawl, directory, dataset];

  it("greys out exactly the columns another source blocks", () => {
    const report = aggregateExportPermissions(fields, policies);
    expect(report.allowed).toEqual(["page_title"]);
    expect(report.blocked.map((block) => block.field)).toEqual([
      "company_name",
      "business_email",
      "member_email_list",
      "tax_id",
    ]);
  });

  it("explains which policy blocked which column and why", () => {
    const email = aggregateExportPermissions(fields, policies).blocked.find(
      (block) => block.field === "business_email",
    );
    expect(email?.policyId).toBe("directory-default");
    expect(email?.reason).toContain("directory-default");
    expect(email?.reason).toMatch(/forbids export/);
  });

  it("names a field no policy claims as unauthorised instead of letting it through", () => {
    const tax = aggregateExportPermissions(fields, policies).blocked.find(
      (block) => block.field === "tax_id",
    );
    expect(tax?.policyId).toBeNull();
    expect(tax?.reason).toMatch(/no source policy/);
  });

  it("keeps a column denied at collect out of the export", () => {
    const report = aggregateExportPermissions(["personal_mobile_number"], [crawl]);
    expect(report.allowed).toEqual([]);
    expect(report.blocked[0]?.reason).toMatch(/cannot be exported/);
    expect(report.blocked[0]?.reason).toMatch(/minimisation/);
  });

  it("reports the missing provenance that blocks a social column", () => {
    const report = aggregateExportPermissions(["profile_url"], [social]);
    expect(report.blocked[0]?.reason).toMatch(/requires the access basis/);

    const withBasis = aggregateExportPermissions(["profile_url"], [social], {
      accessBasis: "official_api",
      liveProbePassed: true,
    });
    // Social export stays blocked by the policy itself, not by missing context.
    expect(withBasis.blocked[0]?.reason).toMatch(/forbids export/);
  });

  it("honours a format the licence does not cover", () => {
    const report = aggregateExportPermissions(["company_name"], [dataset], { format: "xlsx" });
    expect(report.allowed).toEqual([]);
    expect(report.blocked[0]?.reason).toMatch(/only as csv, json/);
  });
});
