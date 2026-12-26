import {
  asCompanyId,
  asContactId,
  asEvidenceId,
  type CompanyId,
  type ContactId,
  type EvidenceId,
} from "@scalevia/shared";
import { findEvidence, type DataStatus, type EvidenceRow } from "./evidence";
import { classifyDatabaseError } from "../constraint-errors";
import type { TenantSession } from "../session";

/**
 * Writing the company and contact rows the research produces.
 *
 * The claim types below are the reason this file exists. The schema refuses a `confirmed` domain with no
 * evidence behind it, and refuses a `not_found` domain that still carries a website — but a repository that
 * took four loose columns lets a caller build exactly that request and learn about it from a database
 * error. Here the illegal combinations are not expressible: the shape of the argument decides which status
 * may carry a value and which may carry a citation. The constraints stay, because they are the authority;
 * this only moves the mistake earlier.
 */

/** What is known about a company's website, and how well. */
export type DomainClaim =
  | {
      readonly status: "confirmed";
      readonly websiteUrl: string;
      readonly domainKey: string;
      readonly evidenceId: EvidenceId;
    }
  | {
      /** A guess. It may carry a value so the UI can show it, and must never carry a citation. */
      readonly status: "estimated" | "inferred";
      readonly websiteUrl?: string;
      readonly domainKey?: string;
      readonly evidenceId?: undefined;
    }
  | {
      /**
       * "We looked and it is not there." The schema keeps `domain_evidence_id` null for this arm, so the
       * evidence for an absence lives on its own `evidence_record` row with `dataStatus: "not_found"` —
       * which is what makes the claim traceable without pretending a null is a citation.
       */
      readonly status: "not_found" | "unknown";
      readonly websiteUrl?: undefined;
      readonly domainKey?: undefined;
      readonly evidenceId?: undefined;
    };

/** The same rule for one contact channel, so an inferred email is never stored as a verified one. */
export type ContactClaim =
  | { readonly status: "confirmed"; readonly value: string; readonly evidenceId: EvidenceId }
  | { readonly status: "estimated" | "inferred"; readonly value: string; readonly evidenceId?: undefined }
  | { readonly status: "not_found" | "unknown"; readonly value?: undefined; readonly evidenceId?: undefined };

export const CONTACT_KINDS = ["email", "phone", "address", "social", "website"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

export type NewCompany = {
  readonly displayName: string;
  /** Output of `normalizeCompanyName` in `@scalevia/domain`; a dedup key, never a display value. */
  readonly normalizedName: string;
  readonly domain: DomainClaim;
  /** Other names the company is found under. Omitted means none, which is stored as an empty array. */
  readonly aliases?: readonly string[];
  readonly parentId?: CompanyId;
  readonly country?: string;
  readonly city?: string;
  readonly needsReview?: boolean;
  readonly lastVerifiedAt?: Date;
};

export type CompanyRow = {
  readonly id: CompanyId;
  readonly displayName: string;
  readonly normalizedName: string;
  readonly aliases: readonly string[];
  readonly parentId: CompanyId | null;
  readonly websiteUrl: string | null;
  readonly domainKey: string | null;
  readonly domainStatus: DataStatus;
  readonly domainEvidenceId: EvidenceId | null;
  readonly country: string | null;
  readonly city: string | null;
  readonly needsReview: boolean;
  readonly firstSeenAt: Date;
  readonly lastVerifiedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ContactRow = {
  readonly id: ContactId;
  readonly entityId: CompanyId;
  readonly kind: ContactKind;
  readonly value: string | null;
  readonly dataStatus: DataStatus;
  readonly evidenceId: EvidenceId | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

type CompanyColumns = {
  id: string;
  display_name: string;
  normalized_name: string;
  aliases: string[];
  parent_id: string | null;
  website_url: string | null;
  domain_key: string | null;
  domain_status: string;
  domain_evidence_id: string | null;
  country: string | null;
  city: string | null;
  needs_review: boolean;
  first_seen_at: Date;
  last_verified_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type ContactColumns = {
  id: string;
  entity_id: string;
  kind: string;
  value: string | null;
  data_status: string;
  evidence_id: string | null;
  created_at: Date;
  updated_at: Date;
};

const COMPANY_READ = `id, display_name, normalized_name, aliases, parent_id, website_url, domain_key,
  domain_status, domain_evidence_id, country, city, needs_review, first_seen_at, last_verified_at,
  created_at, updated_at`;

const CONTACT_READ = `id, entity_id, kind, value, data_status, evidence_id, created_at, updated_at`;

const asCompany = (column: CompanyColumns): CompanyRow => ({
  id: asCompanyId(column.id),
  displayName: column.display_name,
  normalizedName: column.normalized_name,
  aliases: column.aliases,
  parentId: column.parent_id === null ? null : asCompanyId(column.parent_id),
  websiteUrl: column.website_url,
  domainKey: column.domain_key,
  domainStatus: column.domain_status as DataStatus,
  domainEvidenceId: column.domain_evidence_id === null ? null : asEvidenceId(column.domain_evidence_id),
  country: column.country,
  city: column.city,
  needsReview: column.needs_review,
  firstSeenAt: column.first_seen_at,
  lastVerifiedAt: column.last_verified_at,
  createdAt: column.created_at,
  updatedAt: column.updated_at,
});

const asContact = (column: ContactColumns): ContactRow => ({
  id: asContactId(column.id),
  entityId: asCompanyId(column.entity_id),
  kind: column.kind as ContactKind,
  value: column.value,
  dataStatus: column.data_status as DataStatus,
  evidenceId: column.evidence_id === null ? null : asEvidenceId(column.evidence_id),
  createdAt: column.created_at,
  updatedAt: column.updated_at,
});

/** The four columns one claim becomes. Kept separate so the insert below reads as a list of columns. */
const domainColumns = (claim: DomainClaim): [string, string | null, string | null, string | null] => [
  claim.status,
  claim.websiteUrl ?? null,
  claim.domainKey ?? null,
  claim.evidenceId ?? null,
];

export const recordCompany = async (
  session: TenantSession,
  input: NewCompany,
): Promise<CompanyRow> => {
  const [domainStatus, websiteUrl, domainKey, domainEvidenceId] = domainColumns(input.domain);
  try {
    const rows = await session.query<CompanyColumns>(
      `insert into business_entity
         (organization_id, workspace_id, display_name, normalized_name, aliases, parent_id,
          website_url, domain_key, domain_status, domain_evidence_id, country, city,
          needs_review, last_verified_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       returning ${COMPANY_READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.displayName,
        input.normalizedName,
        [...(input.aliases ?? [])],
        input.parentId ?? null,
        websiteUrl,
        domainKey,
        domainStatus,
        domainEvidenceId,
        input.country ?? null,
        input.city ?? null,
        input.needsReview ?? false,
        input.lastVerifiedAt ?? null,
      ],
    );
    const stored = rows[0];
    if (stored === undefined) {
      throw new Error("business_entity accepted the insert and returned no row");
    }
    return asCompany(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

export const findCompany = async (
  session: TenantSession,
  id: CompanyId,
): Promise<CompanyRow | undefined> => {
  try {
    const rows = await session.query<CompanyColumns>(
      `select ${COMPANY_READ} from business_entity where id = $1`,
      [id],
    );
    const found = rows[0];
    return found === undefined ? undefined : asCompany(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * The company already holding a domain in this workspace, if any.
 *
 * Deduplication has to ask this before creating a row; creating and catching the unique violation would
 * abort the surrounding transaction, and the research pipeline needs to keep going to the next candidate.
 */
export const findCompanyByDomainKey = async (
  session: TenantSession,
  domainKey: string,
): Promise<CompanyRow | undefined> => {
  try {
    const rows = await session.query<CompanyColumns>(
      `select ${COMPANY_READ} from business_entity where domain_key = $1`,
      [domainKey],
    );
    const found = rows[0];
    return found === undefined ? undefined : asCompany(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

export const recordContact = async (
  session: TenantSession,
  input: { readonly entityId: CompanyId; readonly kind: ContactKind; readonly claim: ContactClaim },
): Promise<ContactRow> => {
  try {
    const rows = await session.query<ContactColumns>(
      `insert into business_contact
         (organization_id, workspace_id, entity_id, kind, value, data_status, evidence_id)
       values ($1,$2,$3,$4,$5,$6,$7)
       returning ${CONTACT_READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.entityId,
        input.kind,
        input.claim.value ?? null,
        input.claim.status,
        input.claim.evidenceId ?? null,
      ],
    );
    const stored = rows[0];
    if (stored === undefined) {
      throw new Error("business_contact accepted the insert and returned no row");
    }
    return asContact(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/** Contacts are read together so a prospect page can show which channel was verified and which was guessed. */
export const listContacts = async (
  session: TenantSession,
  entityId: CompanyId,
): Promise<readonly ContactRow[]> => {
  try {
    const rows = await session.query<ContactColumns>(
      `select ${CONTACT_READ} from business_contact where entity_id = $1 order by kind, created_at`,
      [entityId],
    );
    return rows.map(asContact);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * A company and the evidence row that cites its domain, read in the same session.
 *
 * Two separate sessions could disagree: the retention job is allowed to expire an evidence row between them,
 * and the prospect page would render a fact whose citation vanished mid-load — which reads as a fabricated
 * reference. Inside one session both reads see the same snapshot, so the pair is consistent or the company
 * genuinely has no citation.
 */
export const findCompanyWithDomainEvidence = async (
  session: TenantSession,
  id: CompanyId,
): Promise<{ readonly company: CompanyRow; readonly evidence: EvidenceRow | null } | undefined> => {
  const company = await findCompany(session, id);
  if (company === undefined) return undefined;
  if (company.domainEvidenceId === null) return { company, evidence: null };
  const evidence = await findEvidence(session, company.domainEvidenceId);
  return { company, evidence: evidence ?? null };
};
