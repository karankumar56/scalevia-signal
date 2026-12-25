import { describe, expect, it } from "vitest";
import { fixedClock } from "@scalevia/shared";
import {
  effectiveRetentionDays,
  isPastRetention,
  labelHistoricalRecord,
  mustDeleteNowIds,
  requiredDeletions,
  retentionDeadline,
} from "./retention";
import { policyPresets } from "./presets";
import type { SourcePolicy } from "./policy";

const withRetention = (policy: SourcePolicy, days: number): SourcePolicy => ({
  ...policy,
  store: { permitted: true, retentionDays: days, mustDeleteAfterDays: null },
});

const thirtyDays = withRetention(policyPresets["search-default"], 30);
const noStorage: SourcePolicy = {
  ...policyPresets["search-default"],
  store: { permitted: false, retentionDays: null, mustDeleteAfterDays: null },
};

describe("retentionDeadline", () => {
  it("adds calendar days across a month boundary", () => {
    expect(retentionDeadline(thirtyDays, "2026-01-31T00:00:00.000Z", fixedClock("2026-06-01T00:00:00.000Z"))).toBe(
      "2026-03-02T00:00:00.000Z",
    );
  });

  it("counts February correctly in a leap year", () => {
    expect(retentionDeadline(thirtyDays, "2024-01-31T00:00:00.000Z", fixedClock("2026-06-01T00:00:00.000Z"))).toBe(
      "2024-03-01T00:00:00.000Z",
    );
  });

  it("matches the crawl preset's 180-day window", () => {
    expect(retentionDeadline(policyPresets["crawl-default"], "2026-01-31T00:00:00.000Z", fixedClock("2026-06-01T00:00:00.000Z"))).toBe(
      "2026-07-30T00:00:00.000Z",
    );
  });

  it("is immediate when storage is not permitted at all", () => {
    const clock = fixedClock("2026-06-01T09:15:00.000Z");
    expect(retentionDeadline(noStorage, "2026-05-01T00:00:00.000Z", clock)).toBe("2026-06-01T09:15:00.000Z");
  });

  it("takes the tighter of our retention and the provider deletion obligation", () => {
    expect(effectiveRetentionDays(policyPresets["social-default"])).toBe(30);
    const social: SourcePolicy = {
      ...policyPresets["social-default"],
      store: { permitted: true, retentionDays: 365, mustDeleteAfterDays: 30 },
    };
    expect(effectiveRetentionDays(social)).toBe(30);
  });
});

describe("isPastRetention", () => {
  it("flips exactly at the deadline", () => {
    const observed = "2026-01-31T00:00:00.000Z";
    expect(isPastRetention(thirtyDays, observed, fixedClock("2026-03-01T23:59:59.999Z"))).toBe(false);
    expect(isPastRetention(thirtyDays, observed, fixedClock("2026-03-02T00:00:00.000Z"))).toBe(true);
  });

  it("treats a no-storage record as overdue from the first instant", () => {
    expect(isPastRetention(noStorage, "2026-05-31T12:00:00.000Z", fixedClock("2026-05-31T12:00:00.000Z"))).toBe(true);
  });
});

describe("requiredDeletions", () => {
  const clock = fixedClock("2026-06-01T00:00:00.000Z");
  const policies = [policyPresets["crawl-default"], noStorage, policyPresets["social-default"]];

  it("returns a no-storage record as must_delete_immediately rather than scheduling it", () => {
    const deletions = requiredDeletions(
      [{ id: "ev_1", policyId: "search-default", observedAt: "2026-05-30T00:00:00.000Z" }],
      [noStorage],
      clock,
    );
    expect(deletions).toHaveLength(1);
    expect(deletions[0]?.disposition).toBe("must_delete_immediately");
    expect(deletions[0]?.deadlineIso).toBe("2026-06-01T00:00:00.000Z");
    expect(deletions[0]?.reason).toMatch(/forbids storing/);
  });

  it("deletes a record whose own evidence forbids storage even though the policy permits it", () => {
    const deletions = requiredDeletions(
      [
        {
          id: "ev_2",
          policyId: "crawl-default",
          observedAt: "2026-05-30T00:00:00.000Z",
          restrictions: ["attribution-required", "No-Store"],
        },
      ],
      policies,
      clock,
    );
    expect(deletions[0]?.disposition).toBe("must_delete_immediately");
    expect(deletions[0]?.reason).toMatch(/No-Store/);
  });

  it("expires a record once its window has passed and leaves a fresh one alone", () => {
    const deletions = requiredDeletions(
      [
        { id: "ev_old", policyId: "crawl-default", observedAt: "2025-11-01T00:00:00.000Z" },
        { id: "ev_new", policyId: "crawl-default", observedAt: "2026-05-20T00:00:00.000Z" },
        { id: "ev_social", policyId: "social-default", observedAt: "2026-05-01T00:00:00.000Z" },
      ],
      policies,
      clock,
    );
    expect(mustDeleteNowIds(deletions)).toEqual(["ev_old", "ev_social"]);
    expect(deletions.find((entry) => entry.recordId === "ev_old")?.disposition).toBe("retention_expired");
    expect(deletions.find((entry) => entry.recordId === "ev_old")?.deadlineIso).toBe("2026-04-30T00:00:00.000Z");
  });

  it("escalates a record with no registered policy instead of quietly keeping or deleting it", () => {
    const deletions = requiredDeletions(
      [{ id: "ev_ghost", policyId: "deleted-provider-default", observedAt: "2026-05-30T00:00:00.000Z" }],
      policies,
      clock,
    );
    expect(deletions[0]?.disposition).toBe("policy_unresolved");
    expect(mustDeleteNowIds(deletions)).toEqual([]);
  });

  it("reports a record whose timestamp cannot be parsed", () => {
    const deletions = requiredDeletions(
      [{ id: "ev_bad", policyId: "crawl-default", observedAt: "31/05/2026" }],
      policies,
      clock,
    );
    expect(deletions[0]?.disposition).toBe("record_unusable");
  });
});

describe("labelHistoricalRecord", () => {
  const observedAt = "2026-12-25T00:00:00.000Z";
  const crawlRecord = {
    id: "ev_cc",
    sourceKind: "dataset" as const,
    publishedAt: "2019-06-01T00:00:00.000Z",
    retrievedAt: "2026-12-20T00:00:00.000Z",
  };

  it("refuses to present a 2019 Common Crawl capture as current", () => {
    const result = labelHistoricalRecord(
      { ...crawlRecord, claimsCurrent: true },
      observedAt,
      { stalenessThresholdDays: 365 },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("stale_source_as_of");
      expect(result.error.message).toContain("2019-06-01");
      expect(result.error.message).toMatch(/only be presented as historical/);
    }
  });

  it("still labels the same record with its real as-of date", () => {
    const result = labelHistoricalRecord(crawlRecord, observedAt, { stalenessThresholdDays: 365 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.asOfDate).toBe("2019-06-01T00:00:00.000Z");
      expect(result.value.presentation).toBe("historical");
      expect(result.value.displayLabel).toBe("as of 2019-06-01");
      expect(result.value.ageDays).toBeGreaterThan(2700);
    }
  });

  it("labels an undated page with the capture date, never as published", () => {
    const result = labelHistoricalRecord(
      { ...crawlRecord, publishedAt: null },
      observedAt,
      { stalenessThresholdDays: 365 },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.asOfBasis).toBe("captured");
      expect(result.value.asOfDate).toBe("2026-12-20T00:00:00.000Z");
    }
  });

  it("accepts a current claim inside the freshness window", () => {
    const result = labelHistoricalRecord(
      { ...crawlRecord, publishedAt: "2026-12-20T00:00:00.000Z", claimsCurrent: true },
      observedAt,
      { stalenessThresholdDays: 365 },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.presentation).toBe("current");
  });

  it("rejects an upstream as-of date newer than the source's own date", () => {
    const result = labelHistoricalRecord(
      { ...crawlRecord, asOfDate: "2026-01-01T00:00:00.000Z" },
      observedAt,
      { stalenessThresholdDays: 365 },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("conflicting_as_of_date");
  });

  it("refuses a record with no usable timestamp at all", () => {
    const result = labelHistoricalRecord(
      { ...crawlRecord, publishedAt: null, retrievedAt: "not-a-date" },
      observedAt,
      { stalenessThresholdDays: 365 },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("missing_dates");
  });
});
