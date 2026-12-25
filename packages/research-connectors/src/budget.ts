import { money, systemClock, type Clock, type Money, type Result, err, ok } from "@scalevia/shared";
import type { ConnectorFailure } from "./interface";

/**
 * Usage and spend accounting for one campaign (docs/research-engine.md, "Cost and
 * usage accounting"). Units and minor units are recorded per call, and the cap is
 * a hard stop: a crawl that would cross it is refused *before* the provider call,
 * because a spend limit checked afterwards is not a limit.
 */

export interface SpendInput {
  connectorId: string;
  operation: string;
  /** Provider-billed quantity: requests, results, records - whatever the plan says. */
  units: number;
  minorUnits: number;
}

export interface UsageRecord extends SpendInput {
  at: string;
  outcome: "used" | "failed";
  /** Set only for a failure, so the log explains the outcome without a join. */
  failureKind?: ConnectorFailure["kind"];
}

export interface UsageTotals {
  calls: number;
  failures: number;
  units: number;
  minorUnits: number;
}

export interface BudgetSnapshot {
  currency: string;
  capMinorUnits: number;
  spentMinorUnits: number;
  remainingMinorUnits: number;
  capExceeded: boolean;
  halted: boolean;
  haltReason: string | null;
  totals: UsageTotals;
  byConnector: Record<string, UsageTotals>;
  byOperation: Record<string, UsageTotals>;
  /** Actual usage rows, in call order; this is what the campaign was billed for. */
  records: UsageRecord[];
}

export type BudgetErrorKind =
  | "invalid_amount"
  | "would_exceed_cap"
  | "cap_exceeded"
  | "currency_mismatch";

export interface BudgetError {
  kind: BudgetErrorKind;
  message: string;
  requestedMinorUnits: number;
  remainingMinorUnits: number;
  /** True once the cap stopped this campaign, so callers halt instead of retrying. */
  stop: boolean;
}

export interface CostAccountantOptions {
  capMinorUnits: number;
  currency: string;
  clock?: Clock;
}

const emptyTotals = (): UsageTotals => ({ calls: 0, failures: 0, units: 0, minorUnits: 0 });

const bump = (map: Record<string, UsageTotals>, key: string, add: UsageTotals): void => {
  const current = map[key] ?? emptyTotals();
  map[key] = {
    calls: current.calls + add.calls,
    failures: current.failures + add.failures,
    units: current.units + add.units,
    minorUnits: current.minorUnits + add.minorUnits,
  };
};

export class CostAccountant {
  readonly #capMinorUnits: number;
  readonly #currency: string;
  readonly #clock: Clock;
  readonly #records: UsageRecord[] = [];
  readonly #byConnector: Record<string, UsageTotals> = {};
  readonly #byOperation: Record<string, UsageTotals> = {};
  #spentMinorUnits = 0;
  #units = 0;
  #haltReason: string | null = null;

  constructor(opts: CostAccountantOptions) {
    if (!Number.isInteger(opts.capMinorUnits) || opts.capMinorUnits < 0) {
      throw new Error(`capMinorUnits must be a non-negative integer, received ${opts.capMinorUnits}`);
    }
    this.#capMinorUnits = opts.capMinorUnits;
    this.#currency = opts.currency;
    this.#clock = opts.clock ?? systemClock;
  }

  get currency(): string {
    return this.#currency;
  }

  get capMinorUnits(): number {
    return this.#capMinorUnits;
  }

  /** Pure pre-flight question: would this estimate cross the cap? */
  wouldExceedCap(estimate: { minorUnits: number; currency?: string }): boolean {
    if (estimate.currency !== undefined && estimate.currency !== this.#currency) return true;
    if (!Number.isInteger(estimate.minorUnits) || estimate.minorUnits < 0) return true;
    return this.#spentMinorUnits + estimate.minorUnits > this.#capMinorUnits;
  }

  /**
   * Refuses the estimate before the call happens, so a running crawl stops rather
   * than overspending. Returns the error the caller must surface as the reason the
   * stage ended; never silently truncates the work.
   */
  assertCanSpend(estimate: { minorUnits: number; currency?: string }): Result<void, BudgetError> {
    if (this.#haltReason !== null) {
      return err(this.#error("cap_exceeded", this.#haltReason, estimate.minorUnits, true));
    }
    if (estimate.currency !== undefined && estimate.currency !== this.#currency) {
      return err(
        this.#error(
          "currency_mismatch",
          `estimate is in ${estimate.currency}, campaign cap is in ${this.#currency}`,
          estimate.minorUnits,
          false,
        ),
      );
    }
    if (!Number.isInteger(estimate.minorUnits) || estimate.minorUnits < 0) {
      return err(
        this.#error("invalid_amount", `minorUnits must be a non-negative integer, received ${estimate.minorUnits}`, estimate.minorUnits, false),
      );
    }
    if (this.#spentMinorUnits >= this.#capMinorUnits) {
      const reason = `campaign cap of ${this.#capMinorUnits} ${this.#currency} minor units is spent (${this.#spentMinorUnits} used)`;
      this.#haltReason ??= reason;
      return err(this.#error("cap_exceeded", reason, estimate.minorUnits, true));
    }
    if (this.wouldExceedCap(estimate)) {
      const reason = `campaign cap of ${this.#capMinorUnits} ${this.#currency} minor units reached (${this.#spentMinorUnits} spent, ${estimate.minorUnits} requested)`;
      this.#haltReason = reason;
      return err(this.#error("would_exceed_cap", reason, estimate.minorUnits, true));
    }
    return ok(undefined);
  }

  /** Records spend that actually happened. Refused, and not recorded, past the cap. */
  recordUsage(input: SpendInput): Result<UsageRecord, BudgetError> {
    const allowed = this.assertCanSpend({ minorUnits: input.minorUnits });
    if (!allowed.ok) return allowed;
    const invalid = this.#validate(input);
    if (!invalid.ok) return invalid;
    return ok(this.#append(input, "used"));
  }

  /**
   * A call that failed still consumed provider units in most billing models, so
   * it is recorded as spend with a failure outcome rather than discarded.
   */
  recordFailure(input: SpendInput, failure: ConnectorFailure): Result<UsageRecord, BudgetError> {
    const allowed = this.assertCanSpend({ minorUnits: input.minorUnits });
    if (!allowed.ok) return allowed;
    const invalid = this.#validate(input);
    if (!invalid.ok) return invalid;
    return ok(this.#append({ ...input, failureKind: failure.kind }, "failed"));
  }

  #validate(input: SpendInput): Result<void, BudgetError> {
    if (!Number.isInteger(input.minorUnits) || input.minorUnits < 0) {
      return err(this.#error("invalid_amount", `minorUnits must be a non-negative integer, received ${input.minorUnits}`, input.minorUnits, false));
    }
    if (!Number.isFinite(input.units) || input.units < 0) {
      return err(this.#error("invalid_amount", `units must be non-negative, received ${input.units}`, input.minorUnits, false));
    }
    if (input.connectorId.length === 0 || input.operation.length === 0) {
      return err(this.#error("invalid_amount", "connectorId and operation are required", input.minorUnits, false));
    }
    return ok(undefined);
  }

  #append(input: SpendInput & { failureKind?: ConnectorFailure["kind"] }, outcome: UsageRecord["outcome"]): UsageRecord {
    const record: UsageRecord = {
      connectorId: input.connectorId,
      operation: input.operation,
      units: input.units,
      minorUnits: input.minorUnits,
      at: this.#clock.nowIso(),
      outcome,
      ...(input.failureKind === undefined ? {} : { failureKind: input.failureKind }),
    };
    this.#records.push(record);
    this.#spentMinorUnits += input.minorUnits;
    this.#units += input.units;
    const add: UsageTotals = {
      calls: 1,
      failures: outcome === "failed" ? 1 : 0,
      units: input.units,
      minorUnits: input.minorUnits,
    };
    bump(this.#byConnector, input.connectorId, add);
    bump(this.#byOperation, input.operation, add);
    return record;
  }

  #error(kind: BudgetErrorKind, message: string, requestedMinorUnits: number, stop: boolean): BudgetError {
    return {
      kind,
      message,
      requestedMinorUnits,
      remainingMinorUnits: Math.max(0, this.#capMinorUnits - this.#spentMinorUnits),
      stop,
    };
  }

  remaining(): Money {
    return money(Math.max(0, this.#capMinorUnits - this.#spentMinorUnits), this.#currency);
  }

  spent(): Money {
    return money(this.#spentMinorUnits, this.#currency);
  }

  /** True once a refusal has stopped the campaign. */
  halted(): boolean {
    return this.#haltReason !== null;
  }

  haltReason(): string | null {
    return this.#haltReason;
  }

  unitsRecorded(): number {
    return this.#units;
  }

  snapshot(): BudgetSnapshot {
    const totals: UsageTotals = {
      calls: this.#records.length,
      failures: this.#records.filter((record) => record.outcome === "failed").length,
      units: this.#units,
      minorUnits: this.#spentMinorUnits,
    };
    return {
      currency: this.#currency,
      capMinorUnits: this.#capMinorUnits,
      spentMinorUnits: this.#spentMinorUnits,
      remainingMinorUnits: Math.max(0, this.#capMinorUnits - this.#spentMinorUnits),
      capExceeded: this.#spentMinorUnits >= this.#capMinorUnits,
      halted: this.#haltReason !== null,
      haltReason: this.#haltReason,
      totals,
      byConnector: { ...this.#byConnector },
      byOperation: { ...this.#byOperation },
      records: [...this.#records],
    };
  }
}
