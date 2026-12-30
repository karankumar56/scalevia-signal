import { classifyDatabaseError } from "../constraint-errors";
import type { TenantSession } from "../session";

/**
 * The trail a contested decision owes.
 *
 * `audit_event` has existed since the first migration and nothing wrote a row to it until this file, which is
 * the gap it closes. The scope decision was deliberate and it is the whole design: the trail
 * covers **the operations a customer can later dispute** — today approving a plan and the budget beside it,
 * next a campaign start and a lead's status decision — and not every edit. Auditing every write sounds safer
 * and is not: a table where ninety percent of the rows are "researcher typed a note" is a table nobody reads
 * when something goes wrong, and the product would be paying that cost in insert traffic on every keystroke.
 *
 * Three properties the writer keeps, each because the table's own rules enforce them:
 *
 * - The tenant pair comes from the session's claims, never from the caller, and the insert policy refuses a
 *   row aimed at another workspace before the composite key is even consulted.
 * - There is no update or delete path. A `BEFORE UPDATE OR DELETE` trigger refuses both for the application
 *   role, so a corrected entry is a *new* entry with a later timestamp. An audit log that can be edited is a
 *   narrative, not evidence.
 * - `actor_user_id` is the session's identity claim, so a worker run with no user writes a null actor rather
 *   than inventing one. A row cannot claim a person who was not there.
 *
 * `actor_ip` is deliberately not written. It is a real column and a real privacy question: an IP address is
 * personal data, its retention has no decided period in this product, and a geographic IP in a log a customer
 * can export is a disclosure the feature does not need. The column stays empty until somebody answers the
 * retention question, rather than being filled by accident on the way past.
 */
export type NewAuditEvent = {
  /** Names the operation, not free prose: `campaign.approved`. A test refuses a blank one. */
  readonly action: string;
  readonly targetType: string;
  readonly targetId?: string;
  readonly detail?: string;
  readonly requestId?: string;
};

export type AuditEventRow = {
  readonly id: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly detail: string | null;
  readonly requestId: string | null;
  readonly actorUserId: string | null;
  readonly createdAt: Date;
};

type AuditColumns = {
  id: string;
  action: string;
  target_type: string;
  target_id: string | null;
  detail: string | null;
  request_id: string | null;
  actor_user_id: string | null;
  created_at: Date;
};

const READ = `id, action, target_type, target_id, detail, request_id, actor_user_id, created_at`;

const asEvent = (column: AuditColumns): AuditEventRow => ({
  id: column.id,
  action: column.action,
  targetType: column.target_type,
  targetId: column.target_id,
  detail: column.detail,
  requestId: column.request_id,
  actorUserId: column.actor_user_id,
  createdAt: column.created_at,
});

/**
 * Appends one entry inside the caller's transaction.
 *
 * Inside, not after: an approval whose trail row can fail on its own is a campaign that got approved with
 * nothing to show for it. The caller runs this in the same `withTenantSession` body as the change it records,
 * so either both commit or neither does — and because the tenant pair comes from the session rather than from
 * an argument, the entry is filed in the workspace the change happened in by construction.
 *
 * `targetId` is `text` in the schema rather than a uuid so a trail row can point at something that has no
 * table yet (an export, a connector toggle); it is stored as given, and a caller that has a real id passes one.
 */
export const recordAuditEvent = async (
  session: TenantSession,
  input: NewAuditEvent,
): Promise<AuditEventRow> => {
  try {
    const rows = await session.query<AuditColumns>(
      `insert into audit_event
         (organization_id, workspace_id, actor_user_id, action, target_type, target_id, detail, request_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning ${READ}`,
      [
        session.scope.organizationId,
        session.scope.workspaceId,
        session.scope.userId ?? null,
        input.action,
        input.targetType,
        input.targetId ?? null,
        input.detail ?? null,
        input.requestId ?? null,
      ],
    );
    const stored = rows[0];
    if (stored === undefined) {
      throw new Error("audit_event accepted the insert and returned no row");
    }
    return asEvent(stored);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};

/**
 * The newest entries for one workspace, newest first.
 *
 * Capped at 100 like every other read in this package, because pagination has not landed yet. There is no
 * route that calls this: who may read an audit trail is a permissions question the deny-list answer does not
 * cover, so the trail is written first and exposed once that decision exists. Recording a promise and being
 * unable to show it are the same failure.
 */
export const listAuditEvents = async (
  session: TenantSession,
  filter: { readonly targetType?: string; readonly targetId?: string } = {},
): Promise<readonly AuditEventRow[]> => {
  const params: unknown[] = [];
  const clauses: string[] = [];
  if (filter.targetType !== undefined) {
    params.push(filter.targetType);
    clauses.push(`target_type = $${String(params.length)}`);
  }
  if (filter.targetId !== undefined) {
    params.push(filter.targetId);
    clauses.push(`target_id = $${String(params.length)}`);
  }
  const where = clauses.length === 0 ? "" : `where ${clauses.join(" and ")}`;
  try {
    const rows = await session.query<AuditColumns>(
      `select ${READ} from audit_event ${where} order by created_at desc, id desc limit 100`,
      params,
    );
    return rows.map(asEvent);
  } catch (error) {
    throw classifyDatabaseError(error);
  }
};
