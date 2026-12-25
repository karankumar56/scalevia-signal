import { err, ok } from "@scalevia/shared";
import type { Result } from "@scalevia/shared";
import { validatePolicy } from "./policy";
import type { SourcePolicy } from "./policy";

/** Read-only view, so a repository or exporter cannot add policies at runtime. */
export interface PolicyLookup {
  has(connectorId: string): boolean;
  /** Lookup by connector id — what a running connector knows about itself. */
  get(connectorId: string): SourcePolicy | undefined;
  /** Lookup by policy id — what `ConnectorDescriptor.policyId` and stored rows reference. */
  byId(policyId: string): SourcePolicy | undefined;
  list(): readonly SourcePolicy[];
}

export interface PolicyRegistry extends PolicyLookup {
  register(policy: SourcePolicy): void;
  /** Throws when unregistered: a connector must never run unpoliced. */
  require(connectorId: string): SourcePolicy;
}

/**
 * Both failures are programmer errors at wiring time, so they surface as throws
 * during boot rather than as a request-time denial that a retry loop could swallow.
 */
export class PolicyRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyRegistrationError";
  }
}

export class ConnectorWithoutPolicyError extends Error {
  constructor(connectorId: string) {
    super(
      `connector "${connectorId}" has no registered SourcePolicy; refusing to run an unpoliced connector (§17: every connector declares collect/process/display/store/export/share/retain)`,
    );
    this.name = "ConnectorWithoutPolicyError";
  }
}

export const createPolicyRegistry = (
  initialPolicies: readonly SourcePolicy[] = [],
): PolicyRegistry => {
  const byConnectorId = new Map<string, SourcePolicy>();
  const byPolicyId = new Map<string, SourcePolicy>();

  const register = (policy: SourcePolicy): void => {
    // The registry is the enforcement boundary for data that reached TypeScript
    // from JSON or the database, where the literal types cannot help.
    const validation = validatePolicy(policy);
    if (!validation.ok) {
      throw new PolicyRegistrationError(
        `policy ${String(policy?.id)} rejected:\n  - ${validation.error.join("\n  - ")}`,
      );
    }
    if (byConnectorId.has(policy.connectorId)) {
      const existing = byConnectorId.get(policy.connectorId);
      throw new PolicyRegistrationError(
        `connector "${policy.connectorId}" already has policy ${String(existing?.id)}; a connector resolves to exactly one policy`,
      );
    }
    if (byPolicyId.has(policy.id)) {
      throw new PolicyRegistrationError(`policy id "${policy.id}" is already registered`);
    }
    byConnectorId.set(policy.connectorId, policy);
    byPolicyId.set(policy.id, policy);
  };

  const registry: PolicyRegistry = {
    has: (connectorId) => byConnectorId.has(connectorId),
    get: (connectorId) => byConnectorId.get(connectorId),
    byId: (policyId) => byPolicyId.get(policyId),
    list: () => [...byPolicyId.values()],
    register,
    require: (connectorId) => {
      const policy = byConnectorId.get(connectorId);
      if (policy === undefined) throw new ConnectorWithoutPolicyError(connectorId);
      return policy;
    },
  };

  for (const policy of initialPolicies) register(policy);
  return registry;
};

/**
 * Startup gate: every connector the registry advertises must resolve to a policy.
 * The missing ids come back in order so the operator sees the whole gap at once.
 */
export const assertAllConnectorsPoliced = (
  connectorIds: readonly string[],
  registry: PolicyLookup,
): Result<true, string[]> => {
  const unpoliced = connectorIds.filter((connectorId) => !registry.has(connectorId));
  return unpoliced.length === 0 ? ok<true>(true) : err(unpoliced);
};
