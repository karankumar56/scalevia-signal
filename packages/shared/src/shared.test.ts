import { describe, expect, it } from "vitest";
import { addMoney, asFact, confirmed, err, fixedClock, fromMajor, inferred, isEvidenced, isStale, mapValued, money, notFound, ok, partitionResults, totalMoney, unknownValue } from "./index";

describe("valued", () => {
  it("presents only confirmed values as facts", () => {
    expect(asFact(confirmed("acme@roofing.com"))).toBe("acme@roofing.com");
    expect(asFact(inferred("acme@roofing.com"))).toBeUndefined();
    expect(asFact(notFound<string>())).toBeUndefined();
    expect(asFact(unknownValue<string>())).toBeUndefined();
  });

  it("keeps not_found distinct from unknown", () => {
    expect(notFound<string>().status).toBe("not_found");
    expect(unknownValue<string>().status).toBe("unknown");
  });

  it("maps present values and preserves the absence reason", () => {
    expect(mapValued(confirmed("Acme"), (v) => v.length).value).toBe(4);
    expect(mapValued(confirmed("Acme"), (v) => v.length)).toEqual({
      status: "confirmed",
      value: 4,
    });
    expect(mapValued(inferred("Acme"), (v) => v.length).status).toBe("inferred");
    expect(mapValued(notFound<string>(), (v) => v.length).status).toBe("not_found");
    expect(mapValued(unknownValue<string>(), (v) => v.length).status).toBe("unknown");
    expect(mapValued(notFound<string>(), (v) => v.length).value).toBeUndefined();
  });

  it("treats an evidenced field as one the research actually found", () => {
    expect(isEvidenced(confirmed(0))).toBe(true);
    expect(isEvidenced(confirmed(null))).toBe(true);
    expect(isEvidenced(notFound<string>())).toBe(false);
    expect(isEvidenced(unknownValue<string>())).toBe(false);
  });
});

describe("money", () => {
  it("refuses fractional minor units and bad currency codes", () => {
    expect(() => money(10.5, "USD")).toThrow();
    expect(() => money(10, "usd")).toThrow();
    expect(() => money(10, "US")).toThrow();
  });

  it("converts major units without float drift", () => {
    expect(fromMajor(19.99, "USD").minorUnits).toBe(1999);
    expect(totalMoney([money(1, "USD"), money(2, "USD")], "USD").minorUnits).toBe(3);
  });

  it("refuses to add across currencies", () => {
    expect(() => addMoney(money(1, "USD"), money(1, "EUR"))).toThrow();
  });

  it("totals an empty list as zero in the requested currency", () => {
    expect(totalMoney([], "INR")).toEqual({ minorUnits: 0, currency: "INR" });
  });
});

describe("result", () => {
  it("partitions instead of silently dropping failures", () => {
    const { values, errors } = partitionResults([ok(1), err("boom"), ok(2)]);
    expect(values).toEqual([1, 2]);
    expect(errors).toEqual(["boom"]);
  });
});

describe("clock", () => {
  it("computes staleness against an injected clock", () => {
    const clock = fixedClock("2026-12-25T00:00:00.000Z");
    expect(isStale("2026-12-20T00:00:00.000Z", 15, clock)).toBe(false);
    expect(isStale("2026-06-01T00:00:00.000Z", 15, clock)).toBe(true);
  });

  it("treats exactly the maximum age as still fresh", () => {
    const clock = fixedClock("2026-12-25T00:00:00.000Z");
    expect(isStale("2026-12-10T00:00:00.000Z", 15, clock)).toBe(false);
    expect(isStale("2026-12-09T23:59:59.000Z", 15, clock)).toBe(true);
  });

  it("rejects a malformed fixed time rather than defaulting to now", () => {
    expect(() => fixedClock("not-a-date")).toThrow();
  });
});
