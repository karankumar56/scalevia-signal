import { err, ok, systemClock, type Clock, type Result } from "@scalevia/shared";
import type { ConnectorState } from "@scalevia/schemas";
import type { ConnectorDescriptor, HealthReport } from "./connector";
import type { ConnectorFailure, SourceConnector } from "./interface";

/**
 * Registry of connectors and, more importantly, of what has actually been observed
 * about them (docs/PRODUCT-SPECIFICATION.md §5.1, docs/research-engine.md "Connector
 * contract"). A connector's own `descriptor.state` is its self-declaration at
 * construction; the registry keeps the authoritative state derived from real
 * `probe()` calls and real failures, so the UI can never be told a source is
 * connected on a claim.
 */

/** States that let a connector be used by a campaign right now. */
const USABLE: readonly ConnectorState[] = ["connected", "active"];

export interface ConnectorEntry {
  connector: SourceConnector;
  /** Observed view: the declared descriptor with state/probe facts applied. */
  descriptor: ConnectorDescriptor;
  lastProbedAt: string | null;
  lastError: string | null;
  /** Has a live probe ever returned reachable *and* authenticated? */
  probePassed: boolean;
  /** Set by `disable()`, the emergency source switch (docs/security.md). */
  disabledReason: string | null;
  updatedAt: string;
}

export type RegisterErrorKind =
  | "duplicate_id"
  | "undeclared_state"
  | "never_probed"
  | "unknown_id"
  | "probe_mismatch"
  | "no_operations";

export interface RegisterError {
  kind: RegisterErrorKind;
  message: string;
  connectorId: string;
}

export interface ProductionViolation {
  connectorId: string;
  kind: "fixture_source" | "not_connected";
  detail: string;
}

const error = (kind: RegisterErrorKind, connectorId: string, message: string): RegisterError => ({
  kind,
  message,
  connectorId,
});

export class ConnectorRegistry {
  readonly #entries = new Map<string, ConnectorEntry>();
  readonly #clock: Clock;

  constructor(clock: Clock = systemClock) {
    this.#clock = clock;
  }

  /**
   * Registers a connector. Refuses to carry a `connected`/`active` state that no
   * probe has ever earned: the descriptor's own `lastProbedAt` must be a real
   * timestamp, because "planned" and "working" must not look the same in the UI.
   */
  register(connector: SourceConnector): Result<ConnectorEntry, RegisterError> {
    const declared = connector.descriptor;
    if (declared.operations.length === 0) {
      return err(error("no_operations", declared.id, `connector ${declared.id} declares no operations`));
    }
    if (this.#entries.has(declared.id)) {
      return err(error("duplicate_id", declared.id, `connector ${declared.id} is already registered`));
    }
    const claimsUsable = USABLE.includes(declared.state);
    if (claimsUsable && declared.lastProbedAt === null) {
      return err(
        error(
          "never_probed",
          declared.id,
          `connector ${declared.id} declares "${declared.state}" but has never passed a probe`,
        ),
      );
    }
    const entry: ConnectorEntry = {
      connector,
      descriptor: { ...declared },
      lastProbedAt: declared.lastProbedAt,
      lastError: declared.lastError,
      // A pre-existing timestamp alone is not proof: state must come from this
      // registry's own `markResult`, so a fresh registration starts unproven.
      probePassed: false,
      disabledReason: null,
      updatedAt: this.#clock.nowIso(),
    };
    this.#entries.set(declared.id, entry);
    if (claimsUsable) {
      // Same rule, applied on the way in: downgrade to what is actually known.
      return ok(this.#mark(declared.id, "available", "no probe has run through this registry yet"));
    }
    return ok(entry);
  }

  #mark(
    id: string,
    state: ConnectorState,
    lastError: string | null,
    /** A real probe timestamp; `undefined` means "no probe happened, keep as is". */
    probedAt?: string,
  ): ConnectorEntry {
    const entry = this.#entries.get(id);
    if (entry === undefined) throw new Error(`registry entry ${id} vanished`);
    const at = probedAt ?? entry.lastProbedAt;
    entry.descriptor = { ...entry.descriptor, state, lastProbedAt: at, lastError };
    entry.lastProbedAt = at;
    entry.lastError = lastError;
    entry.updatedAt = this.#clock.nowIso();
    return entry;
  }

  list(): ConnectorDescriptor[] {
    return [...this.#entries.values()].map((entry) => ({ ...entry.descriptor }));
  }

  entries(): ConnectorEntry[] {
    return [...this.#entries.values()];
  }

  ids(): string[] {
    return [...this.#entries.keys()];
  }

  get(id: string): SourceConnector | null {
    return this.#entries.get(id)?.connector ?? null;
  }

  descriptorOf(id: string): ConnectorDescriptor | null {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : { ...entry.descriptor };
  }

  stateOf(id: string): ConnectorState | null {
    return this.#entries.get(id)?.descriptor.state ?? null;
  }

  has(id: string): boolean {
    return this.#entries.has(id);
  }

  remove(id: string): boolean {
    return this.#entries.delete(id);
  }

  /**
   * Applies the facts from a real probe. States are derived, never accepted from
   * the connector: unreachable becomes `temporarily_unavailable`, reachable but
   * unauthenticated becomes `requires_credentials`, and only a probe that passed
   * makes `connected` possible.
   */
  markResult(id: string, health: HealthReport): Result<ConnectorEntry, RegisterError> {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return err(error("unknown_id", id, `no connector registered as ${id}`));
    }
    if (health.connectorId !== id) {
      return err(
        error("probe_mismatch", id, `probe reported ${health.connectorId} for connector ${id}`),
      );
    }
    if (entry.disabledReason !== null || entry.descriptor.state === "disabled") {
      // The emergency switch outranks a healthy probe; re-enabling is an
      // operator action, not something a background probe may undo.
      entry.lastError = health.message;
      entry.descriptor = { ...entry.descriptor, lastError: health.message };
      return ok(entry);
    }

    const state: ConnectorState = !health.reachable
      ? "temporarily_unavailable"
      : !health.authenticated
        ? "requires_credentials"
        : "connected";
    entry.probePassed = health.reachable && health.authenticated;
    return ok(
      this.#mark(id, state, entry.probePassed ? null : health.message, health.probedAt),
    );
  }

  /** Records what a real call reported, so health reflects facts rather than intent. */
  markFailure(id: string, failure: ConnectorFailure): Result<ConnectorEntry, RegisterError> {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return err(error("unknown_id", id, `no connector registered as ${id}`));
    }
    const state: ConnectorState =
      failure.kind === "credential_missing"
        ? "requires_credentials"
        : failure.kind === "rate_limited"
          ? "rate_limited"
          : failure.kind === "rejected_by_policy"
            ? "restricted_by_source_policy"
            : failure.kind === "cancelled"
              ? entry.descriptor.state
              : "temporarily_unavailable";
    if (failure.kind === "cancelled") return ok(entry);
    return ok(this.#mark(id, state, failure.message));
  }

  /**
   * Connectors that can run `operation` right now: the operation must be declared
   * by that connector, and its observed state must be usable. A connector that has
   * never passed a live probe is excluded even if its descriptor claims otherwise.
   */
  enabledFor(operation: string): SourceConnector[] {
    return [...this.#entries.values()]
      .filter(
        (entry) =>
          entry.descriptor.operations.includes(operation) &&
          USABLE.includes(entry.descriptor.state) &&
          entry.probePassed,
      )
      .map((entry) => entry.connector);
  }

  /** Emergency source disable: stops selection immediately and records the reason. */
  disable(id: string, reason: string): Result<ConnectorEntry, RegisterError> {
    const entry = this.#entries.get(id);
    if (entry === undefined) return err(error("unknown_id", id, `no connector registered as ${id}`));
    entry.disabledReason = reason;
    entry.probePassed = false;
    return ok(this.#mark(id, "disabled", reason));
  }

  /** Operator re-enable. Returns to `available`, not `connected`: that needs a probe. */
  enable(id: string): Result<ConnectorEntry, RegisterError> {
    const entry = this.#entries.get(id);
    if (entry === undefined) return err(error("unknown_id", id, `no connector registered as ${id}`));
    entry.disabledReason = null;
    entry.probePassed = false;
    return ok(this.#mark(id, "available", null));
  }

  /**
   * Production gate. Returns every connector that must not be used by a real
   * campaign: fixture sources and anything not actually connected. Called by the
   * configuration loader; a non-empty violation list means the process must refuse
   * to start research.
   */
  assertProductionReady(): Result<true, ProductionViolation[]> {
    const violations: ProductionViolation[] = [];
    for (const entry of this.#entries.values()) {
      if (entry.descriptor.kind === "fixture") {
        violations.push({
          connectorId: entry.descriptor.id,
          kind: "fixture_source",
          detail: "fixture connectors serve canned data and must never run in production",
        });
      }
      if (!USABLE.includes(entry.descriptor.state) || !entry.probePassed) {
        violations.push({
          connectorId: entry.descriptor.id,
          kind: "not_connected",
          detail: `state is "${entry.descriptor.state}"${entry.probePassed ? "" : " and no live probe has passed"}`,
        });
      }
    }
    return violations.length === 0 ? ok(true) : err(violations);
  }
}
