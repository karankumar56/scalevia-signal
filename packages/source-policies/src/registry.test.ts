import { describe, expect, it } from "vitest";
import {
  assertAllConnectorsPoliced,
  ConnectorWithoutPolicyError,
  createPolicyRegistry,
  PolicyRegistrationError,
} from "./registry";
import { derivePresetForConnector, policyPresets } from "./presets";
import type { SourcePolicy } from "./policy";

const search = policyPresets["search-default"];
const crawl = policyPresets["crawl-default"];

describe("PolicyRegistry", () => {
  it("resolves a policy by connector id and by policy id", () => {
    const registry = createPolicyRegistry([search]);
    expect(registry.get("search-default")?.id).toBe("search-default");
    expect(registry.byId("search-default")).toBe(search);
    expect(registry.has("nope")).toBe(false);
    expect(registry.list()).toHaveLength(1);
  });

  it("require() throws so an unpoliced connector can never run", () => {
    const registry = createPolicyRegistry([search]);
    expect(() => registry.require("crawl-default")).toThrow(ConnectorWithoutPolicyError);
    expect(() => registry.require("crawl-default")).toThrow(/refusing to run an unpoliced connector/);
    expect(registry.require("search-default")).toBe(search);
  });

  it("refuses to register a policy that switches off robots.txt", () => {
    const registry = createPolicyRegistry();
    const smuggled = { ...crawl, id: "evil", connectorId: "evil", robotsMustBeHonored: false } as SourcePolicy;
    expect(() => registry.register(smuggled)).toThrow(PolicyRegistrationError);
    expect(registry.has("evil")).toBe(false);
  });

  it("refuses third-party resale declared through an untyped path", () => {
    const registry = createPolicyRegistry();
    const smuggled = {
      ...crawl,
      id: "reseller",
      connectorId: "reseller",
      share: { permittedWithCustomer: true, permittedWithThirdParties: true },
    } as unknown as SourcePolicy;
    expect(() => registry.register(smuggled)).toThrow(/resale/);
  });

  it("keeps one connector bound to exactly one policy", () => {
    const registry = createPolicyRegistry([search]);
    expect(() => registry.register({ ...search, id: "search-alt" })).toThrow(/already has policy/);
  });

  it("keeps a policy id unique across connectors", () => {
    const registry = createPolicyRegistry([search]);
    expect(() => registry.register({ ...crawl, id: "search-default" })).toThrow(/already registered/);
  });

  it("hands out copies, so a caller cannot widen the registry through list()", () => {
    const registry = createPolicyRegistry([search]);
    const listed = registry.list() as SourcePolicy[];
    listed.push(crawl);
    expect(registry.list()).toHaveLength(1);
  });
});

describe("assertAllConnectorsPoliced", () => {
  it("fails for a connector with no policy and lists every gap", () => {
    const registry = createPolicyRegistry([search]);
    const result = assertAllConnectorsPoliced(["search-default", "brave-search", "common-crawl"], registry);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toEqual(["brave-search", "common-crawl"]);
  });

  it("passes when each connector resolves, including derived presets", () => {
    const registry = createPolicyRegistry([
      derivePresetForConnector("search-default", "brave-search"),
      derivePresetForConnector("dataset-default", "common-crawl"),
    ]);
    const result = assertAllConnectorsPoliced(["brave-search", "common-crawl"], registry);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(true);
  });

  it("treats an empty connector list as satisfied, not as a failure", () => {
    expect(assertAllConnectorsPoliced([], createPolicyRegistry()).ok).toBe(true);
  });
});
