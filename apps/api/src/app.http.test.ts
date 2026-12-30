import { closeDatabase, createDatabase, probeDatabase } from "@scalevia/database";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "@scalevia/database/testing";
import { createConnection } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiApp } from "./bootstrap";
import { loadApiConfig, type ApiConfig } from "./config/api-config";
import type { ReadinessProbe } from "./health/readiness";
import { refusingDatabase, testVerifier } from "./test-support";

/**
 * The API over real HTTP.
 *
 * Booted on port 127.0.0.1:0 and driven with `fetch`, so what is asserted is the response a browser or the
 * desktop shell would actually receive — headers, status code and body shape included. A unit test on the
 * controller would happily pass while the framework produced something else.
 */
loadEnvFile();
const liveDatabase = databaseConfigured();
warnWithoutDatabase("api-http", "readiness against the real database");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const LEAKY_DETAIL = "connect ECONNREFUSED postgres://scalevia:hunter2@db.internal:5432/postgres";

/**
 * Writes a request that `fetch` refuses to build, then returns the response bytes.
 *
 * Repeated header lines are the case that matters: they make `req.headers` an array, and an implementation
 * that echoes what it found would throw inside `setHeader`. CRLF injection cannot be tested this way —
 * the parser splits it into another header line, so it never arrives as a value.
 */
const sendRaw = (port: number, headers: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ port, host: "127.0.0.1" }, () => {
      socket.write(
        `GET /health HTTP/1.1\r\nhost: 127.0.0.1\r\nconnection: close\r\n${headers.join("\r\n")}\r\n\r\n`,
      );
    });
    let response = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("the server sent nothing back to the raw request"));
    }, 4_000);
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      response += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(response);
    });
  });

const testConfig = (overrides: Partial<Record<string, string>> = {}): ApiConfig =>
  loadApiConfig({
    NODE_ENV: "test",
    API_LOG_LEVEL: "silent",
    API_PORT: "0",
    API_HOST: "127.0.0.1",
    API_BODY_LIMIT_KB: "1",
    API_ALLOWED_ORIGINS: "http://localhost:3000",
    ...overrides,
  });

const failingProbes: readonly ReadinessProbe[] = [
  {
    name: "database",
    check: () => {
      throw Object.assign(new Error(LEAKY_DETAIL), { code: "ECONNREFUSED" });
    },
  },
];

type BootedApp = Awaited<ReturnType<typeof createApiApp>>;

const boot = async (
  probes: readonly ReadinessProbe[],
  overrides?: Partial<Record<string, string>>,
): Promise<{ app: BootedApp; base: string; port: number }> => {
  const app = await createApiApp({
    config: testConfig(overrides),
    probes,
    verifier: testVerifier(),
    // Every route this suite hits is public or rejected before routing, so nothing here may query. The
    // handle refuses to; a 500 anywhere below is that refusal showing up.
    database: refusingDatabase().database,
  });
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  return { app, base, port: Number(new URL(base).port) };
};

describe("api over http", () => {
  let app: BootedApp;
  let base = "";
  let port = 0;

  beforeAll(async () => {
    const booted = await boot(failingProbes);
    app = booted.app;
    base = booted.base;
    port = booted.port;
  });

  afterAll(async () => {
    await app?.close();
  });

  it("answers liveness without consulting anything", async () => {
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "ok",
      service: "scalevia-signal-api",
      version: "0.0.0",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    // Nest's platform leaves this on unless it is switched off; it advertises the stack to a scanner.
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("carries a request id on every response", async () => {
    const response = await fetch(`${base}/health`);
    expect(response.headers.get("x-request-id")).toMatch(UUID);
  });

  it("echoes a caller-supplied id it can safely repeat", async () => {
    const response = await fetch(`${base}/health`, { headers: { "x-request-id": "ui-attempt-9" } });
    expect(response.headers.get("x-request-id")).toBe("ui-attempt-9");
  });

  it.each([
    "abc def",
    "abc<x>",
    "aébc",
    "x".repeat(200),
  ])("mints its own id instead of repeating %s", async (value) => {
    const response = await fetch(`${base}/health`, { headers: { "x-request-id": value } });
    const echoed = response.headers.get("x-request-id") ?? "";
    expect(echoed).not.toContain(value.slice(0, 12));
    expect(echoed).toMatch(UUID);
  });

  it("gives one id to a request that claims two, and repeats none of them", async () => {
    const raw = await sendRaw(port, ["x-request-id: a-first", "x-request-id: b-second"]);
    expect(raw.slice(0, 8)).toBe("HTTP/1.1");

    const ids = raw.split("\r\n").filter((line) => line.toLowerCase().startsWith("x-request-id:"));
    // Two ids cannot both be right, and handing an array to setHeader would fail the request outright.
    expect(ids).toHaveLength(1);
    expect(ids[0]?.replace(/^x-request-id:\s*/i, "")).toMatch(UUID);
    expect(raw).not.toContain("a-first");
    expect(raw).not.toContain("b-second");
  });

  it("reports degraded readiness as 503, with a code but not the reason", async () => {
    const response = await fetch(`${base}/ready`);
    expect(response.status).toBe(503);
    const body = (await response.json()) as {
      status: string;
      checks: { name: string; ok: boolean; detailCode?: string }[];
    };
    expect(body.status).toBe("degraded");
    expect(body.checks[0]).toMatchObject({ name: "database", ok: false, detailCode: "unreachable" });

    const text = JSON.stringify(body);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("db.internal");
  });

  it("answers an unknown route with the envelope rather than an HTML page", async () => {
    const response = await fetch(`${base}/nope`);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = (await response.json()) as { error: { code: string; requestId: string; retryable: boolean } };
    expect(body.error.code).toBe("not_found");
    expect(body.error.retryable).toBe(false);
    expect(body.error.requestId).toBe(response.headers.get("x-request-id"));
  });

  it("rejects a body larger than the configured limit through the same envelope", async () => {
    const response = await fetch(`${base}/ready`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ blob: "x".repeat(4_000) }),
    });
    // The parser rejects this before the router ever matches a route, so the envelope has to survive that
    // path — this is a client mistake, not a missing endpoint.
    expect(response.status).toBe(413);
    const body = (await response.json()) as {
      error: { code: string; requestId: string; retryable: boolean };
    };
    expect(body.error.code).toBe("payload_too_large");
    expect(body.error.retryable).toBe(false);
    expect(body.error.requestId).toBe(response.headers.get("x-request-id"));
  });

  it("answers malformed JSON with a 400 rather than an HTML error page", async () => {
    const response = await fetch(`${base}/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a": ',
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "invalid_json" },
    });
  });

  /**
   * A refusal is the response a cache must not keep.
   *
   * Each handler marks its own success body `no-store`, and the exception filter marks everything it turns into
   * a response — which is the only place that can also cover a request that never reached a handler. Four shapes
   * are driven here because three of them are decided before routing: a readiness 503 a client is told to retry,
   * a 404 for a path that does not exist, a 413 from the body parser, and a 400 from the JSON parser. A cached
   * 401 keeps a working session signed out and a cached 404 turns a re-opened link into a permanent "no such
   * campaign", so the rule belongs to the process rather than to the handlers that remembered it.
   */
  it("refuses to be cached on every failure shape, including the ones decided before routing", async () => {
    const refusals = await Promise.all([
      fetch(`${base}/ready`),
      fetch(`${base}/nope`),
      fetch(`${base}/ready`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ blob: "x".repeat(4_000) }),
      }),
      fetch(`${base}/health`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"a": ',
      }),
    ]);
    expect(refusals.map((response) => response.status)).toEqual([503, 404, 413, 400]);
    for (const response of refusals) {
      expect(response.headers.get("cache-control"), `${response.status} response`).toContain("no-store");
    }
  });

  it("answers a preflight only for an origin on the list", async () => {
    const allowed = await fetch(`${base}/health`, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "GET",
      },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");

    const refused = await fetch(`${base}/health`, {
      method: "OPTIONS",
      headers: {
        origin: "http://evil.example",
        "access-control-request-method": "GET",
      },
    });
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe.skipIf(!liveDatabase)("api readiness against the real database", () => {
  let app: BootedApp;
  let base = "";
  let database: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    database = createDatabase();
    // Warm the pool before asking `/ready` about it. The probe answers in 2s or reports `timeout`, and
    // acquiring the *first* connection to the Mumbai pooler can take longer than that while eight live
    // suites are holding theirs — so without this line the test asserts how busy the pooler is instead of
    // what it claims to: that the API reports ready when the database answers. The hook budget (60s) is
    // where that waiting belongs; if the database is genuinely unreachable, this call fails here with the
    // connection error rather than below as a 503.
    await probeDatabase(database);
    const booted = await boot([{ name: "database", check: () => probeDatabase(database) }]);
    app = booted.app;
    base = booted.base;
  });

  afterAll(async () => {
    await app?.close();
    if (database !== undefined) await closeDatabase(database);
  });

  it("says ready when Supabase answers", async () => {
    const response = await fetch(`${base}/ready`);
    const body = (await response.json()) as {
      status: string;
      checks: { name: string; ok: boolean; durationMs: number }[];
    };
    expect(response.status, `readiness answered ${JSON.stringify(body)}`).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.checks[0]?.name).toBe("database");
    expect(body.checks[0]?.ok).toBe(true);
  });
});
