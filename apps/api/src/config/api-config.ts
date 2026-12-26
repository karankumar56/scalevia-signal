export type NodeEnv = "development" | "test" | "production";
export type LogLevel = "silent" | "error" | "warn" | "log" | "debug";

/** HTTP surface configuration only. Database settings belong to `@scalevia/database` and its own validator. */
export type ApiConfig = {
  readonly nodeEnv: NodeEnv;
  readonly port: number;
  readonly host: string;
  readonly allowedOrigins: readonly string[];
  readonly requestIdHeader: string;
  readonly logLevel: LogLevel;
  readonly bodyLimitBytes: number;
  readonly trustProxy: boolean;
  readonly service: string;
  readonly version: string;
};

/** Raised when the environment describes an API that must not start. */
export class ApiConfigError extends Error {
  override readonly name = "ApiConfigError";
}

type Env = Readonly<Record<string, string | undefined>>;

const NODE_ENVS: readonly string[] = ["development", "test", "production"];
const LOG_LEVELS: readonly string[] = ["silent", "error", "warn", "log", "debug"];

// A header name goes on the wire verbatim, so anything outside RFC 7230 token characters — notably CR and
// LF — would let a configured value inject headers into every response.
const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;

const read = (env: Env, key: string): string | undefined => {
  const value = env[key]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
};

const invalid = (key: string, received: string | undefined, expectation: string): never => {
  throw new ApiConfigError(`${key} is invalid: received ${JSON.stringify(received ?? "")}. ${expectation}`);
};

const parseBoolean = (key: string, value: string): boolean => {
  if (value === "true") return true;
  if (value === "false") return false;
  return invalid(key, value, 'Expected exactly "true" or "false"; a value like "1" or "yes" is refused so a typo cannot silently enable it.');
};

/**
 * Validates browser origins rather than accepting any string.
 *
 * `*` is rejected in production because the API is meant to authenticate with credentials, and a wildcard
 * that turns into a reflected `Access-Control-Allow-Origin` is the mistake that lets one tenant's browser
 * call the API on another's behalf. A path in an origin is meaningless in the header and usually a copy
 * paste from a URL bar, so it is refused rather than silently truncated.
 */
const parseOrigins = (raw: string | undefined, nodeEnv: NodeEnv): readonly string[] => {
  if (raw === undefined) {
    return nodeEnv === "production" ? [] : ["http://localhost:3000", "http://localhost:3001"];
  }
  const entries = raw.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    return nodeEnv === "production" ? [] : invalid("API_ALLOWED_ORIGINS", raw, "Expected a comma-separated origin list.");
  }
  return entries.map((entry) => {
    if (entry === "*") {
      if (nodeEnv === "production") {
        throw new ApiConfigError(
          'API_ALLOWED_ORIGINS may not contain "*" in production. Name the origins that are allowed to call this API.',
        );
      }
      return entry;
    }
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      return invalid("API_ALLOWED_ORIGINS", entry, "Each origin must be absolute, e.g. https://app.scalevia.example.");
    }
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
      return invalid("API_ALLOWED_ORIGINS", entry, "Give an origin (scheme + host + port) with no path, query or fragment.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return invalid("API_ALLOWED_ORIGINS", entry, "Only http and https origins are supported.");
    }
    return url.origin;
  });
};

const parsePort = (value: string | undefined, nodeEnv: NodeEnv): number => {
  if (value === undefined) return nodeEnv === "production" ? 8080 : 3001;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    return invalid("API_PORT", value, "Expected an integer between 0 and 65535. 0 binds an ephemeral port.");
  }
  return port;
};

const parseBodyLimit = (value: string | undefined): number => {
  if (value === undefined) return 512 * 1024;
  const kib = Number(value);
  if (!Number.isInteger(kib) || kib < 1 || kib > 8_192) {
    return invalid("API_BODY_LIMIT_KB", value, "Expected an integer from 1 to 8192 KiB. Larger bodies should be uploaded, not POSTed as JSON.");
  }
  return kib * 1024;
};

/**
 * Turns `process.env` into a validated configuration, or refuses to.
 *
 * Nothing here is mutated and no defaults are invented at request time: an API that starts with a vague
 * configuration is the one that later answers CORS preflights with a wildcard, or writes a header name
 * containing a newline. The checks that matter most are the two on origins and header names.
 */
export const loadApiConfig = (env: Env = process.env): ApiConfig => {
  const nodeEnvRaw = read(env, "NODE_ENV") ?? "development";
  if (!NODE_ENVS.includes(nodeEnvRaw)) {
    invalid("NODE_ENV", nodeEnvRaw, `Expected one of ${NODE_ENVS.join(", ")}.`);
  }
  const nodeEnv = nodeEnvRaw as NodeEnv;

  const logLevelRaw = read(env, "API_LOG_LEVEL") ?? (nodeEnv === "development" ? "debug" : "log");
  if (!LOG_LEVELS.includes(logLevelRaw)) {
    invalid("API_LOG_LEVEL", logLevelRaw, `Expected one of ${LOG_LEVELS.join(", ")}.`);
  }

  const requestIdHeader = read(env, "API_REQUEST_ID_HEADER") ?? "x-request-id";
  if (!HEADER_TOKEN.test(requestIdHeader)) {
    invalid(
      "API_REQUEST_ID_HEADER",
      requestIdHeader,
      "Expected an HTTP token of at most 64 characters; spaces and control characters are refused because the name is written to the response verbatim.",
    );
  }

  const allowedOrigins = parseOrigins(read(env, "API_ALLOWED_ORIGINS"), nodeEnv);
  if (nodeEnv === "production" && allowedOrigins.length === 0) {
    throw new ApiConfigError(
      "API_ALLOWED_ORIGINS is required in production. The web client and the desktop client each need their own origin listed.",
    );
  }

  const trustProxy = parseBoolean("API_TRUST_PROXY", read(env, "API_TRUST_PROXY") ?? "false");

  return {
    nodeEnv,
    port: parsePort(read(env, "API_PORT"), nodeEnv),
    host: read(env, "API_HOST") ?? (nodeEnv === "production" ? "0.0.0.0" : "127.0.0.1"),
    allowedOrigins,
    requestIdHeader,
    logLevel: logLevelRaw as LogLevel,
    bodyLimitBytes: parseBodyLimit(read(env, "API_BODY_LIMIT_KB")),
    trustProxy,
    service: read(env, "API_SERVICE_NAME") ?? "scalevia-signal-api",
    version: read(env, "API_VERSION") ?? "0.0.0",
  };
};

/** Nest's logger names its levels slightly differently; "silent" means no logger at all. */
export type NestLoggerLevel = "error" | "warn" | "log" | "debug" | "verbose" | "fatal";

export const nestLogLevels = (level: LogLevel): false | NestLoggerLevel[] =>
  level === "silent" ? false : [level];
