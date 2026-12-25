import { slugSchema, sourceKindSchema } from "@scalevia/schemas";
import type { SourceKind } from "@scalevia/schemas";
import { err, ok } from "@scalevia/shared";
import type { Result } from "@scalevia/shared";

/**
 * The seven obligations `docs/PRODUCT-SPECIFICATION.md` §17 requires every
 * connector to declare, plus `share`. A denial is a runtime value, never a comment.
 */
export type PolicyAction = "collect" | "process" | "display" | "store" | "export" | "share";

export const policyActions: readonly PolicyAction[] = [
  "collect",
  "process",
  "display",
  "store",
  "export",
  "share",
];

export type ExportFormat = "csv" | "xlsx" | "json";

export const exportFormats: readonly ExportFormat[] = ["csv", "xlsx", "json"];

/**
 * One field-level permission. There is deliberately no wildcard: matching is by
 * exact field name, so a field the policy never mentions cannot be fetched,
 * analysed or shown. Wildcards would turn an allowlist into an allow-anything.
 */
export interface PermissionRule {
  readonly field: string;
  readonly allowed: boolean;
  /** Rendered verbatim in the export dialog, so it must name the obligation. */
  readonly reason: string;
}

export interface StoreRules {
  readonly permitted: boolean;
  /** How long this product keeps the record. */
  readonly retentionDays: number | null;
  /** Hard provider/legal deletion obligation, independent of our preference. */
  readonly mustDeleteAfterDays: number | null;
}

export interface ExportRules {
  readonly permitted: boolean;
  readonly formats: readonly ExportFormat[];
}

export interface ShareRules {
  readonly permittedWithCustomer: boolean;
  /**
   * Typed as the literal `false` so reselling a customer's source data to a third
   * party is a compile error rather than a flag someone can flip in config.
   * Removing this line is the only way to enable resale, and that is the review
   * gate §17 asks for ("public availability does not grant permission to resell").
   */
  readonly permittedWithThirdParties: false;
}

export interface AttributionRules {
  readonly required: boolean;
  readonly text: string | null;
}

/**
 * A complete governance declaration for one connector. Build these from
 * `presets.ts` and register them in `registry.ts`; `validatePolicy` is the gate
 * that keeps an unsound declaration from ever reaching a connector.
 */
export interface SourcePolicy {
  readonly id: string;
  readonly connectorId: string;
  readonly sourceKind: SourceKind;
  readonly collect: readonly PermissionRule[];
  readonly process: readonly PermissionRule[];
  readonly display: readonly PermissionRule[];
  readonly store: StoreRules;
  readonly export: ExportRules;
  readonly share: ShareRules;
  readonly attribution: AttributionRules;
  /** "worldwide" = unrestricted, otherwise the ISO-3166 alpha-2 codes where use is prohibited. */
  readonly geographicRestrictions: readonly string[] | "worldwide";
  readonly robotsMustBeHonored: boolean;
  readonly maxRequestsPerMinute: number | null;
  readonly requiresLiveProbeBeforeUse: boolean;
  readonly notes: string;
  /**
   * §5.5 needs a provenance gate the field list in the brief did not anticipate:
   * a social profile reached by scraping is refused even when the field itself is
   * permitted. Null means the source's legality does not depend on access basis.
   */
  readonly permittedAccessBases: readonly string[] | null;
}

/** Outcome of a permitted evaluation. `allowed` stays boolean so the same shape is
 * usable as an audit record for denials via `decisionFromRejection`. */
export interface ParsedPolicyDecision {
  readonly action: PolicyAction;
  readonly field: string | null;
  readonly allowed: boolean;
  readonly reason: string;
  readonly policyId: string;
}

export type PolicyRejectionCode =
  | "field_not_permitted"
  | "field_rule_denied"
  | "storage_forbidden"
  | "export_forbidden"
  | "export_format_unsupported"
  | "share_forbidden"
  | "third_party_share_prohibited"
  | "retention_exceeds_policy"
  | "geographic_restriction"
  | "country_required"
  | "access_basis_required"
  | "access_basis_not_permitted"
  | "evidence_restriction"
  | "robots_disallowed"
  | "robots_status_unknown"
  | "live_probe_required"
  | "cascade_not_permitted";

export interface PolicyRejection {
  readonly code: PolicyRejectionCode;
  readonly action: PolicyAction;
  readonly field: string | null;
  readonly policyId: string;
  readonly message: string;
}

export const decisionFromRejection = (rejection: PolicyRejection): ParsedPolicyDecision => ({
  action: rejection.action,
  field: rejection.field,
  allowed: false,
  reason: rejection.message,
  policyId: rejection.policyId,
});

/**
 * `EvidenceRecord.restrictions` are free-text provider conditions, so the engine
 * matches a normalised vocabulary instead of one spelling. An unrecognised
 * condition is never read as permission: it blocks the two irreversible actions.
 */
const restrictionTokens: Record<PolicyAction, readonly string[]> = {
  collect: ["no-collection", "no-scraping", "no-crawling", "collect-prohibited"],
  process: [
    "no-processing",
    "no-automated-processing",
    "no-machine-processing",
    "no-ai-processing",
    "no-text-and-data-mining",
  ],
  display: ["no-display", "no-redisplay", "no-republication", "display-prohibited"],
  store: ["no-storage", "no-store", "no-retention", "store-prohibited"],
  export: ["no-export", "export-prohibited", "no-download", "bulk-export-prohibited"],
  share: ["no-sharing", "no-resale", "resale-prohibited", "no-third-party", "share-prohibited"],
};

/** Conditions that carry no denial at all, so they must not lock a record down. */
const informationalRestrictions: readonly string[] = [
  "attribution-required",
  "historical-only",
  "public-domain",
  "cc0",
  "cc-by-4-0",
];

export const normaliseRestriction = (raw: string): string =>
  raw.trim().toLowerCase().replace(/[_\s]+/g, "-");

export const restrictionBlocks = (action: PolicyAction, raw: string): boolean =>
  restrictionTokens[action].includes(normaliseRestriction(raw));

const recognisedRestrictions = new Set<string>([
  ...informationalRestrictions,
  ...policyActions.flatMap((action) => restrictionTokens[action]),
]);

/**
 * Export and share leave the platform, so a condition the engine cannot parse is
 * refused there. Inward actions stay governed by the policy itself.
 */
export const unparseableRestrictionBlocks = (action: PolicyAction, raw: string): boolean => {
  const token = normaliseRestriction(raw);
  if (token.length === 0) return false;
  if (recognisedRestrictions.has(token)) return false;
  return action === "export" || action === "share";
};

const isSlug = (value: unknown): value is string =>
  typeof value === "string" && slugSchema.safeParse(value).success;

/**
 * Field names are snake_case (`evidence.ts` documents "business_phone"), which
 * `slugSchema` would reject, so fields get their own pattern here.
 */
const fieldPattern = /^[a-z][a-z0-9_-]{0,63}$/;
const isFieldName = (value: unknown): value is string =>
  typeof value === "string" && fieldPattern.test(value);

const isCountryCode = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Z]{2}$/.test(value);

const positiveIntOrNull = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isInteger(value) && value > 0);

interface RuleCheckResult {
  readonly allowedFields: Set<string>;
  readonly allFields: Set<string>;
}

const checkRules = (
  rules: readonly PermissionRule[],
  label: string,
  problems: string[],
  requireNonEmpty: boolean,
): RuleCheckResult => {
  const allowedFields = new Set<string>();
  const allFields = new Set<string>();
  if (!Array.isArray(rules)) {
    problems.push(`${label}: expected an array of permission rules`);
    return { allowedFields, allFields };
  }
  if (requireNonEmpty && rules.length === 0) {
    problems.push(
      `${label}: at least one rule is required — a policy naming no field authorises fetching nothing`,
    );
  }
  for (const entry of rules) {
    const rule = entry as { field?: unknown; allowed?: unknown; reason?: unknown };
    if (!isFieldName(rule.field)) {
      problems.push(`${label}: field ${String(rule.field)} must be lowercase snake_case or kebab-case`);
      continue;
    }
    if (allFields.has(rule.field)) {
      problems.push(`${label}: duplicate rule for field ${rule.field}`);
      continue;
    }
    allFields.add(rule.field);
    if (typeof rule.allowed !== "boolean") {
      problems.push(`${label}.${rule.field}: allowed must be a boolean`);
      continue;
    }
    if (typeof rule.reason !== "string" || rule.reason.trim().length === 0) {
      problems.push(`${label}.${rule.field}: a rule must state the reason the user will see`);
      continue;
    }
    if (rule.allowed) allowedFields.add(rule.field);
  }
  return { allowedFields, allFields };
};

/**
 * Structural and semantic self-check. Called by `PolicyRegistry.register`, so a
 * contradictory or opt-out declaration stops the process instead of degrading a
 * single request.
 */
export const validatePolicy = (policy: SourcePolicy): Result<true, string[]> => {
  const problems: string[] = [];

  if (!isSlug(policy.id)) problems.push(`id ${String(policy.id)} must be a lowercase slug`);
  if (!isSlug(policy.connectorId)) {
    problems.push(`connectorId ${String(policy.connectorId)} must be a lowercase slug`);
  }
  if (!sourceKindSchema.safeParse(policy.sourceKind).success) {
    problems.push(`sourceKind ${String(policy.sourceKind)} is not a @scalevia/schemas source kind`);
  }

  const collect = checkRules(policy.collect, "collect", problems, true);
  const process = checkRules(policy.process, "process", problems, false);
  const display = checkRules(policy.display, "display", problems, false);

  // A field nothing may collect cannot legitimately be processed, shown or exported.
  for (const [label, checked] of [
    ["process", process],
    ["display", display],
  ] as const) {
    for (const field of checked.allowedFields) {
      if (!collect.allowedFields.has(field)) {
        problems.push(`${label}.${field}: permitted but the policy does not permit collecting it`);
      }
    }
  }

  const exportRules = policy.export as { permitted?: unknown; formats?: unknown };
  if (typeof exportRules.permitted !== "boolean") {
    problems.push("export.permitted must be a boolean");
  }
  const formats = Array.isArray(exportRules.formats) ? (exportRules.formats as unknown[]) : [];
  if (Array.isArray(exportRules.formats) === false) {
    problems.push("export.formats must be an array");
  }
  const seenFormats = new Set<string>();
  for (const format of formats) {
    if (!exportFormats.includes(format as ExportFormat)) {
      problems.push(`export.formats: ${String(format)} is not one of ${exportFormats.join(", ")}`);
    } else if (seenFormats.has(format as string)) {
      problems.push(`export.formats: ${String(format)} listed twice`);
    } else {
      seenFormats.add(format as string);
    }
  }
  if (exportRules.permitted === true && formats.length === 0) {
    problems.push("export.permitted is true but no format is listed — nothing could ever be exported");
  }

  const store = policy.store as { permitted?: unknown; retentionDays?: unknown; mustDeleteAfterDays?: unknown };
  if (typeof store.permitted !== "boolean") {
    problems.push("store.permitted must be a boolean");
  }
  if (!positiveIntOrNull(store.retentionDays)) {
    problems.push("store.retentionDays must be a positive integer or null");
  }
  if (!positiveIntOrNull(store.mustDeleteAfterDays)) {
    problems.push("store.mustDeleteAfterDays must be a positive integer or null");
  }
  if (store.permitted === true && store.retentionDays === null) {
    problems.push("store.permitted is true with no retentionDays — indefinite retention is not granted");
  }
  if (store.permitted === false && (store.retentionDays !== null || store.mustDeleteAfterDays !== null)) {
    problems.push("storage is forbidden, so no retention period may be declared");
  }
  if (
    typeof store.retentionDays === "number" &&
    typeof store.mustDeleteAfterDays === "number" &&
    store.retentionDays > store.mustDeleteAfterDays
  ) {
    problems.push(
      `store.retentionDays ${store.retentionDays} exceeds the provider obligation of ${store.mustDeleteAfterDays}`,
    );
  }

  const share = policy.share as { permittedWithCustomer?: unknown; permittedWithThirdParties?: unknown };
  if (typeof share.permittedWithCustomer !== "boolean") {
    problems.push("share.permittedWithCustomer must be a boolean");
  }
  // Runtime guard for policies assembled from JSON, where the literal type cannot help.
  if (share.permittedWithThirdParties !== false) {
    problems.push("share.permittedWithThirdParties must be false: resale of source data is prohibited");
  }

  const attribution = policy.attribution as { required?: unknown; text?: unknown };
  if (typeof attribution.required !== "boolean") {
    problems.push("attribution.required must be a boolean");
  }
  if (attribution.required === true && (typeof attribution.text !== "string" || attribution.text.trim().length === 0)) {
    problems.push("attribution.required is true but no attribution text is given to render");
  }
  if (attribution.required !== true && attribution.text !== null && typeof attribution.text !== "string") {
    problems.push("attribution.text must be a string or null");
  }

  const geo = policy.geographicRestrictions as unknown;
  if (geo !== "worldwide") {
    if (!Array.isArray(geo) || geo.length === 0) {
      problems.push('geographicRestrictions must be "worldwide" or a non-empty list of blocked countries');
    } else {
      for (const code of geo as unknown[]) {
        if (!isCountryCode(code)) problems.push(`geographicRestrictions: ${String(code)} is not ISO-3166 alpha-2`);
      }
    }
  }

  // Opting out of robots.txt must be unexpressible, not merely discouraged.
  if (policy.robotsMustBeHonored !== true) {
    problems.push("robotsMustBeHonored cannot be false: robots directives are always honoured");
  }

  if (!positiveIntOrNull(policy.maxRequestsPerMinute)) {
    problems.push("maxRequestsPerMinute must be a positive integer or null");
  }
  if (typeof policy.requiresLiveProbeBeforeUse !== "boolean") {
    problems.push("requiresLiveProbeBeforeUse must be a boolean");
  }
  if (typeof policy.notes !== "string" || policy.notes.trim().length === 0) {
    problems.push("notes must record the basis of this policy for the compliance file");
  }

  const bases = policy.permittedAccessBases as unknown;
  if (bases !== null) {
    if (!Array.isArray(bases) || bases.length === 0) {
      problems.push("permittedAccessBases must be null or a non-empty list");
    } else {
      for (const basis of bases as unknown[]) {
        if (!isFieldName(basis)) problems.push(`permittedAccessBases: ${String(basis)} is not a valid basis token`);
      }
    }
  }

  return problems.length === 0 ? ok<true>(true) : err(problems);
};
