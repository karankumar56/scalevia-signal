import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixedClock } from "@scalevia/shared";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizedQuerySchema, type NormalizedQuery } from "./connector";
import { ConnectorRegistry } from "./registry";
import { FixtureConnector, fixtureUrl } from "./fixture";

let directory = "";

const query = (overrides: Partial<NormalizedQuery> = {}): NormalizedQuery =>
  normalizedQuerySchema.parse({
    text: "roofing",
    country: "GB",
    language: "en",
    limit: 10,
    variant: null,
    ...overrides,
  });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "scalevia-fixtures-"));
  await writeFile(
    join(directory, "acme-roofing.html"),
    "<html><body><h1>Acme Roofing</h1><a href=\"mailto:hello@acme.example\">hello@acme.example</a></body></html>",
  );
  await writeFile(
    join(directory, "acme-roofing.json"),
    JSON.stringify({
      name: "Acme Roofing Ltd",
      websiteUrl: "https://acme-roofing.example",
      country: "GB",
      city: "Manchester",
      email: "hello@acme.example",
      keywords: ["roofing", "contractor"],
      description: "Roofing contractor in Manchester.",
    }),
  );
  await writeFile(join(directory, "orphan-page.html"), "<html><body>no sidecar here</body></html>");
});

afterAll(async () => {
  if (directory !== "") await rm(directory, { recursive: true, force: true });
});

const connector = (): FixtureConnector =>
  new FixtureConnector({ directory, id: "local-fixtures", clock: fixedClock("2026-12-25T10:00:00.000Z") });

describe("FixtureConnector", () => {
  it("declares itself a fixture that has not been probed", () => {
    const descriptor = connector().descriptor;
    expect(descriptor.kind).toBe("fixture");
    expect(descriptor.state).toBe("available");
    expect(descriptor.lastProbedAt).toBeNull();
  });

  it("probes the real filesystem rather than claiming health", async () => {
    const report = await connector().probe();
    expect(report.reachable).toBe(true);
    expect(report.authenticated).toBe(true);
    expect(report.message).toContain("1 with a candidate sidecar");
    expect(report.operationsVerified).toEqual(["web_search", "fetch_page"]);

    const missing = new FixtureConnector({ directory: join(directory, "does-not-exist") });
    const unhappy = await missing.probe();
    expect(unhappy.reachable).toBe(false);
    expect(unhappy.authenticated).toBe(false);
  });

  it("serves only pages that actually carry candidate data", async () => {
    const result = await connector().execute("web_search", query(), new AbortController().signal);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidates).toHaveLength(1);
    const [candidate] = result.value.candidates;
    expect(candidate?.name).toBe("Acme Roofing Ltd");
    expect(candidate?.email).toBe("hello@acme.example");
    // Fields the sidecar never carried stay null rather than being filled in.
    expect(candidate?.region).toBeNull();
    expect(candidate?.phone).toBeNull();
    expect(candidate?.sourceUrl).toBe(fixtureUrl("acme-roofing.html"));
    expect(candidate?.sourceKind).toBe("fixture");
    expect(result.value.unitsConsumed).toBe(1);
    expect(result.value.truncated).toBe(false);
  });

  it("honours the query limit and reports truncation", async () => {
    await writeFile(join(directory, "second-roofing.json"), JSON.stringify({ name: "Second Roofing" }));
    await writeFile(join(directory, "second-roofing.html"), "<html>second</html>");
    const result = await connector().execute("web_search", query({ limit: 1 }), new AbortController().signal);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.candidates).toHaveLength(1);
      expect(result.value.truncated).toBe(true);
    }
    await rm(join(directory, "second-roofing.json"));
    await rm(join(directory, "second-roofing.html"));
  });

  it("refuses an operation it does not implement", async () => {
    const result = await connector().execute("enrich-company", query(), new AbortController().signal);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("unsupported_operation");
      expect(result.error.retryable).toBe(false);
    }
  });

  it("reads a page for extraction and refuses to leave the fixture directory", async () => {
    const page = await connector().readPage("acme-roofing.html");
    expect(page.ok).toBe(true);

    const escape = await connector().readPage("../../etc/passwd");
    expect(escape.ok).toBe(false);
    if (!escape.ok) expect(escape.error.kind).toBe("rejected_by_policy");
  });

  it("is still a production violation after a successful probe", async () => {
    const registry = new ConnectorRegistry(fixedClock("2026-12-25T10:00:00.000Z"));
    const fixture = connector();
    registry.register(fixture);
    registry.markResult("local-fixtures", await fixture.probe());
    expect(registry.stateOf("local-fixtures")).toBe("connected");

    const result = registry.assertProductionReady();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.some((entry) => entry.kind === "fixture_source")).toBe(true);
    }
    // And a real connector that has not been proven is listed too.
    expect(registry.enabledFor("web_search")).toHaveLength(1);
  });
});
