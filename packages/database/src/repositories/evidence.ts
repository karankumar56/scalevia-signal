import { asEvidenceId, type EvidenceId } from "@scalevia/shared";
import { classifyDatabaseError } from "../constraint-errors";
import type { TenantSession } from "../session";
import { dataStatusEnum, sourceKindEnum } from "../schema/enums";

export type DataStatus = (typeof dataStatusEnum.enumValues)[number];
export type SourceKind = (typeof sourceKindEnum.enumValues)[number];

/**
 * What a caller supplies to store one piece of evidence.
 *
 * The tenant columns are absent on purpose: they come from the session's verified claims, so a repository
 * caller cannot file a row under a workspace it was not given. `workspace_id` being writable by the caller
 * is the hole row-level security is not supposed to have to plug alone.
 */
export type NewEvidence = {
  readonly url: string;
  readonly domain: string;
  readonly sourceName: string;
  readonly sourceKind: SourceKind;
  readonly retrievedAt: Date;
  readonly excerpt: string;
  readonly fieldName: string;
  readonly dataStatus: DataStatus;
  /** Basis points, 0..10000 — the column is an integer for the same reason the schema keeps it one. */
  readonly confidenceBps: number;
  readonly publishedAt?: Date;
  readonly restrictions?: readonly string[];
  readonly storagePermitted?: boolean;
  readonly expiresAt?: Date;
};

export type EvidenceRow = {
  readonly id: EvidenceId;
  readonly url: string;
  readonly domain: string;
  readonly sourceName: string;
  readonly sourceKind: SourceKind;
  readonly retrievedAt: Date;
  readonly publishedAt: Date | null;
  readonly excerpt: string;
  readonly fieldName: string;
  readonly dataStatus: DataStatus;
  readonly confidenceBps: number;
  readonly restrictions: readonly string[];
  readonly storagePermitted: boolean;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
};

type EvidenceColumns = {
  id: string;
  url: string;
  domain: string;
  source_name: string;
  source_kind: string;
  retrieved_at: Date;
  published_at: Date | null;
  excerpt: string;
  field_name: string;
  data_status: string;
  confidence_bps: number;
  restrictions: string[];
  storage_permitted: boolean;
  expires_at: Date | null;
  created_at: Date;
};

const READ = `id, url, domain, source_name, source_kind, retrieved_at, published_at, excerpt,
  field_name, data_status, confidence_bps, restrictions, storage_permitted, expires_at, created_at`;

const asRow = (column: EvidenceColumns): EvidenceRow => ({
  id: asEvidenceId(column.id),
  url: column.url,
  domain: column.domain,
  sourceName: column.source_name,
  sourceKind: column.source_kind as SourceKind,
  retrievedAt: column.retrieved_at,
  publishedAt: column.published_at,
  excerpt: column.excerpt,
  fieldName: column.field_name,
  dataStatus: column.data_status as DataStatus,
  confidenceBps: column.confidence_bps,
  restrictions: column.restrictions,
  storagePermitted: column.storage_permitted,
  expiresAt: column.expires_at,
  createdAt: column.created_at,
});

export const recordEvidence = async (
  session: TenantSession,
  input: NewEvidence,
): Promise<EvidenceRow> => {
  try {
    const rows = await session.query<EvidenceColumns>(
      `insert into evidence_record
         (organization_id, workspace_id, url, domain, source_name, source_kind, retrieved_at,
          published_at, excerpt, field_name, data_status, confidence_bps, restrictions,
          storage_permitted, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       returning ${READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        input.url,
        input.domain,
        input.sourceName,
        input.sourceKind,
        input.retrievedAt,
        input.publishedAt ?? null,
        input.excerpt,
        input.fieldName,
        input.dataStatus,
        input.confidenceBps,
        // An absent list is an empty one: the column is `notNull default '{}'`, and passing NULL here
        // would override that default and have the insert refused.
        [...(input.restrictions ?? [])],
        input.storagePermitted ?? true,
        input.expiresAt ?? null,
      ],
    );
    const stored = rows[0];
    if (stored === undefined) {
      throw new Error("evidence_record accepted the insert and returned no row");
    }
    return asRow(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * One evidence row by id, or undefined.
 *
 * A miss is the normal answer for another tenant's identifier: row-level security filters it rather than
 * refusing it, so the caller learns nothing about whether the row exists elsewhere. That is the behaviour
 * the composite `(workspace_id, id)` foreign key depends on.
 */
export const findEvidence = async (
  session: TenantSession,
  id: EvidenceId,
): Promise<EvidenceRow | undefined> => {
  try {
    const rows = await session.query<EvidenceColumns>(
      `select ${READ} from evidence_record where id = $1`,
      [id],
    );
    const found = rows[0];
    return found === undefined ? undefined : asRow(found);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};
