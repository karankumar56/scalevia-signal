import { describe, expect, it } from "vitest";
import { err, fixedClock } from "@scalevia/shared";
import type { ConnectorDescriptor, HealthReport } from "./connector";
import { failure, type ConnectorFailure, type SourceConnector } from "./interface";
import { ConnectorRegistry } from "./registry";

const base: ConnectorDescriptor = {
  id: "stub-search",
  provider: "stub",
  kind: "search",
  operations: ["web_search"],
  countries: ["*"],
  rateLimitPerMinute: 60,
  dailyQuota: null,
  maxConcurrency: 2,
  costEstimate: { web_search: 5 },
  availableFields: ["name"],
  policyId: "stub-policy",
  state: "available",
  lastProbedAt: null,
  lastError: null,
};

const stub = (
  overrides: Partial<ConnectorDescriptor> = {},
  behaviour: {
    probe?: () => Promise<HealthReport>;
    execute?: () => Promise<{ ok: boolean }>;
  } = {},
): SourceConnector => ({
  descriptor: { ...base, ...overrides },
  probe:
    behaviour.probe ??
    (async () => ({
      connectorId: overrides.id ?? base.id,
      reachable: true,
      authenticated: true,
      latencyMs: 12,
      operationsVerified: overrides.operations ?? base.operations,
      message: "stub probe succeeded",
      probedAt: "2026-12-25T09:00:00.000Z",
    })),
  execute: async () => err(failure("unsupported_operation", "stub connectors do not execute")),
});

const health = (overrides: Partial<HealthReport> = {}): HealthReport => ({
  connectorId: overrides.connectorId ?? base.id,
  reachable: true,
  authenticated: true,
  latencyMs: 20,
  operationsVerified: ["web_search"],
  message: "healthy",
  probedAt: "2026-12-25T09:00:00.000Z",
  ...overrides,
});

describe("ConnectorRegistry registration", () => {
  it("refuses a connector that claims connected without ever probing", () => {
    const registry = new ConnectorRegistry();
    const result = registry.register(stub({ state: "connected", lastProbedAt: null }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("never_probed");
  });

  it("downgrades an unproven claim to available instead of trusting it", () => {
    const registry = new ConnectorRegistry();
    const entry = registry.register(
      stub({ state: "active", lastProbedAt: "2026-01-01T00:00:00.000Z" }),
    );
    expect(entry.ok).toBe(true);
    if (!entry.ok) return;
    expect(entry.value.descriptor.state).toBe("available");
    expect(registry.enabledFor("web_search")).toEqual([]);
  });

  it("rejects a duplicate id and a connector with no operations", () => {
    const registry = new ConnectorRegistry();
    expect(registry.register(stub()).ok).toBe(true);
    const duplicate = registry.register(stub());
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.kind).toBe("duplicate_id");
    const empty = registry.register(stub({ id: "no-ops", operations: [] }));
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.kind).toBe("no_operations");
  });
});

describe("ConnectorRegistry state from real calls", () => {
  it("only reports connected after a probe that reached and authenticated", () => {
    const registry = new ConnectorRegistry(fixedClock("2026-12-25T09:30:00.000Z"));
    registry.register(stub());
    expect(registry.stateOf(base.id)).toBe("available");

    registry.markResult(base.id, health({ reachable: false, message: "connection refused" }));
    expect(registry.stateOf(base.id)).toBe("temporarily_unavailable");
    expect(registry.descriptorOf(base.id)?.lastError).toBe("connection refused");

    registry.markResult(base.id, health({ authenticated: false, message: "no api key set" }));
    expect(registry.stateOf(base.id)).toBe("requires_credentials");
    expect(registry.enabledFor("web_search")).toEqual([]);

    registry.markResult(base.id, health());
    expect(registry.stateOf(base.id)).toBe("connected");
    expect(registry.descriptorOf(base.id)?.lastProbedAt).toBe("2026-12-25T09:00:00.000Z");
    expect(registry.enabledFor("web_search")).toHaveLength(1);
  });

  it("refuses a probe report that names a different connector", () => {
    const registry = new ConnectorRegistry();
    registry.register(stub());
    const result = registry.markResult(base.id, health({ connectorId: "someone-else" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("probe_mismatch");
  });

  it("filters by declared operation, not by wishful calling", () => {
    const registry = new ConnectorRegistry();
    registry.register(stub({ id: "crawler", operations: ["fetch_page"] }));
    registry.markResult("crawler", health({ connectorId: "crawler", operationsVerified: ["fetch_page"] }));
    expect(registry.enabledFor("fetch_page")).toHaveLength(1);
    expect(registry.enabledFor("web_search")).toHaveLength(0);
  });

  it.each([
    ["rate_limited", "rate_limited"],
    ["credential_missing", "requires_credentials"],
    ["rejected_by_policy", "restricted_by_source_policy"],
    ["unreachable", "temporarily_unavailable"],
  ] as const)("maps a %s failure to %s", (kind, state) => {
    const registry = new ConnectorRegistry();
    registry.register(stub());
    registry.markResult(base.id, health());
    const connectorFailure: ConnectorFailure = failure(kind, "observed in the wild", {
      retryable: kind === "rate_limited" || kind === "unreachable",
    });
    registry.markFailure(base.id, connectorFailure);
    expect(registry.stateOf(base.id)).toBe(state);
    expect(registry.enabledFor("web_search")).toHaveLength(0);
  });

  it("leaves state alone for a cancellation, which is our doing not the source's", () => {
    const registry = new ConnectorRegistry();
    registry.register(stub());
    registry.markResult(base.id, health());
    registry.markFailure(base.id, failure("cancelled", "user stopped the campaign"));
    expect(registry.stateOf(base.id)).toBe("connected");
  });

  it("keeps an emergency disable above a later healthy probe", () => {
    const registry = new ConnectorRegistry();
    registry.register(stub());
    registry.markResult(base.id, health());
    registry.disable(base.id, "provider terms changed on 2026-12-25");
    expect(registry.stateOf(base.id)).toBe("disabled");
    expect(registry.enabledFor("web_search")).toHaveLength(0);

    registry.markResult(base.id, health());
    expect(registry.stateOf(base.id)).toBe("disabled");

    // Re-enabling needs a fresh probe before the connector is usable again.
    registry.enable(base.id);
    expect(registry.stateOf(base.id)).toBe("available");
    expect(registry.enabledFor("web_search")).toHaveLength(0);
    registry.markResult(base.id, health());
    expect(registry.enabledFor("web_search")).toHaveLength(1);
  });
});

describe("ConnectorRegistry.assertProductionReady", () => {
  const connected = (id: string): SourceConnector => {
    const connector = stub({ id, kind: "search" });
    return connector;
  };

  it("lists a fixture connector as a violation even after a passing probe", () => {
    const registry = new ConnectorRegistry();
    registry.register(stub({ id: "local-fixtures", kind: "fixture" }));
    registry.markResult("local-fixtures", health({ connectorId: "local-fixtures" }));
    expect(registry.stateOf("local-fixtures")).toBe("connected");

    const result = registry.assertProductionReady();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const violations = result.error.filter((entry) => entry.connectorId === "local-fixtures");
      expect(violations.map((entry) => entry.kind)).toEqual(["fixture_source"]);
      expect(violations[0]?.detail).toContain("fixture");
    }
  });

  it("lists every connector that is not actually connected", () => {
    const registry = new ConnectorRegistry();
    registry.register(connected("good-search"));
    registry.register(connected("pending-search"));
    registry.markResult("good-search", health({ connectorId: "good-search" }));
    const result = registry.assertProductionReady();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.map((entry) => entry.connectorId)).toEqual(["pending-search"]);
      expect(result.error[0]?.detail).toContain("available");
    }
  });

  it("passes when every connector is connected and none is a fixture", () => {
    const registry = new ConnectorRegistry();
    registry.register(connected("good-search"));
    registry.markResult("good-search", health({ connectorId: "good-search" }));
    expect(registry.assertProductionReady().ok).toBe(true);
    expect(registry.list().map((descriptor) => descriptor.id)).toEqual(["good-search"]);
  });
});
