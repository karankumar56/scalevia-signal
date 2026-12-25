import { describe, expect, it } from "vitest";
import { decisionFromRejection, restrictionBlocks, validatePolicy } from "./policy";
import type { PermissionRule, PolicyRejection, SourcePolicy } from "./policy";

const okRule: PermissionRule = { field: "company_name", allowed: true, reason: "publicly listed" };
const deniedRule: PermissionRule = {
  field: "personal_email",
  allowed: false,
  reason: "person-level data is not a business contact route",
};

const basePolicy: SourcePolicy = {
  id: "fixture-search",
  connectorId: "fixture-search",
  sourceKind: "search",
  collect: [okRule, deniedRule],
  process: [okRule],
  display: [okRule],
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

describe("validatePolicy", () => {
  it("accepts a sound declaration", () => {
    expect(validatePolicy(basePolicy).ok).toBe(true);
  });

  it("refuses a policy that names no collectable field", () => {
    const result = validatePolicy({ ...basePolicy, collect: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/at least one rule/);
  });

  it("refuses opting out of robots.txt", () => {
    const result = validatePolicy({ ...basePolicy, robotsMustBeHonored: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/robots/i);
  });

  it("refuses third-party sharing smuggled past the literal type", () => {
    // As it would arrive from JSON or the database, where the type does not apply.
    const smuggled = {
      ...basePolicy,
      share: { permittedWithCustomer: true, permittedWithThirdParties: true },
    } as unknown as SourcePolicy;
    const result = validatePolicy(smuggled);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/resale/i);
  });

  it("refuses retention longer than the provider deletion obligation", () => {
    const result = validatePolicy({
      ...basePolicy,
      store: { permitted: true, retentionDays: 400, mustDeleteAfterDays: 30 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/exceeds the provider obligation/);
  });

  it("refuses storage permission with no stated retention window", () => {
    const result = validatePolicy({
      ...basePolicy,
      store: { permitted: true, retentionDays: null, mustDeleteAfterDays: null },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/indefinite retention/);
  });

  it("refuses a no-storage policy that still schedules retention", () => {
    const result = validatePolicy({
      ...basePolicy,
      store: { permitted: false, retentionDays: 90, mustDeleteAfterDays: null },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/forbids storing|no retention period/i);
  });

  it("refuses processing a field the policy will not collect", () => {
    const result = validatePolicy({
      ...basePolicy,
      process: [{ field: "revenue_estimate", allowed: true, reason: "scoring" }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/does not permit collecting/);
  });

  it("refuses a duplicate rule for one field", () => {
    const result = validatePolicy({
      ...basePolicy,
      collect: [okRule, { ...okRule, reason: "again" }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/duplicate rule/);
  });

  it("refuses export permission with no exportable format", () => {
    const result = validatePolicy({ ...basePolicy, export: { permitted: true, formats: [] } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/no format is listed/);
  });

  it("refuses attribution that is required but unwriteable", () => {
    const result = validatePolicy({
      ...basePolicy,
      attribution: { required: true, text: "   " },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/attribution text/);
  });

  it("refuses an empty geographic restriction list instead of treating it as worldwide", () => {
    const result = validatePolicy({ ...basePolicy, geographicRestrictions: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(" ")).toMatch(/worldwide/);
  });

  it("reports every problem at once so one pass fixes the file", () => {
    const result = validatePolicy({
      ...basePolicy,
      id: "Not A Slug",
      notes: "",
      maxRequestsPerMinute: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThanOrEqual(3);
  });
});

describe("restrictionBlocks", () => {
  it("matches the same obligation however a provider spells it", () => {
    expect(restrictionBlocks("export", "no-export")).toBe(true);
    expect(restrictionBlocks("export", "NO_EXPORT")).toBe(true);
    expect(restrictionBlocks("export", "no export")).toBe(true);
    expect(restrictionBlocks("store", "no-storage")).toBe(true);
    expect(restrictionBlocks("store", "no-store")).toBe(true);
    expect(restrictionBlocks("share", "resale prohibited")).toBe(true);
  });

  it("does not let an export condition act as a storage condition", () => {
    expect(restrictionBlocks("store", "no-export")).toBe(false);
    expect(restrictionBlocks("collect", "attribution-required")).toBe(false);
  });
});

describe("decisionFromRejection", () => {
  it("renders a denial as an audit-shaped decision", () => {
    const rejection: PolicyRejection = {
      code: "field_not_permitted",
      action: "collect",
      field: "salary",
      policyId: "fixture-search",
      message: "salary is not listed",
    };
    expect(decisionFromRejection(rejection)).toEqual({
      action: "collect",
      field: "salary",
      allowed: false,
      reason: "salary is not listed",
      policyId: "fixture-search",
    });
  });
});
