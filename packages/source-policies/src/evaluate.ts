import { err, ok } from "@scalevia/shared";
import type { Result } from "@scalevia/shared";
import type { SourceKind } from "@scalevia/schemas";
import {
  restrictionBlocks,
  unparseableRestrictionBlocks,
} from "./policy";
import type {
  ExportFormat,
  ParsedPolicyDecision,
  PermissionRule,
  PolicyAction,
  PolicyRejection,
  PolicyRejectionCode,
  SourcePolicy,
} from "./policy";

/**
 * "allowed" only once robots.txt has actually been read for the URL. A crawl that
 * has not fetched the directive is `unknown` and is refused, because an absent
 * check is not a permission.
 */
export type RobotsDisposition = "allowed" | "disallowed" | "unknown";

export interface PolicyEvaluationRequest {
  readonly action: PolicyAction;
  readonly field?: string;
  /** ISO-3166 alpha-2 of the target being researched, when the policy restricts jurisdictions. */
  readonly country?: string;
  readonly requestedRetentionDays?: number;
  readonly format?: ExportFormat;
  /** Anything other than "customer" is resale and refused outright. */
  readonly shareTarget?: "customer" | "third_party";
  /** How the data was reached, e.g. `official_api`. Required when the policy gates on it. */
  readonly accessBasis?: string;
  /** `EvidenceRecord.restrictions` for every record included in this operation. */
  readonly evidenceRestrictions?: readonly string[];
  readonly robotsDisposition?: RobotsDisposition;
  /** True only after `probe()` actually succeeded. */
  readonly liveProbePassed?: boolean;
}

/**
 * Source kinds whose data arrives by fetching a web page, so robots.txt governs
 * collection. Search, enrichment, validation and social reach their data through
 * contracted APIs, where the access basis and rate limits are the gate instead.
 */
const pageFetchKinds: readonly SourceKind[] = ["crawl", "directory", "registry"];

const robotsAppliesTo = (kind: SourceKind): boolean => pageFetchKinds.includes(kind);

const findRule = (
  rules: readonly PermissionRule[],
  field: string,
): PermissionRule | undefined => rules.find((rule) => rule.field === field);

/**
 * Field-level export permission has no dedicated rule list: a column may be
 * exported only if the same policy permits collecting it *and* displaying it,
 * which keeps the cascade one-directional and un-overridable.
 */
const fieldExportRule = (
  policy: SourcePolicy,
  field: string,
): { readonly rule: PermissionRule | undefined; readonly stage: "collect" | "display" } => {
  const collected = findRule(policy.collect, field);
  if (collected === undefined || collected.allowed !== true) {
    return { rule: collected, stage: "collect" };
  }
  const shown = findRule(policy.display, field);
  return { rule: shown, stage: "display" };
};

/**
 * The single decision point used at all three enforcement positions (before the
 * request, before persisting, before rendering or exporting). Denials are `Err`,
 * so a caller cannot read a permission out of an ignored boolean.
 */
export const evaluatePolicy = (
  policy: SourcePolicy,
  request: PolicyEvaluationRequest,
): Result<ParsedPolicyDecision, PolicyRejection> => {
  const field = request.field ?? null;
  const action = request.action;

  const deny = (code: PolicyRejectionCode, message: string): Result<ParsedPolicyDecision, PolicyRejection> =>
    err({ code, action, field, policyId: policy.id, message });

  const allow = (reason: string): Result<ParsedPolicyDecision, PolicyRejection> =>
    ok({ action, field, allowed: true, reason, policyId: policy.id });

  // Resale is refused before anything else so no policy text can grant it.
  if (action === "share" && request.shareTarget !== "customer") {
    return deny(
      "third_party_share_prohibited",
      "sharing source data with a third party is prohibited by product policy, regardless of connector terms",
    );
  }

  if (policy.geographicRestrictions !== "worldwide") {
    const blocked = policy.geographicRestrictions.map((code) => code.toUpperCase());
    if (request.country === undefined) {
      return deny(
        "country_required",
        `${policy.id} is jurisdiction-restricted; the target country must be supplied to evaluate it`,
      );
    }
    if (blocked.includes(request.country.toUpperCase())) {
      return deny(
        "geographic_restriction",
        `${policy.id} prohibits use of this source for targets in ${request.country.toUpperCase()}`,
      );
    }
  }

  if (policy.permittedAccessBases !== null) {
    if (request.accessBasis === undefined) {
      return deny(
        "access_basis_required",
        `${policy.id} requires the access basis (${policy.permittedAccessBases.join(", ")}) for this data`,
      );
    }
    if (!policy.permittedAccessBases.includes(request.accessBasis)) {
      return deny(
        "access_basis_not_permitted",
        `${String(request.accessBasis)} is not a permitted access basis for ${policy.id}; permitted: ${policy.permittedAccessBases.join(", ")}`,
      );
    }
  }

  // The probe gate stops a connector being *used*, not stored data being read back:
  // a source that went offline must still let the customer see what was lawfully collected.
  if (action === "collect" && policy.requiresLiveProbeBeforeUse && request.liveProbePassed !== true) {
    return deny(
      "live_probe_required",
      `${policy.id} may only be used after the connector has passed a live probe`,
    );
  }

  if (request.evidenceRestrictions !== undefined) {
    for (const restriction of request.evidenceRestrictions) {
      if (restrictionBlocks(action, restriction)) {
        return deny(
          "evidence_restriction",
          `the source attached "${restriction}" to this record, which forbids ${action}`,
        );
      }
      if (unparseableRestrictionBlocks(action, restriction)) {
        return deny(
          "evidence_restriction",
          `the source attached the unrecognised condition "${restriction}"; ${action} is refused until it is reviewed`,
        );
      }
    }
  }

  switch (action) {
    case "collect": {
      if (field === null) {
        return policy.collect.some((rule) => rule.allowed)
          ? allow(`${policy.id} permits collecting declared fields from this source`)
          : deny("field_not_permitted", `${policy.id} permits collecting no fields`);
      }
      if (robotsAppliesTo(policy.sourceKind)) {
        if (request.robotsDisposition === undefined) {
          return deny(
            "robots_status_unknown",
            `${policy.id} collects page content, so the robots.txt result must be supplied before the request`,
          );
        }
        if (request.robotsDisposition === "disallowed") {
          return deny("robots_disallowed", `robots.txt disallows this path; ${policy.id} may not fetch it`);
        }
        if (request.robotsDisposition !== "allowed") {
          return deny(
            "robots_status_unknown",
            `robots.txt has not been checked for this path; ${policy.id} may not fetch it on an unverified directive`,
          );
        }
      }
      const rule = findRule(policy.collect, field);
      if (rule === undefined) {
        return deny(
          "field_not_permitted",
          `${field} is not listed in ${policy.id}; an unlisted field is refused rather than assumed collectable`,
        );
      }
      return rule.allowed ? allow(rule.reason) : deny("field_rule_denied", rule.reason);
    }

    case "process": {
      if (field === null) {
        return policy.process.some((rule) => rule.allowed)
          ? allow(`${policy.id} permits processing declared fields`)
          : deny("field_not_permitted", `${policy.id} permits processing no fields`);
      }
      const collected = findRule(policy.collect, field);
      if (collected === undefined || !collected.allowed) {
        return deny(
          "cascade_not_permitted",
          `${field} cannot be processed: ${policy.id} does not permit collecting it`,
        );
      }
      const rule = findRule(policy.process, field);
      if (rule === undefined) {
        return deny(
          "field_not_permitted",
          `${field} is not listed for processing in ${policy.id}; scoring and analysis use an allowlist`,
        );
      }
      return rule.allowed ? allow(rule.reason) : deny("field_rule_denied", rule.reason);
    }

    case "display": {
      if (field === null) {
        return policy.display.some((rule) => rule.allowed)
          ? allow(`${policy.id} permits displaying declared fields`)
          : deny("field_not_permitted", `${policy.id} permits displaying no fields`);
      }
      const collected = findRule(policy.collect, field);
      if (collected === undefined || !collected.allowed) {
        return deny(
          "cascade_not_permitted",
          `${field} cannot be displayed: ${policy.id} does not permit collecting it`,
        );
      }
      const rule = findRule(policy.display, field);
      if (rule === undefined) {
        return deny(
          "field_not_permitted",
          `${field} is not listed for display in ${policy.id}`,
        );
      }
      return rule.allowed ? allow(rule.reason) : deny("field_rule_denied", rule.reason);
    }

    case "store": {
      if (!policy.store.permitted) {
        return deny(
          "storage_forbidden",
          `${policy.id} forbids storing records from this source; keep the evidence reference, not the payload`,
        );
      }
      if (field !== null) {
        const rule = findRule(policy.collect, field);
        if (rule === undefined || !rule.allowed) {
          return deny(
            "cascade_not_permitted",
            `${field} cannot be stored: ${policy.id} does not permit collecting it`,
          );
        }
      }
      const obligations = [policy.store.retentionDays, policy.store.mustDeleteAfterDays].filter(
        (days): days is number => days !== null,
      );
      const ceiling = obligations.length > 0 ? Math.min(...obligations) : null;
      if (request.requestedRetentionDays !== undefined) {
        if (ceiling === null) {
          return deny(
            "retention_exceeds_policy",
            `${policy.id} states no retention period, so a requested ${request.requestedRetentionDays} days cannot be granted`,
          );
        }
        if (request.requestedRetentionDays > ceiling) {
          return deny(
            "retention_exceeds_policy",
            `${policy.id} allows retention of at most ${ceiling} days; ${request.requestedRetentionDays} days was requested`,
          );
        }
      }
      return allow(
        ceiling === null
          ? `${policy.id} permits storage`
          : `${policy.id} permits storage for at most ${ceiling} days`,
      );
    }

    case "export": {
      if (!policy.export.permitted) {
        return deny(
          "export_forbidden",
          `${policy.id} forbids export: viewing this source inside ScaleVia is licensed, redistribution is not`,
        );
      }
      if (!policy.store.permitted) {
        return deny(
          "export_forbidden",
          `${policy.id} forbids storage, so there is nothing this product may lawfully export`,
        );
      }
      if (request.format !== undefined && !policy.export.formats.includes(request.format)) {
        return deny(
          "export_format_unsupported",
          `${policy.id} permits export only as ${policy.export.formats.join(", ")}`,
        );
      }
      if (field === null) {
        return allow(`${policy.id} permits export of the fields it also permits displaying`);
      }
      const { rule, stage } = fieldExportRule(policy, field);
      if (rule === undefined) {
        return deny(
          "field_not_permitted",
          `${field} is not listed for ${stage} in ${policy.id}; unlisted columns are greyed out`,
        );
      }
      return rule.allowed
        ? allow(rule.reason)
        : deny("field_rule_denied", `${field} cannot be exported: ${rule.reason}`);
    }

    case "share": {
      if (!policy.share.permittedWithCustomer) {
        return deny(
          "share_forbidden",
          `${policy.id} forbids sharing this source's data even with the customer`,
        );
      }
      if (field === null) {
        return allow(`${policy.id} permits sharing with the customer`);
      }
      const shown = findRule(policy.display, field);
      if (shown === undefined) {
        return deny(
          "field_not_permitted",
          `${field} is not listed for display in ${policy.id}, so it cannot be shared`,
        );
      }
      return shown.allowed
        ? allow(shown.reason)
        : deny("field_rule_denied", `${field} cannot be shared: ${shown.reason}`);
    }
  }
};

export interface ExportFieldBlock {
  readonly field: string;
  readonly reason: string;
  readonly policyId: string | null;
}

export interface ExportPermissionReport {
  allowed: string[];
  blocked: ExportFieldBlock[];
}

/**
 * Column state for an export dialog. A merged dataset may hold the value from any
 * contributing connector, so a column is allowed only when *every* policy that
 * could have collected it permits export — one blocked source blocks the column,
 * and each block carries the reason shown to the user.
 */
export interface AggregateExportOptions {
  readonly format?: ExportFormat;
  /** Passed through; a jurisdiction-restricted policy blocks the column without it. */
  readonly country?: string;
  /** Passed through; a provenance-gated policy blocks the column without it. */
  readonly accessBasis?: string;
  readonly evidenceRestrictions?: readonly string[];
  /** Whether the connector passed its probe; required policies block the column otherwise. */
  readonly liveProbePassed?: boolean;
}

/**
 * Column state for an export dialog. A merged dataset may hold the value from any
 * contributing connector, so a column is allowed only when *every* policy that
 * could have collected it permits export — one blocked source blocks the column,
 * and each block carries the reason shown to the user.
 */
export const aggregateExportPermissions = (
  fields: readonly string[],
  policies: readonly SourcePolicy[],
  options: AggregateExportOptions = {},
): ExportPermissionReport => {
  const allowed: string[] = [];
  const blocked: ExportFieldBlock[] = [];

  for (const field of fields) {
    const contributing = policies.filter((policy) =>
      policy.collect.some((rule) => rule.field === field),
    );
    if (contributing.length === 0) {
      blocked.push({
        field,
        reason: "no source policy in this dataset authorises collecting this field",
        policyId: null,
      });
      continue;
    }

    const reasons: string[] = [];
    let blockingPolicyId: string | null = null;
    for (const policy of contributing) {
      const result = evaluatePolicy(policy, {
        action: "export",
        field,
        ...(options.format === undefined ? {} : { format: options.format }),
        ...(options.country === undefined ? {} : { country: options.country }),
        ...(options.accessBasis === undefined ? {} : { accessBasis: options.accessBasis }),
        ...(options.liveProbePassed === undefined
          ? {}
          : { liveProbePassed: options.liveProbePassed }),
        ...(options.evidenceRestrictions === undefined
          ? {}
          : { evidenceRestrictions: options.evidenceRestrictions }),
      });
      if (!result.ok) {
        if (blockingPolicyId === null) blockingPolicyId = policy.id;
        reasons.push(`${policy.id}: ${result.error.message}`);
      }
    }

    if (reasons.length > 0) {
      blocked.push({ field, reason: reasons.join("; "), policyId: blockingPolicyId });
    } else {
      allowed.push(field);
    }
  }

  return { allowed, blocked };
};
