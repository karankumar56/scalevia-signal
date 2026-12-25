import { daysBetween, err, ok, systemClock } from "@scalevia/shared";
import type { Clock, Result } from "@scalevia/shared";
import type { SourceKind } from "@scalevia/schemas";
import { restrictionBlocks } from "./policy";
import type { SourcePolicy } from "./policy";

const DAY_MS = 86_400_000;

const parseTime = (iso: string): number => new Date(iso).getTime();

/**
 * The shorter of our own retention window and the provider's hard deletion
 * obligation. Null only when the policy states neither, which `validatePolicy`
 * prevents for a storage-permitting policy.
 */
export const effectiveRetentionDays = (policy: SourcePolicy): number | null => {
  const obligations = [policy.store.retentionDays, policy.store.mustDeleteAfterDays].filter(
    (days): days is number => days !== null,
  );
  return obligations.length === 0 ? null : Math.min(...obligations);
};

/**
 * When this record must be gone. A policy that forbids storage yields the current
 * instant, i.e. the obligation is immediate rather than scheduled.
 */
export const retentionDeadline = (
  policy: SourcePolicy,
  observedAtIso: string,
  clock: Clock = systemClock,
): string | null => {
  const observedAt = parseTime(observedAtIso);
  if (Number.isNaN(observedAt)) {
    throw new Error(`retentionDeadline: invalid observedAt ${JSON.stringify(observedAtIso)}`);
  }
  if (!policy.store.permitted) return clock.nowIso();
  const days = effectiveRetentionDays(policy);
  // UTC arithmetic on epoch milliseconds: no local-calendar or DST drift.
  return days === null ? null : new Date(observedAt + days * DAY_MS).toISOString();
};

export const isPastRetention = (
  policy: SourcePolicy,
  observedAtIso: string,
  clock: Clock = systemClock,
): boolean => {
  const deadline = retentionDeadline(policy, observedAtIso, clock);
  if (deadline === null) return false;
  return clock.now().getTime() >= parseTime(deadline);
};

/**
 * The least a caller must persist for retention to be computable. `observedAt` is
 * the retrieval instant from `EvidenceRecord`, not the publication date.
 */
export interface GovernedRecord {
  readonly id: string;
  readonly policyId: string;
  readonly observedAt: string;
  readonly restrictions?: readonly string[];
}

export type DeletionDisposition =
  | "must_delete_immediately"
  | "retention_expired"
  | "policy_unresolved"
  | "record_unusable";

export interface RequiredDeletion {
  readonly recordId: string;
  readonly policyId: string;
  readonly disposition: DeletionDisposition;
  readonly deadlineIso: string | null;
  readonly reason: string;
}

const deletableDispositions: readonly DeletionDisposition[] = [
  "must_delete_immediately",
  "retention_expired",
];

/**
 * Which records must go now. Records with no resolvable policy or an unusable
 * timestamp are reported rather than dropped: an ungoverned record must be
 * quarantined and escalated, never quietly retained because a policy row vanished.
 */
export const requiredDeletions = (
  records: readonly GovernedRecord[],
  policies: readonly SourcePolicy[],
  clock: Clock = systemClock,
): RequiredDeletion[] => {
  const byId = new Map(policies.map((policy) => [policy.id, policy]));
  const now = clock.now().getTime();
  const out: RequiredDeletion[] = [];

  for (const record of records) {
    const policy = byId.get(record.policyId);
    if (policy === undefined) {
      out.push({
        recordId: record.id,
        policyId: record.policyId,
        disposition: "policy_unresolved",
        deadlineIso: null,
        reason: `no policy ${record.policyId} is registered for this record; quarantine and escalate`,
      });
      continue;
    }

    const observedAt = parseTime(record.observedAt);
    if (Number.isNaN(observedAt)) {
      out.push({
        recordId: record.id,
        policyId: policy.id,
        disposition: "record_unusable",
        deadlineIso: null,
        reason: `observedAt ${JSON.stringify(record.observedAt)} is not an ISO timestamp, so retention cannot be computed`,
      });
      continue;
    }

    const restrictions = record.restrictions ?? [];
    const attached = restrictions.find((restriction) => restrictionBlocks("store", restriction));
    if (!policy.store.permitted) {
      out.push({
        recordId: record.id,
        policyId: policy.id,
        disposition: "must_delete_immediately",
        deadlineIso: new Date(now).toISOString(),
        reason: `${policy.id} forbids storing records from this source`,
      });
      continue;
    }
    if (attached !== undefined) {
      out.push({
        recordId: record.id,
        policyId: policy.id,
        disposition: "must_delete_immediately",
        deadlineIso: new Date(now).toISOString(),
        reason: `the source attached "${attached}", which forbids storage`,
      });
      continue;
    }

    const deadline = retentionDeadline(policy, record.observedAt, clock);
    if (deadline !== null && now >= parseTime(deadline)) {
      out.push({
        recordId: record.id,
        policyId: policy.id,
        disposition: "retention_expired",
        deadlineIso: deadline,
        reason: `${policy.id} permits ${effectiveRetentionDays(policy) ?? 0} days; the deadline passed`,
      });
    }
  }

  return out;
};

/** Ids due for deletion, excluding escalated records a human must resolve first. */
export const mustDeleteNowIds = (deletions: readonly RequiredDeletion[]): string[] =>
  deletions
    .filter((entry) => deletableDispositions.includes(entry.disposition))
    .map((entry) => entry.recordId);

export interface HistoricalRecordLike {
  readonly id: string;
  readonly sourceKind: SourceKind;
  /** Null when the page carries no publication date — never backfilled with the retrieval date. */
  readonly publishedAt: string | null;
  readonly retrievedAt: string;
  /** An as-of claim already attached upstream; it must agree with the derived one. */
  readonly asOfDate?: string | null;
  /** Set when a caller wants the value presented without a historical qualifier. */
  readonly claimsCurrent?: boolean;
}

export interface HistoricalLabel {
  readonly recordId: string;
  readonly asOfDate: string;
  readonly asOfBasis: "published" | "captured";
  readonly presentation: "current" | "historical";
  readonly ageDays: number;
  /** Rendered next to the value: §5.4 forbids an old record reading as current information. */
  readonly displayLabel: string;
}

export interface HistoricalLabelRejection {
  readonly code: "stale_source_as_of" | "conflicting_as_of_date" | "missing_dates";
  readonly recordId: string;
  readonly message: string;
}

export interface HistoricalLabelOptions {
  readonly stalenessThresholdDays: number;
}

const dateOnly = (iso: string): string => iso.slice(0, 10);

/**
 * Attach the honest as-of date to a record, and refuse to produce a "current"
 * claim for data that is older than the workspace freshness window.
 * `observedAtIso` is the reference instant, so this stays deterministic.
 */
export const labelHistoricalRecord = (
  record: HistoricalRecordLike,
  observedAtIso: string,
  options: HistoricalLabelOptions,
): Result<HistoricalLabel, HistoricalLabelRejection> => {
  const reject = (
    code: HistoricalLabelRejection["code"],
    message: string,
  ): Result<HistoricalLabel, HistoricalLabelRejection> => err({ code, recordId: record.id, message });

  const observedAt = parseTime(observedAtIso);
  if (Number.isNaN(observedAt)) {
    return reject("missing_dates", `observedAt ${JSON.stringify(observedAtIso)} is not an ISO timestamp`);
  }

  const publishedTime = record.publishedAt === null ? null : parseTime(record.publishedAt);
  if (record.publishedAt !== null && publishedTime !== null && Number.isNaN(publishedTime)) {
    return reject("missing_dates", `publishedAt ${JSON.stringify(record.publishedAt)} is not an ISO timestamp`);
  }

  const retrieved = parseTime(record.retrievedAt);
  if (Number.isNaN(retrieved)) {
    return reject("missing_dates", `retrievedAt ${JSON.stringify(record.retrievedAt)} is not an ISO timestamp`);
  }

  // An undated page is labelled with its capture date: the earliest defensible "as of".
  const asOfMillis = publishedTime ?? retrieved;
  const asOfDate = new Date(asOfMillis).toISOString();
  const asOfBasis: HistoricalLabel["asOfBasis"] = publishedTime === null ? "captured" : "published";

  if (record.asOfDate !== undefined && record.asOfDate !== null) {
    const claimed = parseTime(record.asOfDate);
    if (Number.isNaN(claimed)) {
      return reject("missing_dates", `asOfDate ${JSON.stringify(record.asOfDate)} is not an ISO timestamp`);
    }
    if (claimed > asOfMillis) {
      // A fresher upstream claim is the laundering route for a stale record.
      return reject(
        "conflicting_as_of_date",
        `the record claims an as-of date of ${dateOnly(record.asOfDate)}, later than the ${asOfBasis} date ${dateOnly(asOfDate)}`,
      );
    }
  }

  const ageDays = Math.floor(daysBetween(asOfDate, observedAtIso));

  if (record.claimsCurrent === true && ageDays > options.stalenessThresholdDays) {
    return reject(
      "stale_source_as_of",
      `${dateOnly(asOfDate)} is ${ageDays} days old, beyond the ${options.stalenessThresholdDays}-day freshness window; it may only be presented as historical`,
    );
  }

  return ok({
    recordId: record.id,
    asOfDate,
    asOfBasis,
    presentation: ageDays > options.stalenessThresholdDays ? "historical" : "current",
    ageDays,
    displayLabel: `as of ${dateOnly(asOfDate)}`,
  });
};
