import { describe, expect, it } from "vitest";
import { fixedClock } from "@scalevia/shared";
import { CostAccountant } from "./budget";
import { failure } from "./interface";

const accountant = (capMinorUnits: number): CostAccountant =>
  new CostAccountant({ capMinorUnits, currency: "USD", clock: fixedClock("2026-12-25T10:00:00.000Z") });

describe("CostAccountant", () => {
  it("refuses an estimate that would cross the cap before the call happens", () => {
    const usage = accountant(1000);
    expect(usage.wouldExceedCap({ minorUnits: 1200 })).toBe(true);
    expect(usage.wouldExceedCap({ minorUnits: 1000 })).toBe(false);

    const refused = usage.assertCanSpend({ minorUnits: 1200 });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.kind).toBe("would_exceed_cap");
      expect(refused.error.stop).toBe(true);
      expect(refused.error.remainingMinorUnits).toBe(1000);
    }
    // Nothing was spent, because the refusal came first.
    expect(usage.snapshot().spentMinorUnits).toBe(0);
  });

  it("records real usage and walks the remaining budget down", () => {
    const usage = accountant(1000);
    const record = usage.recordUsage({
      connectorId: "brave-search",
      operation: "web_search",
      units: 2,
      minorUnits: 350,
    });
    expect(record.ok).toBe(true);
    if (record.ok) {
      expect(record.value.at).toBe("2026-12-25T10:00:00.000Z");
      expect(record.value.outcome).toBe("used");
    }
    expect(usage.remaining().minorUnits).toBe(650);
    expect(usage.remaining().currency).toBe("USD");

    const second = usage.recordUsage({
      connectorId: "brave-search",
      operation: "web_search",
      units: 1,
      minorUnits: 650,
    });
    expect(second.ok).toBe(true);
    expect(usage.remaining().minorUnits).toBe(0);
    // Exactly at the cap is spent, not over: the next call must be refused.
    expect(usage.snapshot().capExceeded).toBe(true);
    const blocked = usage.recordUsage({
      connectorId: "brave-search",
      operation: "web_search",
      units: 1,
      minorUnits: 1,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe("cap_exceeded");
    expect(usage.snapshot().spentMinorUnits).toBe(1000);
  });

  it("stops a running crawl once the cap bit", () => {
    const usage = accountant(100);
    usage.recordUsage({ connectorId: "crawl", operation: "fetch_page", units: 1, minorUnits: 90 });
    usage.assertCanSpend({ minorUnits: 20 });
    const after = usage.assertCanSpend({ minorUnits: 1 });
    expect(after.ok).toBe(false);
    expect(usage.halted()).toBe(true);
    if (!after.ok) expect(after.error.message).toContain("cap");
    // Even a free call is refused while halted: the stage must end, not limp on.
    const free = usage.recordUsage({ connectorId: "crawl", operation: "fetch_page", units: 0, minorUnits: 0 });
    expect(free.ok).toBe(false);
  });

  it("counts a failed call as spend and labels the outcome", () => {
    const usage = accountant(500);
    const record = usage.recordFailure(
      { connectorId: "enrichment", operation: "enrich-company", units: 3, minorUnits: 60 },
      failure("provider_error", "5xx mid-campaign", { retryable: true }),
    );
    expect(record.ok).toBe(true);
    if (record.ok) {
      expect(record.value.outcome).toBe("failed");
      expect(record.value.failureKind).toBe("provider_error");
    }
    const snapshot = usage.snapshot();
    expect(snapshot.spentMinorUnits).toBe(60);
    expect(snapshot.totals).toEqual({ calls: 1, failures: 1, units: 3, minorUnits: 60 });
    expect(snapshot.byConnector["enrichment"]?.failures).toBe(1);
    expect(snapshot.byOperation["enrich-company"]?.calls).toBe(1);
  });

  it("rejects impossible amounts instead of rounding them away", () => {
    const usage = accountant(100);
    expect(
      usage.recordUsage({ connectorId: "x", operation: "web_search", units: 1, minorUnits: 10.5 }).ok,
    ).toBe(false);
    expect(
      usage.recordUsage({ connectorId: "x", operation: "web_search", units: -1, minorUnits: 1 }).ok,
    ).toBe(false);
    expect(usage.recordUsage({ connectorId: "", operation: "web_search", units: 1, minorUnits: 1 }).ok).toBe(
      false,
    );
    expect(usage.snapshot().records).toHaveLength(0);
  });

  it("refuses an estimate quoted in another currency", () => {
    const usage = accountant(100);
    const result = usage.assertCanSpend({ minorUnits: 10, currency: "EUR" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("currency_mismatch");
  });

  it("rejects a nonsensical cap at construction", () => {
    expect(() => accountant(-1)).toThrow(/capMinorUnits/);
    expect(() => new CostAccountant({ capMinorUnits: 1.5, currency: "USD" })).toThrow(/capMinorUnits/);
  });
});
