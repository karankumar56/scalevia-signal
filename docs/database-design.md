# Database design

Target: **PostgreSQL 17 on Supabase** (`ap-south-1`, Mumbai), with `pgvector` enabled. `PostGIS` is added only when the first radius/service-area filter ships. Verified 2026-12-25: `vector` appears in `pg_extension`, and both the direct and session-pooler hosts are reachable from the development machine on port 5432.

**ORM: Drizzle** (`drizzle-orm` + `drizzle-kit`), with `pg` as the driver, living in `packages/database`. Chosen over Prisma deliberately, because of constraints specific to this project:

- Prisma ships platform-specific query-engine binaries. Drizzle is pure JavaScript, so an open-source user on an unusual platform, an offline CI runner, and this 8 GB development machine all install the same way.
- `vector` is a first-class column type in `drizzle-orm/pg-core`; with Prisma it needs a plugin or raw SQL.
- `drizzle-kit` emits plain `.sql` migration files. Self-hosters and the agency can read and apply them without our tooling, which matters while the product still needs to run against a vanilla Postgres.

The API connects as Supabase's privileged database role, which owns the tables and is therefore **not subject to row-level security**. Application-side tenant scoping stays the primary enforcement. Migration `0001_row_level_security.sql` adds a restricted `scalevia_app` role that *is* subject to eleven policies keyed on per-transaction `app.organization_id` / `app.workspace_id` claims, plus a `scalevia_admin` role for retention work — because enabling policies without a role that obeys them produces tests that pass while protecting nothing. `packages/database/src/tenant-isolation.test.ts` assumes that role against the live database and proves a scoped session cannot read, write, or count another tenant's rows, and sees nothing at all when it forgets to declare its workspace. Migration `0008_user_identity_claims.sql` adds a third claim, `app.user_id`, set by the same `withTenantSession` call from a verified access token and never from a request field; the policies built on it read a caller's own rows only, and every one of them is false when the claim is absent.

The same migration makes `audit_event` append-only with a trigger as well as revoked privileges, so the owning role cannot rewrite history either; deletion requires both `app.audit_mutation = on` and membership of `scalevia_admin`, which is the path account erasure will use later.

Migration `0007_crm_row_level_security.sql` adds a second trigger for the same reason, and the reason is worth keeping. A deal's outcome — `won_at`, `lost_at` — must not be editable once set, because a deal counted in a revenue figure cannot be allowed to drift back into the open pipeline. The first version of that rule was a policy clause, `WITH CHECK (crm_deal.won_at IS NULL OR crm_deal.won_at = won_at)`, on the reading that a table-qualified column inside an `UPDATE` policy is the stored row. Measured against the live server it is not: clearing `won_at` was accepted, because both references are the row being written. **A policy can test the new row or the old row, never the two against each other**, so column immutability is a `BEFORE UPDATE` trigger here too (`crm_deal_outcome_frozen`, refusing with `42501`), gated by the same two-key escape as the audit trail — an operator must hold `scalevia_admin` *and* set `app.crm_mutation`.

**How a session gets those claims** — `packages/database/src/session.ts`, added 2026-12-25. `withTenantSession(handle, scope, body)` is the intended entry point for every tenant query: it checks out a pooled connection, opens a transaction, runs `SET LOCAL ROLE scalevia_app`, sets both tenant claims plus the identity claim with `set_config(..., true)`, and then *reads them back* — if the login did not change or a claim came back different, the session is refused rather than run. A query filtered by a scope nobody chose is worse than a failed one, because an empty result looks like an empty tenant. `SET LOCAL` is what keeps a claim inside its transaction: a pooled connection that remembered a tenant would hand the next borrower someone else's rows. Validation rejects a non-UUID scope before any statement, and the session object exposes `query`/`execute` but never the underlying client, so no caller can commit, roll back, or keep using the connection after its transaction ends. `packages/database/src/session.test.ts` proves each of those against the live server. The carry-over assertion was also mutation-checked by hand: switching one claim from transaction scope to session scope made it fail with the tenant's own id, so it detects the bug instead of passing vacuously.

Both tenant columns are a real composite foreign key into `workspace (organization_id, id)`, so a row cannot be filed under a workspace belonging to another organization. Evidence references work the same way: `business_entity` and `business_contact` cite `evidence_record (workspace_id, id)`, which makes another tenant's evidence id a foreign-key violation instead of a plausible-looking trace.

## Tenancy model

```
Organization ──< Membership >── User
     │
     └──< Workspace ──< (all research + CRM records)
```

Every tenant-owned table carries **both** `organization_id` and `workspace_id`, `NOT NULL`, and is indexed with them as the leading columns. Two reasons for the redundancy: a single indexed predicate instead of a join through workspaces, and a defence-in-depth check — the API authorisation layer asserts the caller's workspace owns the row, and a `CHECK`-backed policy plus row-level security in Postgres re-assert it if a query path is ever written badly.

No endpoint accepts a bare record id and trusts the client. Repository methods take `(workspaceId, ...)` as a required argument, so a forgotten filter is a compile error rather than a data leak. Frontend filtering is never the isolation mechanism.

## Core tables

**Identity & access** — `user`, `organization`, `membership`, `role`, `permission`, `session`, `invitation`, `audit_event`. Credentials handled by a maintained identity provider / OIDC-compatible layer; the database stores opaque identifiers and salted verifier material from that library, never a hand-rolled password hash.

**Customer context** — `business_profile`, `icp_profile` (several per workspace; each campaign names the one it used), `target_geography`, `exclusion_rule`.

**Research** — `research_campaign`, `research_job`, `research_plan_version`, `search_query`, `source_connector`, `source_credential` (encrypted envelope reference only), `source_policy`, `source_result`, `usage_event`, `campaign_budget`.

**Business data**

| Table | Notes |
| --- | --- |
| `business_entity` | canonical company; `website_domain`, `normalized_name`, `aliases[]`, optional `parent_id` |
| `business_location` | address, geo point, `is_service_area`, `evidence_id` |
| `business_contact` | email, phone, type, source, decision-maker name/role |
| `social_profile` | platform, URL, public metadata, access basis |
| `evidence_record` | **the spine** — url, source name/type, retrieved_at, published_at, excerpt, field name, confidence, restrictions |
| `verification_record` | method, provider, status, checked_at, expires/logic for staleness |
| `qualification_score`, built as `lead_score_version` + `lead_score_dimension` + `lead_score_reason` | one row per dimension per scored version, plus one row per written reason, each able to cite its evidence |
| `field_history` | field-level before/after with actor and evidence link |

**Leads & CRM** — `lead` (status: `discovered · researching · needs_verification · qualified · priority · nurture · disqualified · duplicate · contacted · converted`), `lead_campaign`, `crm_pipeline`, `crm_stage`, `crm_deal`, `task`, `activity`, `note`, `custom_field`.

The CRM half of that line is applied, through migration 0006, as three tables: a board (`crm_pipeline` — one default per workspace, `archived_at` to stop it taking work), a column (`crm_stage` — `kind` is `open · won · lost`, `position` unique per board) and an opportunity (`crm_deal`). A deal records `stage_id` **and** `pipeline_id`, and the column reference is the composite `crm_deal_stage_fk`: `(workspace_id, pipeline_id, stage_id) → crm_stage(workspace_id, pipeline_id, id)`. That is what makes a borrowed column — a stage from another board, or another tenant — a database refusal rather than a board total that quietly mixes two boards. `crm_stage` carries the `(workspace_id, pipeline_id, id)` unique key for that purpose alone. One open deal per lead per board is a partial unique index rather than a plain one, so a second board can hold a live opportunity for the same lead without either board counting the other's value. Amount and currency are both-or-neither, a lost deal states why, `won_at` and `lost_at` are mutually exclusive, and both outcomes are at or after creation minus the measured clock skew. That a deal and its column agree on `pipeline_id` is not checked by the repository alone: the composite key is what makes the lie impossible for a caller that skipped it.

**Intelligence** — `intelligence_memory` (category: business/ICP/niche/geography/source-performance/feedback/contact-reliability/outreach/strategy), `feedback_event`, `research_event`, `strategy_version`, `learning_experiment`. All keyed to a workspace; no cross-tenant rows.

**Outreach & commercial** — `outreach_sequence`, `message_draft`, `send_event`, `bounce_event`, `suppression_record`, `subscription`, `plan`, `usage_aggregate`.

## Why `evidence_record` is referenced everywhere

Any field presented to a user as a company fact must be traceable. Rather than duplicating source columns on every table, the tables that hold asserted facts (`business_entity`, `business_location`, `business_contact`, `social_profile`, `qualification_score`) carry `evidence_id → evidence_record`. Missing evidence is representable: `evidence_id IS NULL` forces `verification_status = 'unverified'`, and a database-level constraint blocks a *verified* claim with no evidence row.

## Identity resolution

No name-only merges. A match requires domain equality, or registration identifier equality, or (normalised name + geography + phone) with a confidence score above threshold — and low-confidence candidates go to a human review queue instead of auto-merging. Branches and brands stay as separate `business_entity` rows linked to a parent.

## Data-quality rules enforced in schema

- Unknown is explicit: nullable columns paired with a `data_status` enum (`confirmed · estimated · inferred · not_found · unknown`), so "empty" always has a reason.
- Historical values store their real `published_at`/`as_of`; no old record can render as current without its date.
- Timestamps `timestamptz` only. Money as integer minor units beside an explicit ISO currency column — never float, and not `numeric` either, because `pg` returns `numeric` as a string that is one cast away from a rounding error in a cost report. The same reasoning puts scores in tenths (`value_tenths`), weights and coverage in basis points.
- Append-only where the audit trail matters (`usage_event`, `audit_event`, `field_history`, `feedback_event`).
- Retention: `evidence_record.expires_at` and `storage_permitted` come from `source_policy`, so a provider's terms drive deletion instead of a manual cleanup job.

## Open items

- ~~Where the database runs~~ — resolved: Supabase, Mumbai, pgvector enabled, PostgreSQL 17.12.
- ~~Pilot scoring preset naming~~ — resolved: ScaleVia AI owns the product, no third-party name ships anywhere.
- ~~RLS timing~~ — resolved with migration 0001, landed together with the restricted role that makes it testable.
- ~~Identity provider~~ — resolved 2026-12-28: **Supabase Auth (GoTrue)**, verified through `packages/auth`
  rather than a vendor SDK. The table needed no change, which is what the opaque `identity_subject` was for:
  a hosted project publishes an ES256 key set, a self-hosted GoTrue shares an HMAC secret, and both map to
  the same subject.
- ~~Workspace listing for a signed-in user~~ — solved by migration 0008. `withTenantSession` now sets a
  third claim, `app.user_id`, from the verified identity, and four SELECT-only policies key on it:
  `app_user_self`, `membership_self`, `workspace_member_self` and `workspace_visible_to_its_members`. Inside
  one organization a session can therefore list the workspaces it may open, which `workspace_self` alone
  could never answer. Two boundaries hold it in: every one of those policies is false when no identity is
  carried — a worker sends an empty claim, `current_user_id()` is NULL, and NULL makes the comparison false
  rather than permissive — and none of them touches `WITH CHECK`, so seeing a tenant still does not let a
  caller write into it. Writes remain governed by `in_scope()`.
- **The cross-organization listing is not policy-enforced, and cannot be yet.** "Which workspaces may I open,
  across all my organizations" runs before an organization is chosen, so there is no `app.organization_id`
  claim to filter against and the query has to use the owning connection — the one path that bypasses
  row-level security. `listAccessibleWorkspaces` in `packages/database/src/repositories/identity.ts` is
  therefore keyed on a verified subject and nothing else, and the live suite asserts it returns exactly what
  the policies return once a workspace is chosen. That agreement is the check; a privileged query with no
  policy backstop is the reason it stayed unwritten until the claim existed.
- **Backups** — the free plan takes none. Acceptable while the database holds only test rows, unacceptable before the agency stores real prospects.
- **Not yet modelled** — business locations, social profiles, verification records, field history, notes/tasks/activity and the intelligence tables. Modelled and applied through migration 0008: the tenancy, audit and evidence layers, `business_entity`, `business_contact`, campaigns with their plan versions, jobs and query runs, `lead`, the three scoring tables, and the CRM board with its columns and deals.
