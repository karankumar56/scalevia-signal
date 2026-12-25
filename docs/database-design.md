# Database design

Target: **PostgreSQL** with `pgvector`, and `PostGIS` added only when the first radius/service-area filter ships. Not installed on this machine — no migrations have been generated or run yet.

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
| `qualification_score` | one row per dimension per scored version |
| `field_history` | field-level before/after with actor and evidence link |

**Leads & CRM** — `lead` (status: `discovered · researching · needs_verification · qualified · priority · nurture · disqualified · duplicate · contacted · converted`), `lead_campaign`, `crm_pipeline`, `crm_stage`, `crm_deal`, `task`, `activity`, `note`, `custom_field`.

**Intelligence** — `intelligence_memory` (category: business/ICP/niche/geography/source-performance/feedback/contact-reliability/outreach/strategy), `feedback_event`, `research_event`, `strategy_version`, `learning_experiment`. All keyed to a workspace; no cross-tenant rows.

**Outreach & commercial** — `outreach_sequence`, `message_draft`, `send_event`, `bounce_event`, `suppression_record`, `subscription`, `plan`, `usage_aggregate`.

## Why `evidence_record` is referenced everywhere

Any field presented to a user as a company fact must be traceable. Rather than duplicating source columns on every table, the tables that hold asserted facts (`business_entity`, `business_location`, `business_contact`, `social_profile`, `qualification_score`) carry `evidence_id → evidence_record`. Missing evidence is representable: `evidence_id IS NULL` forces `verification_status = 'unverified'`, and a database-level constraint blocks a *verified* claim with no evidence row.

## Identity resolution

No name-only merges. A match requires domain equality, or registration identifier equality, or (normalised name + geography + phone) with a confidence score above threshold — and low-confidence candidates go to a human review queue instead of auto-merging. Branches and brands stay as separate `business_entity` rows linked to a parent.

## Data-quality rules enforced in schema

- Unknown is explicit: nullable columns paired with a `data_status` enum (`confirmed · estimated · inferred · not_found · unknown`), so "empty" always has a reason.
- Historical values store their real `published_at`/`as_of`; no old record can render as current without its date.
- Timestamps `timestamptz` only. Money as `numeric` with explicit currency, never float.
- Append-only where the audit trail matters (`usage_event`, `audit_event`, `field_history`, `feedback_event`).
- Retention: `evidence_record.expires_at` and `storage_permitted` come from `source_policy`, so a provider's terms drive deletion instead of a manual cleanup job.

## Open items before migration 001

- Where the database runs (no Docker/Postgres locally).
- Whether RLS is enabled at Phase 1 or after the authorisation layer is tested — the plan is to add it in Phase 1 with the first real query path.
- Naming decision for the pilot scoring preset (see [development-roadmap.md](file:///E:/ScaleVia/scalevia-signal/docs/development-roadmap.md)).
