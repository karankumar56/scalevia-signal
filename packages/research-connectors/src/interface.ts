import type { Result } from "@scalevia/shared";
import type {
  ConnectorDescriptor,
  HealthReport,
  NormalizedQuery,
  NormalizedResult,
} from "./connector";

/**
 * The runtime half of the connector contract. `connector.ts` holds what a
 * connector *declares*; this file holds what it must *do*.
 *
 * Deliberately small: the registry knows nothing provider-specific, so a new
 * provider is added by implementing this interface, never by editing the
 * scheduler.
 */
export interface SourceConnector {
  readonly descriptor: ConnectorDescriptor;

  /**
   * A real credential + reachability check. Implementations must return facts
   * from an actual call: `reachable`/`authenticated` may not be assumed, and a
   * connector that has never passed `probe()` may not be presented as connected
   * (docs/research-engine.md, "Connector contract").
   */
  probe(): Promise<HealthReport>;

  /**
   * Performs `operation` and reports the usage that actually happened.
   * `operation` must be one of the slugs in `descriptor.operations`.
   */
  execute(
    operation: string,
    query: NormalizedQuery,
    signal: AbortSignal,
  ): Promise<Result<NormalizedResult, ConnectorFailure>>;
}

export type ConnectorFailureKind =
  | "credential_missing"
  | "rate_limited"
  | "unreachable"
  | "rejected_by_policy"
  | "timeout"
  | "oversized_response"
  | "unsupported_operation"
  | "provider_error"
  | "cancelled";

interface FailureFields {
  /** Human-readable reason; surfaced in the UI, never softened. */
  message: string;
  /** Whether repeating the same call could legitimately succeed. */
  retryable: boolean;
  /** Honour before retrying when the provider sent `Retry-After`. */
  retryAfterMs?: number;
  connectorId?: string;
  operation?: string;
}

/**
 * Discriminated by `kind`. Three kinds pin `retryable: false` in the type:
 * treating a credential gap, a policy refusal or an unsupported operation as
 * retryable is exactly how a crawler ends up hammering a provider, or retrying
 * a 403 with the auth header stripped to reach gated content.
 */
export type ConnectorFailure = FailureFields &
  (
    | { kind: "credential_missing"; retryable: false }
    | { kind: "rate_limited" }
    | { kind: "unreachable" }
    | { kind: "rejected_by_policy"; retryable: false }
    | { kind: "timeout" }
    | { kind: "oversized_response" }
    | { kind: "unsupported_operation"; retryable: false }
    | { kind: "provider_error" }
    | { kind: "cancelled"; retryable: false }
  );

export interface FailureOptions {
  retryable?: boolean;
  retryAfterMs?: number;
  connectorId?: string;
  operation?: string;
}

const NEVER_RETRYABLE: readonly ConnectorFailureKind[] = [
  "credential_missing",
  "rejected_by_policy",
  "unsupported_operation",
  "cancelled",
];

/**
 * The single place failures are built. The cast at the end only re-joins what
 * the runtime check below already guarantees: `NEVER_RETRYABLE` kinds come out
 * with `retryable: false` whatever the caller asked for.
 */
export const failure = (
  kind: ConnectorFailureKind,
  message: string,
  opts: FailureOptions = {},
): ConnectorFailure => {
  const pinned = NEVER_RETRYABLE.includes(kind);
  const retryable = pinned ? false : (opts.retryable ?? true);
  if (pinned && opts.retryable === true) {
    throw new Error(`connector failure "${kind}" must not be marked retryable`);
  }
  return {
    kind,
    message,
    retryable,
    ...(opts.retryAfterMs === undefined ? {} : { retryAfterMs: opts.retryAfterMs }),
    ...(opts.connectorId === undefined ? {} : { connectorId: opts.connectorId }),
    ...(opts.operation === undefined ? {} : { operation: opts.operation }),
  } as ConnectorFailure;
};

export const cancelled = (
  message = "operation aborted before completion",
  operation?: string,
): ConnectorFailure =>
  failure("cancelled", message, operation === undefined ? {} : { operation });

/** True when the failure means "stop using this source", not "try again". */
export const isTerminalForSource = (f: ConnectorFailure): boolean =>
  f.kind === "credential_missing" ||
  f.kind === "rejected_by_policy" ||
  f.kind === "unsupported_operation";
