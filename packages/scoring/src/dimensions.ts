import type { EmailType, Evidenced, EvidenceRecord, VerificationStatus } from "@scalevia/schemas";
import type { Clock } from "@scalevia/shared";
import { daysBetween } from "@scalevia/shared";

/**
 * The four explainable dimensions from spec section 8. Each is a pure function
 * of the caller's researched facts: no database, no network, no clock reads.
 */
export type DimensionId = "icp_fit" | "evidence_confidence" | "opportunity" | "contactability";

/** Fixed order so aggregation never depends on how the caller ordered its input. */
export const DIMENSION_ORDER: readonly DimensionId[] = [
  "icp_fit",
  "evidence_confidence",
  "opportunity",
  "contactability",
];

export const dimensionLabel = (dimension: DimensionId): string => {
  switch (dimension) {
    case "icp_fit":
      return "ICP fit";
    case "evidence_confidence":
      return "Evidence confidence";
    case "opportunity":
      return "Opportunity";
    case "contactability":
      return "Contactability";
  }
};

export interface ScoreReason {
  readonly factor: string;
  /** Points this factor moved the dimension by. Negative for penalties. */
  readonly contribution: number;
  readonly detail: string;
  readonly evidenceId: string | null;
}

/**
 * `value: null` means the dimension could not be assessed at all. It is never
 * interchangeable with `0`, which is a researched answer of "does not apply".
 */
export interface DimensionScore {
  readonly dimension: DimensionId;
  readonly value: number | null;
  readonly reasons: readonly ScoreReason[];
  readonly evidenceIds: readonly string[];
}

/**
 * What scoring needs from a researched field: the value, how it is qualified and
 * what supports it. Derived from the schema `Evidenced` shape so a stored record
 * passes straight in without a conversion step.
 */
export type ObservedField<T> = Pick<Evidenced<T | null>, "value" | "dataStatus" | "evidenceId">;

export const observed = <T>(value: T, evidenceId: string): ObservedField<T> => ({
  value,
  dataStatus: "confirmed",
  evidenceId,
});

export const observedInference = <T>(value: T, evidenceId: string): ObservedField<T> => ({
  value,
  dataStatus: "inferred",
  evidenceId,
});

/** Searched and it is not there. Counts against the score, but is not a gap in knowledge. */
export const notFoundField = <T>(): ObservedField<T> => ({
  value: null,
  dataStatus: "not_found",
  evidenceId: null,
});

/** Never checked. Leaves the score entirely rather than scoring as zero. */
export const notResearchedField = <T>(): ObservedField<T> => ({
  value: null,
  dataStatus: "unknown",
  evidenceId: null,
});

const observedValue = <T>(field: ObservedField<T>): T | null =>
  field.dataStatus === "confirmed" || field.dataStatus === "estimated" || field.dataStatus === "inferred"
    ? field.value
    : null;

/** False only for `unknown`: a researched absence is still something we looked into. */
const assessable = <T>(field: ObservedField<T>): boolean => field.dataStatus !== "unknown";

const roundPoints = (value: number): number => Math.round(value * 10) / 10;

const clampPercent = (value: number): number => Math.max(0, Math.min(100, value));

interface Factor {
  readonly name: string;
  readonly weight: number;
  /** null marks the factor unassessable: it is dropped from the denominator. */
  readonly earned: number | null;
  readonly detail: string;
  readonly evidenceId: string | null;
}

/**
 * Renormalising over assessable factors is what keeps "we did not look" from
 * becoming a low score: unassessed weight leaves the denominator instead of
 * being awarded as zero.
 */
const finalize = (
  dimension: DimensionId,
  factors: readonly Factor[],
  penalties: readonly ScoreReason[] = [],
): DimensionScore => {
  const possible = factors.reduce(
    (total, factor) => (factor.earned === null ? total : total + factor.weight),
    0,
  );
  // Raw points are summed before rounding so a fully matched dimension reaches
  // exactly 100 instead of 99.9 from per-factor rounding error.
  const scaled = factors.map((factor) =>
    factor.earned === null
      ? null
      : (Math.max(0, Math.min(factor.weight, factor.earned)) / (possible || 1)) * 100,
  );

  const reasons: ScoreReason[] = [];
  const evidenceIds: string[] = [];
  const pushEvidence = (id: string | null): void => {
    if (id !== null && !evidenceIds.includes(id)) evidenceIds.push(id);
  };

  factors.forEach((factor, index) => {
    const points = scaled[index] ?? null;
    if (points === null) {
      reasons.push({
        factor: factor.name,
        contribution: 0,
        detail: `${factor.detail} — not researched, so it is excluded from this score`,
        evidenceId: null,
      });
      return;
    }
    reasons.push({
      factor: factor.name,
      contribution: roundPoints(points),
      detail: factor.detail,
      evidenceId: factor.evidenceId,
    });
    pushEvidence(factor.evidenceId);
  });

  for (const penalty of penalties) {
    reasons.push(penalty);
    pushEvidence(penalty.evidenceId);
  }

  if (possible === 0) {
    return { dimension, value: null, reasons, evidenceIds: [] };
  }

  const base = scaled.reduce<number>((total, points) => (points === null ? total : total + points), 0);
  const penaltyTotal = penalties.reduce((total, penalty) => total + penalty.contribution, 0);
  return { dimension, value: clampPercent(roundPoints(base + penaltyTotal)), reasons, evidenceIds };
};

const collapseToZero = (
  dimension: DimensionId,
  reasons: readonly ScoreReason[],
  evidenceIds: readonly string[],
): DimensionScore => ({ dimension, value: 0, reasons, evidenceIds });

// --- icp_fit ----------------------------------------------------------------

export interface IcpSizeBand {
  readonly min: number;
  readonly max: number | null;
}

/** Geography resolution belongs to the research layer; scoring only reads its verdict. */
export interface GeographyAssessment {
  readonly outcome: "in_range" | "out_of_range" | "not_researched";
  readonly detail: string;
  readonly evidenceId: string | null;
}

export interface IcpDefinition {
  readonly industries: readonly string[];
  readonly customNiches: readonly string[];
  readonly companySizeBands: readonly IcpSizeBand[];
  readonly excludedBusinessTypes: readonly string[];
}

export interface ExclusionHit {
  readonly term: string;
  readonly evidenceId: string;
  readonly detail: string;
}

export interface IcpFitInput {
  readonly icp: IcpDefinition;
  readonly company: {
    readonly industry: ObservedField<string>;
    readonly subIndustry: ObservedField<string>;
    readonly services: ObservedField<readonly string[]>;
    readonly nicheTerms: ObservedField<readonly string[]>;
    readonly headcount: ObservedField<number>;
    readonly geography: GeographyAssessment;
    readonly exclusionHits: readonly ExclusionHit[];
  };
}

const normalizeTerm = (raw: string): string =>
  raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

const escapeForRegExp = (raw: string): string => raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mentions = (haystack: string, needle: string): boolean => {
  const hay = normalizeTerm(haystack);
  const needleTerm = normalizeTerm(needle);
  if (hay.length === 0 || needleTerm.length === 0) return false;
  return hay === needleTerm || new RegExp(`(^| )${escapeForRegExp(needleTerm)}( |$)`).test(hay);
};

const anyMentions = (haystacks: readonly string[], needles: readonly string[]): string | null => {
  for (const needle of needles) {
    for (const haystack of haystacks) {
      if (mentions(haystack, needle)) return needle;
    }
  }
  return null;
};

const inSizeBand = (headcount: number, bands: readonly IcpSizeBand[]): boolean =>
  bands.some((band) => headcount >= band.min && (band.max === null || headcount <= band.max));

export const icpFit = (input: IcpFitInput): DimensionScore => {
  const { icp, company } = input;

  // An exclusion is a veto, not a discount: a matched-but-excluded business must
  // never sit in the middle of the ranking looking nearly qualified.
  if (company.exclusionHits.length > 0) {
    const hitReasons: ScoreReason[] = company.exclusionHits.map((hit) => ({
      factor: "excluded_business_type",
      contribution: 0,
      detail: `matched the exclusion "${hit.term}": ${hit.detail}`,
      evidenceId: hit.evidenceId,
    }));
    const evidenceIds = company.exclusionHits.map((hit) => hit.evidenceId);
    return collapseToZero(
      "icp_fit",
      [
        ...hitReasons,
        {
          factor: "exclusion_rule",
          contribution: 0,
          detail: "an excluded business type forces ICP fit to 0 regardless of any other match",
          evidenceId: company.exclusionHits[0]?.evidenceId ?? null,
        },
      ],
      evidenceIds,
    );
  }

  const declaredIndustries = icp.industries;
  const observedLabels: string[] = [];
  const industryValue = observedValue(company.industry);
  const subIndustryValue = observedValue(company.subIndustry);
  if (industryValue !== null) observedLabels.push(industryValue);
  if (subIndustryValue !== null) observedLabels.push(subIndustryValue);
  const serviceValue = observedValue(company.services) ?? [];
  const nicheValue = observedValue(company.nicheTerms) ?? [];

  const industryFactor = (): Factor => {
    if (declaredIndustries.length === 0) {
      return {
        name: "industry_match",
        weight: 45,
        earned: null,
        detail: "the ICP declares no industries to match against",
        evidenceId: null,
      };
    }
    if (!assessable(company.industry) && !assessable(company.subIndustry)) {
      return {
        name: "industry_match",
        weight: 45,
        earned: null,
        detail: "the company industry was not researched",
        evidenceId: null,
      };
    }
    const direct = anyMentions(observedLabels, declaredIndustries);
    if (direct !== null) {
      const evidenceId = company.industry.evidenceId ?? company.subIndustry.evidenceId ?? null;
      return {
        name: "industry_match",
        weight: 45,
        earned: 45,
        detail: `observed industry matches the target industry "${direct}"`,
        evidenceId,
      };
    }
    const viaServices = assessable(company.services) ? anyMentions(serviceValue, declaredIndustries) : null;
    if (viaServices !== null) {
      return {
        name: "industry_match",
        weight: 45,
        earned: 27,
        detail: `no industry label matched, but the listed services reference "${viaServices}"`,
        evidenceId: company.services.evidenceId,
      };
    }
    return {
      name: "industry_match",
      weight: 45,
      earned: 0,
      detail: "researched industry and services do not match any target industry",
      evidenceId: company.industry.evidenceId ?? company.services.evidenceId,
    };
  };

  const nicheFactor = (): Factor => {
    if (icp.customNiches.length === 0) {
      return {
        name: "niche_match",
        weight: 15,
        earned: null,
        detail: "the ICP declares no custom niches",
        evidenceId: null,
      };
    }
    if (!assessable(company.nicheTerms) && !assessable(company.services)) {
      return {
        name: "niche_match",
        weight: 15,
        earned: null,
        detail: "the company niches and services were not researched",
        evidenceId: null,
      };
    }
    const matched = anyMentions([...nicheValue, ...serviceValue], icp.customNiches);
    return {
      name: "niche_match",
      weight: 15,
      earned: matched === null ? 0 : 15,
      detail:
        matched === null
          ? "none of the declared niches appear in the researched niche terms or services"
          : `company terms reference the niche "${matched}"`,
      evidenceId: company.nicheTerms.evidenceId ?? company.services.evidenceId,
    };
  };

  const geographyFactor = (): Factor => {
    const geography = company.geography;
    if (geography.outcome === "not_researched") {
      return {
        name: "geography",
        weight: 25,
        earned: null,
        detail: geography.detail.length > 0 ? geography.detail : "the company location was not researched",
        evidenceId: null,
      };
    }
    return {
      name: "geography",
      weight: 25,
      earned: geography.outcome === "in_range" ? 25 : 0,
      detail: geography.detail,
      evidenceId: geography.evidenceId,
    };
  };

  const sizeFactor = (): Factor => {
    if (icp.companySizeBands.length === 0) {
      return {
        name: "company_size",
        weight: 15,
        earned: null,
        detail: "the ICP sets no company size bands",
        evidenceId: null,
      };
    }
    if (!assessable(company.headcount)) {
      return {
        name: "company_size",
        weight: 15,
        earned: null,
        detail: "the company headcount was not researched",
        evidenceId: null,
      };
    }
    const headcount = observedValue(company.headcount);
    if (headcount === null) {
      return {
        name: "company_size",
        weight: 15,
        earned: 0,
        detail: "no headcount is published for this company",
        evidenceId: null,
      };
    }
    const within = inSizeBand(headcount, icp.companySizeBands);
    return {
      name: "company_size",
      weight: 15,
      earned: within ? 15 : 0,
      detail: within
        ? `headcount ${headcount} sits inside a target size band`
        : `headcount ${headcount} falls outside every target size band`,
      evidenceId: company.headcount.evidenceId,
    };
  };

  return finalize("icp_fit", [industryFactor(), nicheFactor(), geographyFactor(), sizeFactor()]);
};

// --- evidence_confidence ----------------------------------------------------

export interface EvidenceConfidenceInput {
  readonly evidence: readonly EvidenceRecord[];
  readonly contradictionCount: number;
  /** Injected so freshness stays reproducible; scoring must never read the wall clock. */
  readonly clock: Clock;
}

const VOLUME_CAP = 8;
const KIND_CURVE: Readonly<Record<number, number>> = { 1: 0.1, 2: 0.45, 3: 0.7 };
const FRESHNESS_CURVE: readonly (readonly [days: number, factor: number])[] = [
  [0, 1],
  [14, 0.9],
  [30, 0.75],
  [90, 0.5],
  [180, 0.3],
  [365, 0.1],
];

const piecewise = (
  curve: readonly (readonly [number, number])[],
  x: number,
  fallback: number,
): number => {
  const first = curve[0];
  if (first === undefined) return fallback;
  if (x <= first[0]) return first[1];
  for (let index = 1; index < curve.length; index += 1) {
    const upper = curve[index];
    const lower = curve[index - 1];
    if (upper === undefined || lower === undefined) continue;
    if (x <= upper[0]) {
      const span = upper[0] - lower[0];
      if (span <= 0) return upper[1];
      return lower[1] + ((x - lower[0]) / span) * (upper[1] - lower[1]);
    }
  }
  return fallback;
};

export const evidenceConfidence = (input: EvidenceConfidenceInput): DimensionScore => {
  const unique = new Map<string, EvidenceRecord>();
  for (const record of input.evidence) {
    if (!unique.has(record.id)) unique.set(record.id, record);
  }
  const records = [...unique.values()];

  if (records.length === 0) {
    return {
      dimension: "evidence_confidence",
      value: null,
      reasons: [
        {
          factor: "evidence_records",
          contribution: 0,
          detail: "no evidence records support this profile, so confidence is unknown rather than zero",
          evidenceId: null,
        },
      ],
      evidenceIds: [],
    };
  }

  const sourceKinds = new Set<string>();
  const sourceNames = new Set<string>();
  let confidenceTotal = 0;
  let confirmedCount = 0;
  let newestMs = Number.NEGATIVE_INFINITY;
  let newestEvidenceId: string | null = null;
  for (const record of records) {
    sourceKinds.add(record.sourceKind);
    sourceNames.add(record.sourceName.toLowerCase());
    confidenceTotal += Math.max(0, Math.min(1, record.confidence));
    if (record.dataStatus === "confirmed") confirmedCount += 1;
    const retrievedMs = Date.parse(record.retrievedAt);
    if (!Number.isNaN(retrievedMs) && retrievedMs > newestMs) {
      newestMs = retrievedMs;
      newestEvidenceId = record.id;
    }
  }

  const kinds = sourceKinds.size;
  const names = sourceNames.size;
  const ageDays = Number.isFinite(newestMs)
    ? daysBetween(new Date(newestMs).toISOString(), input.clock.nowIso())
    : null;

  const factors: Factor[] = [
    {
      name: "record_volume",
      weight: 20,
      earned: 20 * Math.min(1, records.length / VOLUME_CAP),
      detail: `${records.length} distinct evidence record${records.length === 1 ? "" : "s"} attached`,
      evidenceId: records[0]?.id ?? null,
    },
    {
      // Corroboration outruns raw count: ten pages of one website is one source.
      name: "source_kind_diversity",
      weight: 30,
      earned: 30 * (KIND_CURVE[kinds] ?? 1),
      detail: `evidence spans ${kinds} distinct source kind${kinds === 1 ? "" : "s"}`,
      evidenceId: newestEvidenceId,
    },
    {
      name: "source_name_diversity",
      weight: 10,
      earned: 10 * Math.min(1, (names - 1) / 3),
      detail: `evidence comes from ${names} distinct publisher${names === 1 ? "" : "s"}`,
      evidenceId: newestEvidenceId,
    },
    {
      name: "freshness",
      weight: 20,
      earned: ageDays === null ? 20 * 0.05 : 20 * piecewise(FRESHNESS_CURVE, Math.max(0, ageDays), 0.05),
      detail:
        ageDays === null
          ? "no evidence record carries a readable retrieval date"
          : `newest evidence was retrieved ${Math.max(0, Math.round(ageDays))} day(s) ago`,
      evidenceId: newestEvidenceId,
    },
    {
      name: "record_quality",
      weight: 20,
      earned:
        20 *
        (0.6 * (confidenceTotal / records.length) +
          0.4 * (confirmedCount / records.length)),
      detail: `${confirmedCount} of ${records.length} record(s) are marked confirmed, average stated confidence ${(
        confidenceTotal / records.length
      ).toFixed(2)}`,
      evidenceId: records[0]?.id ?? null,
    },
  ];

  const contradictions = Math.max(0, Math.trunc(input.contradictionCount));
  const penalties: ScoreReason[] =
    contradictions === 0
      ? []
      : [
          {
            factor: "contradictions",
            contribution: -Math.min(40, contradictions * 12),
            detail: `${contradictions} contradicted field${contradictions === 1 ? "" : "s"} remain unresolved`,
            evidenceId: null,
          },
        ];

  return finalize("evidence_confidence", factors, penalties);
};

// --- opportunity ------------------------------------------------------------

export interface OpportunitySignal {
  readonly kind: string;
  readonly detail: string;
  readonly evidenceId: string | null;
  /** 0-1, how strongly this observation points at a usable opportunity. */
  readonly strength: number;
}

export interface OpportunityInput {
  readonly signals: readonly OpportunitySignal[];
  /** The ICP's required signals; coverage is only scored when these are declared. */
  readonly requiredSignals: readonly string[];
  readonly researchCompleted: boolean;
}

export const opportunity = (input: OpportunityInput): DimensionScore => {
  const evidenced = input.signals.filter(
    (signal) => signal.evidenceId !== null && signal.evidenceId.length > 0,
  );

  if (evidenced.length === 0) {
    // Absence of evidence is not evidence of absence: an unresearched opportunity
    // must never read as "low opportunity" in a ranking a user acts on.
    return {
      dimension: "opportunity",
      value: null,
      reasons: [
        {
          factor: "observed_signals",
          contribution: 0,
          detail: input.researchCompleted
            ? "the opportunity stage ran and recorded no evidence-backed signals"
            : "the opportunity stage has not been researched",
          evidenceId: null,
        },
      ],
      evidenceIds: [],
    };
  }

  const kinds = new Set(evidenced.map((signal) => signal.kind));
  const strengths = evidenced.map((signal) => Math.max(0, Math.min(1, signal.strength)));
  const averageStrength = strengths.reduce((total, value) => total + value, 0) / strengths.length;
  const strongest = evidenced[strengths.indexOf(Math.max(...strengths))] ?? evidenced[0];

  const requiredFactor = (): Factor => {
    if (input.requiredSignals.length === 0) {
      return {
        name: "required_signal_coverage",
        weight: 20,
        earned: null,
        detail: "the ICP declares no required signals",
        evidenceId: null,
      };
    }
    const covered = input.requiredSignals.filter((required) => kinds.has(required)).length;
    return {
      name: "required_signal_coverage",
      weight: 20,
      earned: 20 * (covered / input.requiredSignals.length),
      detail: `${covered} of ${input.requiredSignals.length} required signal(s) observed`,
      evidenceId: strongest?.evidenceId ?? null,
    };
  };

  const ignored = input.signals.length - evidenced.length;
  const factors: Factor[] = [
    {
      name: "signal_breadth",
      weight: 45,
      earned: 45 * Math.min(1, kinds.size / 4),
      detail: `${kinds.size} distinct evidence-backed signal${kinds.size === 1 ? "" : "s"} observed${
        ignored > 0 ? `; ${ignored} unevidenced observation(s) were excluded` : ""
      }`,
      evidenceId: evidenced[0]?.evidenceId ?? null,
    },
    {
      name: "signal_strength",
      weight: 35,
      earned: 35 * averageStrength,
      detail: `average signal strength ${averageStrength.toFixed(2)}`,
      evidenceId: strongest?.evidenceId ?? null,
    },
    requiredFactor(),
  ];

  const scored = finalize("opportunity", factors);
  const signalEvidence = evidenced
    .map((signal) => signal.evidenceId)
    .filter((id): id is string => id !== null && id.length > 0);
  return { ...scored, evidenceIds: [...new Set([...scored.evidenceIds, ...signalEvidence])] };
};

// --- contactability ---------------------------------------------------------

export type ContactChannel = "email" | "phone" | "contact_form" | "messaging";

export interface ContactRouteInput {
  readonly channel: ContactChannel;
  readonly verification: VerificationStatus;
  readonly emailType: EmailType | null;
  readonly evidenceId: string | null;
}

export interface ContactabilityInput {
  readonly routes: readonly ContactRouteInput[];
  /** False while the contact stage has not run: the dimension is unknown, not zero. */
  readonly contactSearchCompleted: boolean;
  readonly decisionMaker: ObservedField<string>;
}

const VERIFICATION_CREDIT: Readonly<Record<VerificationStatus, number>> = {
  provider_verified: 1,
  domain_mx_checked: 0.8,
  syntax_valid: 0.55,
  publicly_listed: 0.3,
  unverified: 0.15,
  risky: 0.05,
  invalid: 0,
  unknown: 0,
};

const EMAIL_TYPE_CREDIT: Readonly<Record<EmailType, number>> = {
  personal: 1,
  individual_business: 0.9,
  role_based: 0.7,
  departmental: 0.5,
  general_inquiry: 0.3,
  inferred_pattern: 0.2,
  unknown: 0,
};

export const contactability = (input: ContactabilityInput): DimensionScore => {
  if (!input.contactSearchCompleted) {
    return {
      dimension: "contactability",
      value: null,
      reasons: [
        {
          factor: "contact_search",
          contribution: 0,
          detail: "the contact discovery stage has not been researched",
          evidenceId: null,
        },
      ],
      evidenceIds: [],
    };
  }

  // A route with no evidence reference cannot be credited: the user would dial a
  // number the system cannot show where it came from.
  const credited = input.routes.filter((route) => route.evidenceId !== null && route.evidenceId.length > 0);
  const dropped = input.routes.length - credited.length;
  const droppedNote =
    dropped === 0
      ? ""
      : `; ${dropped} route(s) without evidence were excluded from the score`;

  // A route nobody can show the source for is not a usable route: the dimension is
  // unassessable rather than low, and a known name cannot rescue it.
  if (input.routes.length > 0 && credited.length === 0) {
    return {
      dimension: "contactability",
      value: null,
      reasons: [
        {
          factor: "route_evidence",
          contribution: 0,
          detail: `${input.routes.length} contact route(s) were recorded but none cite evidence, so contactability cannot be scored`,
          evidenceId: null,
        },
      ],
      evidenceIds: [],
    };
  }

  const best = credited.reduce<number>(
    (top, route) => Math.max(top, VERIFICATION_CREDIT[route.verification]),
    0,
  );
  const firstRouteEvidence = credited[0]?.evidenceId ?? null;
  const channels = new Set(credited.map((route) => route.channel));
  const emailTypes: EmailType[] = [];
  for (const route of credited) {
    if (route.channel === "email" && route.emailType !== null) emailTypes.push(route.emailType);
  }
  const bestEmailType = emailTypes.reduce<EmailType | null>(
    (top, type) => (top === null || EMAIL_TYPE_CREDIT[type] > EMAIL_TYPE_CREDIT[top] ? type : top),
    null,
  );
  const directness = bestEmailType === null ? null : EMAIL_TYPE_CREDIT[bestEmailType];
  const formRoute = credited.find((route) => route.channel === "contact_form");

  const decisionMakerFactor = (): Factor => {
    const name = observedValue(input.decisionMaker);
    if (name === null) {
      return assessable(input.decisionMaker)
        ? {
            name: "decision_maker",
            weight: 15,
            earned: 0,
            detail: "no decision maker is publicly identified for this company",
            evidenceId: null,
          }
        : {
            name: "decision_maker",
            weight: 15,
            earned: null,
            detail: "decision maker identity was not researched",
            evidenceId: null,
          };
    }
    if (input.decisionMaker.evidenceId === null) {
      return {
        name: "decision_maker",
        weight: 15,
        earned: 0,
        detail: "a decision maker was recorded but no evidence supports it, so it earns nothing",
        evidenceId: null,
      };
    }
    return {
      name: "decision_maker",
      weight: 15,
      earned: 15,
      detail: "a decision maker is publicly evidenced",
      evidenceId: input.decisionMaker.evidenceId,
    };
  };

  const scored = finalize("contactability", [
    {
      name: "best_route_verification",
      weight: 45,
      earned: credited.length === 0 ? 0 : 45 * best,
      detail: `best evidenced route reached "${
        credited.find((route) => VERIFICATION_CREDIT[route.verification] === best)?.verification ?? "unknown"
      }"${droppedNote}`,
      evidenceId: firstRouteEvidence,
    },
    {
      name: "route_directness",
      weight: 10,
      earned: directness === null ? null : 10 * directness,
      detail:
        bestEmailType === null
          ? "no email route reports an address type"
          : `the strongest email address is a ${bestEmailType.replace(/_/g, " ")} address`,
      evidenceId: firstRouteEvidence,
    },
    {
      name: "independent_routes",
      weight: 20,
      earned: 20 * (channels.size >= 3 ? 1 : channels.size === 2 ? 0.5 : 0),
      detail: `${channels.size} independent contact channel(s) available`,
      evidenceId: firstRouteEvidence,
    },
    {
      name: "contact_form",
      weight: 10,
      earned: formRoute === undefined ? 0 : 10,
      detail:
        formRoute === undefined
          ? "no direct contact form was found on the company site"
          : "the company site offers a direct contact form",
      evidenceId: formRoute?.evidenceId ?? null,
    },
    decisionMakerFactor(),
  ]);

  const routeEvidence = credited
    .map((route) => route.evidenceId)
    .filter((id): id is string => id !== null && id.length > 0);
  return { ...scored, evidenceIds: [...new Set([...scored.evidenceIds, ...routeEvidence])] };
};
