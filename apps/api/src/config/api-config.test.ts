import { describe, expect, it } from "vitest";
import { ApiConfigError, loadApiConfig, nestLogLevels } from "./api-config";

const base = { NODE_ENV: "test" } as const;

describe("api configuration", () => {
  it("takes safe development defaults", () => {
    const config = loadApiConfig({});
    expect(config.nodeEnv).toBe("development");
    expect(config.host).toBe("127.0.0.1");
    expect(config.port).toBe(3001);
    expect(config.logLevel).toBe("debug");
    expect(config.bodyLimitBytes).toBe(512 * 1024);
    expect(config.trustProxy).toBe(false);
    expect(config.allowedOrigins).toContain("http://localhost:3000");
  });

  it("refuses to guess a production port or host", () => {
    const config = loadApiConfig({ NODE_ENV: "production", API_ALLOWED_ORIGINS: "https://app.scalevia.example" });
    expect(config.port).toBe(8080);
    expect(config.host).toBe("0.0.0.0");
  });

  it("requires production to name its origins", () => {
    expect(() => loadApiConfig({ NODE_ENV: "production" })).toThrow(ApiConfigError);
    expect(() => loadApiConfig({ NODE_ENV: "production" })).toThrow(/API_ALLOWED_ORIGINS is required/);
  });

  it("refuses a wildcard origin in production", () => {
    expect(() =>
      loadApiConfig({ NODE_ENV: "production", API_ALLOWED_ORIGINS: "*" }),
    ).toThrow(/may not contain "\*"/);
  });

  it("normalises an origin to scheme, host and port", () => {
    const config = loadApiConfig({ API_ALLOWED_ORIGINS: "HTTPS://App.Example:8443/" });
    expect(config.allowedOrigins).toEqual(["https://app.example:8443"]);
  });

  it("rejects an origin with a path rather than silently truncating it", () => {
    expect(() => loadApiConfig({ API_ALLOWED_ORIGINS: "https://other.example/dashboard" })).toThrow(
      /no path, query or fragment/,
    );
  });

  it("rejects a non-origin value", () => {
    expect(() => loadApiConfig({ API_ALLOWED_ORIGINS: "app.example" })).toThrow(/must be absolute/);
  });

  it.each(["0a", "-1", "70000", "3000.5"])("rejects port %s", (port) => {
    expect(() => loadApiConfig({ API_PORT: port })).toThrow(/API_PORT/);
  });

  it("accepts port 0 for an ephemeral bind", () => {
    expect(loadApiConfig({ API_PORT: "0" }).port).toBe(0);
  });

  it("refuses a header name that could split a response", () => {
    expect(() => loadApiConfig({ API_REQUEST_ID_HEADER: "x-request-id\r\nSet-Cookie: a=b" })).toThrow(
      /API_REQUEST_ID_HEADER/,
    );
    expect(() => loadApiConfig({ API_REQUEST_ID_HEADER: "X Request Id" })).toThrow(/API_REQUEST_ID_HEADER/);
    expect(loadApiConfig({ API_REQUEST_ID_HEADER: "x-trace-id" }).requestIdHeader).toBe("x-trace-id");
  });

  it('refuses a truthy-looking value for API_TRUST_PROXY, because "1" is not obviously true', () => {
    expect(() => loadApiConfig({ API_TRUST_PROXY: "1" })).toThrow(/API_TRUST_PROXY/);
    expect(() => loadApiConfig({ API_TRUST_PROXY: "yes" })).toThrow(/API_TRUST_PROXY/);
    expect(loadApiConfig({ API_TRUST_PROXY: "true" }).trustProxy).toBe(true);
  });

  it("refuses a body limit large enough to be an outage", () => {
    expect(() => loadApiConfig({ API_BODY_LIMIT_KB: "99999" })).toThrow(/API_BODY_LIMIT_KB/);
    expect(loadApiConfig({ API_BODY_LIMIT_KB: "64" }).bodyLimitBytes).toBe(64 * 1024);
  });

  it("refuses an unknown NODE_ENV or log level instead of defaulting them", () => {
    expect(() => loadApiConfig({ NODE_ENV: "prod" })).toThrow(/NODE_ENV/);
    expect(() => loadApiConfig({ API_LOG_LEVEL: "trace" })).toThrow(/API_LOG_LEVEL/);
  });

  it("treats whitespace-only values as unset", () => {
    expect(loadApiConfig({ API_VERSION: "   " }).version).toBe("0.0.0");
  });

  it("turns silent into no logger at all", () => {
    expect(nestLogLevels("silent")).toBe(false);
    expect(nestLogLevels("error")).toEqual(["error"]);
  });
});
