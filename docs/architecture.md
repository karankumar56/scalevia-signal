# Architecture

Status: **planned** — no runtime exists yet. Decisions below are made; implementation is Phase 1+.

## Shape

One npm-workspaces monorepo, one modular NestJS backend, one PostgreSQL database. Microservices are deliberately avoided: the team is small and the boundaries that matter (source connectors, research stages) are module boundaries inside one deployable API plus a separate worker process, not separate services with their own networks.

```
 Next.js web  <--REST + SSE-->  NestJS API  <-->  PostgreSQL (+pgvector, +PostGIS)
 Tauri desktop <--same API----/        |                  ^
 browser ext <--same API-----/         |                  |
                                  Redis queues -----> research-workers
                                      (BullMQ)         (BullMQ consumers)
```

Two Node processes only:

1. **`apps/api`** — HTTP surface. Auth, organizations, workspaces, ICP, campaigns, leads, CRM, outreach, analytics. Serves OpenAPI. Publishes research jobs. Never runs a crawl inline.
2. **`apps/research-workers`** — BullMQ consumers. Executes search, crawl, extraction, resolution, validation, scoring. Writes results and evidence to Postgres. Emits progress events to Redis, which the API streams to clients as SSE.

Separating them is the point: research must keep running when the desktop app is closed, and a long crawl must never occupy an API request worker.

## HTTP contract as built

Added 2026-12-25 with the first `apps/api` increment: configuration, request identity, the error envelope, and the two health endpoints. These rules apply to every route added afterwards, which is why they are in the architecture document rather than only in code.

| Rule | Where it is enforced | Why |
| --- | --- | --- |
| Every failure answers with one envelope: `code`, `message`, `status`, `requestId`, `retryable`, optional `details[]` of `{path, issue}` | `http/error-envelope.ts` + `http/api-exception.filter.ts` | A client that has to parse three error shapes will parse none of them reliably, and the web and desktop shells share this code |
| A 5xx never repeats the cause | `toErrorEnvelope` forces `INTERNAL_MESSAGE` above 499 | Driver and provider errors quote connection strings, table names and request bodies |
| Nothing submitted is echoed back | validation failures publish field paths and rule codes only | The submitted value is often the personal data itself (docs/security.md) |
| Secrets are removed before text is published or logged | `redact()` — URL schemes with credentials, JWTs, `Bearer`/`Basic`, `key=value` | A support screenshot of a response must not be a credential leak |
| Every response carries a request id, assigned before routing | `http/request-context.ts` | The most useful id is on the 404 a user reports; a route-scoped middleware never runs for it |
| A caller-supplied id is kept only if it is `[A-Za-z0-9._~-]{1,64}` | `resolveRequestId` | Anything else risks response splitting or log inflation; a duplicated header becomes a fresh id because two ids cannot both be right |
| `/health` consults nothing; `/ready` runs probes and answers 200 or 503 | `health/health.controller.ts` | Liveness must not flap because a dependency is slow. Readiness publishes probe names and a reason code (`unreachable`, `authentication_failed`, `tls_trust`, `schema_missing`, `timeout`), never the driver's message |
| Configuration is read once, in `main.ts`, and validated | `config/api-config.ts` | A process either starts with a coherent configuration or refuses to start; `*` origins, non-absolute origins and CRLF-capable header names are refused, and production requires an explicit allowlist |
| CORS is an allowlist with credentials, never a mirror of the request origin | `bootstrap.ts` | Nest's default reflects the caller's origin; with credentialed requests that lets one tenant's browser act on another's behalf |
| Body limit applies before any handler runs | `app.useBodyParser` | A parser that accepts an unbounded JSON body turns one request into an out-of-memory event |
| Shutdown stops the listener, then releases the pool, once | `createShutdown` | Closing the pool first makes in-flight requests fail on their next query; a second signal must not repeat the teardown |
| A refusal is uncacheable where it is produced | `ApiExceptionFilter` sets `cache-control: no-store` on every envelope; handlers set it on their own success bodies | Handlers can only mark what they return, and the majority of this API's responses are refusals decided before one runs — an unmatched path, an oversized body, unparsable JSON, a missing session. A cached 401 keeps a working session signed out and a cached 404 makes a temporary absence permanent, so the rule is in the one place that sees all of them |
| Every route is private unless a handler says otherwise | `SessionGuard` registered as `APP_GUARD`; `@Public()` in `auth/principal.ts` | The failure mode of a per-controller guard is the controller that forgot one. Opt-in openness means a new route is protected by accident rather than exposed by accident |
| The acting account is attached by the guard, never read from the request | `request.auth` after `verifier.verify` → `resolveSignedInUser` | A user id in a header, body or query parameter is a claim about somebody else. Nothing on this path accepts one, so nothing accepts a forged one |
| A verified token does not imply a usable account | the status gate in `session.guard.ts`: deleted → 401, suspended → 403, pending and deletion-requested pass | A token proves who someone is, not that they may still act. Passing `pending_verification` is what keeps the verification screen reachable; refusing a suspended caller with 403 rather than 401 keeps the session alive so the app can say why |
| The verifier's status survives the guard | `verify()` rethrows `AuthError` unchanged; `toErrorEnvelope` maps it and adds the refusal code to `details` | 401 means discard the session, 503 means keep it and retry. Re-raising both as `UnauthorizedException` would sign every user out during a key-endpoint outage |
| Two guards, in a stated order | `APP_GUARD: SessionGuard` then `APP_GUARD: WorkspaceGuard` in `app.module.ts` | Nest runs global guards in registration order and the second reads what the first attached. Swapped, every tenant route would answer 401 "no session to scope" for a request whose real problem was access — a refusal that looks correct and describes the wrong layer |
| A workspace id in a path is resolved to a grant or the request ends | `auth/workspace.ts`: `findWorkspaceAccess` → `GrantedWorkspace`, which is the only producer of a `TenantScope` in this app | The URL segment is the only tenant input anywhere, so the pair the repository uses is copied from the membership row that the lookup returned. A handler that wanted a different tenant would have to construct the grant by hand, and the type says which fields came from where |
| The role check reads the verb, not a decorator | `actionFor(method)` plus `NON_WRITING_ROLES` in `auth/workspace.ts` | A per-route permission decorator is a rule that has to be remembered; a method is already on the request. Unmapped roles are refused outright rather than defaulted, so a seventh role can read and cannot write until somebody says otherwise |
| A controller never opens a tenant session | `leads/leads.service.ts` (`listGrantedLeads`, `addManualLead`) and `campaigns/campaigns.service.ts` (`listGrantedCampaigns`, `readGrantedCampaign`, `approveGrantedCampaign`) are the only `withTenantSession` call sites in `apps/api` | Two files and one grep are auditable; a service class whose methods can be added to without anyone noticing is not. The functions refuse anything but a `GrantedWorkspace`, so the scope cannot be invented at the call site |
| An archived workspace refuses writes inside the grant | `toGrantedWorkspace` in `auth/workspace.ts`, on the `archived_at` column the lookup already returns | Decided once, in the one place every tenant route passes through, so a controller mounted later inherits it instead of remembering it. Reads are untouched: the promise archiving makes is that the totals stop moving, not that the history becomes unreadable |
| A write that needs a record files it in its own transaction | `approveGrantedCampaign` calls `recordAuditEvent` after `approveCampaign`, inside the same `withTenantSession` body | The audit row and the state it describes either both exist or neither does. Filing it afterwards means a crash between the two leaves an approved campaign with no account of who approved it — and filing it before means a refused approval leaves a trail entry for a decision nobody made. The live suite proves the second case: a rejected approval rolls the plan stamp back and the trail stays at one row |
| A route asks for a version, not for a row id | `approveCampaignSchema` takes `version`; the lookup is `(campaign_id, version)` inside the session | The body a client can be given is the thing it can be shown. Naming a `planVersionId` would let a request point at a plan of another campaign — a composite key would refuse it, but refusing a request that should never have been expressible is weaker than not accepting it. The detail route lists the campaign's plan versions newest-first for the same reason: an approval the UI cannot ask for is an approval that gets guessed |
| The next resource gets the same indistinguishable answer | `NO_SUCH_CAMPAIGN` in `campaigns/campaigns.controller.ts`, thrown for a campaign in another workspace, for an id that is not a UUID, and for a random one that was never issued; the same sentence for an approval of any of them | The workspace rule one increment earlier, applied one level down: if a foreign campaign id answered differently from a typo, a caller with a valid session in their own tenant could walk uuidv4 space asking which campaigns exist. A version the campaign never had answers its own 404 — still no identifiers in it, and the suite asserts no digit appears, so the one refusal a client has to act on does not become the enumeration channel the campaign answer closed |
| A request's shape is checked at the boundary and nowhere else | `packages/schemas/src/lead.ts` and the three route schemas in `campaign.ts` (`campaignListQuerySchema`, `approveCampaignSchema`, `campaignIdSchema`), all `.strict()` | Unknown keys are refused by name rather than stripped, so a caller cannot ask for a research-origin lead and be handed a manual one, approve a budget alongside a plan, or ask for page three and be given page one. A listing filter outside the status enum is a 422 rather than an empty page, because a typo that returns nothing reads to a user as "no campaigns". Zod 4 infers `string` from `z.uuid()`, so ids are branded here at the boundary rather than deep in a repository where the cast would be invisible |

Not built yet: OpenAPI generation, and the business routes beyond leads and campaigns — job detail, lead status transitions, campaign start, contacts, deals and exports. The envelope rules above are what those will inherit, along with the constraints that came with the first real routes: a handler takes its account from `@CurrentPrincipal()` and its tenant from `@CurrentWorkspace()`, so neither can be aimed at somebody else by passing an id; anything a verb can answer is derived from the verb rather than from a note beside the route. The audit trail is not one of those automatic inheritances: `recordAuditEvent` is a call a service makes inside its own transaction, and so far only the approval route makes it. The routes that will also owe one are named in docs/security.md.

## Data access as built

The layer under the API: how a research result becomes a row, and what happens when the database says no.

| Rule | Where it is enforced | Why |
| --- | --- | --- |
| A repository call cannot choose its own tenant columns | `recordEvidence`, `recordCompany`, `recordContact` read `organization_id`/`workspace_id` from the session's verified claims | `workspace_id` being writable by the caller is the hole row-level security is not supposed to have to plug alone |
| A claim, its value and its citation cannot disagree in the argument | `DomainClaim` and `ContactClaim` in `repositories/companies.ts` | The constraints stay as the authority; the union only moves the mistake to compile time, where it is cheaper |
| A rejected write arrives as a named rule with the field to correct | `constraint-errors.ts` maps constraint names, and reads the column for `23502` | A caller can fix `domainEvidenceId`. Nobody can fix `business_entity_..._check`, and a 500 teaches the operator nothing |
| Not every server error is a data rule | codes outside the map are returned untouched | A `22012`, a deadlock or a lost connection dressed up as a constraint becomes a client error that is never investigated |
| Reading another tenant's row answers "not found" | `findCompany` and `findEvidence` return `undefined` | The policies filter rather than refuse, so an error here would leak that the row exists |
| A rejected write ends the session | `withTenantSession` will not call an aborted transaction a commit | Measured: PostgreSQL answers `COMMIT` after an abort with the tag `ROLLBACK` and **no error**. Without the check, the caller stores nothing and reports success |
| Tolerating one refusal takes a savepoint | `session.attempt()` in `session.ts` | The pipeline has to move on after a dedup collision. Catching the error by hand trips the rule above, which is why the helper exists and why it only swallows a classified refusal |
| An unclassified check constraint cannot be added quietly | the live suite compares `pg_constraint` against `KNOWN_CONSTRAINT_NAMES` | A migration that adds a rule nobody named would otherwise reach a user as a 500 |
| Budget, approval and explanation are the table's business | `campaign_spend_requires_approval`, `campaign_spent_within_budget`, `campaign_shortfall_explained`, `research_job_incomplete_explained` | The worker that overruns a budget or reports a search that never ran is code nobody is reviewing at the time; the row is |
| A rule that must survive an absent value says so in its expression | `stated()` in `schema/common.ts` | Measured on the live server: a `CHECK` is satisfied unless its expression is FALSE, and `length(trim(NULL)) > 0` is NULL. Three campaign and job rules were silently void until the suite proved it |
| Timestamp ordering forgives 60 seconds of drift | `clockSkew` in `schema/common.ts` | The API stamps `queued_at`, a worker stamps `started_at`, and they are different machines. A strict comparison refuses legitimate writes on NTP drift while still refusing hours of nonsense |
| An approved plan is a row, never a column | `research_plan_version`, unique on `(campaign_id, version)` | "What did the user actually agree to?" has to be answerable after the campaign ran, including against a plan that was later replaced |
| Approval is a compare-and-set | `approveCampaign` updates both rows conditionally and throws `CampaignNotApprovableError` | Two people approving at once must not both land, and the loser has to find out rather than quietly rewrite who approved |
| A redelivered queue message cannot double-charge | unique `(workspace_id, campaign_id, idempotency_key, attempt)` on `research_job` | BullMQ redelivers after a crash. Without the key, the retry is a second paid provider call and a second copy of every lead |
| What was searched cannot be rewritten | `source_query_run` has insert and read policies only, and `scalevia_app` holds no `UPDATE` or `DELETE` grant | The table is the account of what went out. An editable result count is a falsifiable one; a correction is a new row |
| A lead's status decides what else the row must say | `lead_ranked_status_needs_score`, `lead_disqualified_explained`, `lead_duplicate_names_survivor`, `lead_decision_attributed`, `lead_contacted_needs_time` | A list of "qualified" leads that nobody scored, or a pile of disqualifications nobody can explain to the owner, is the failure mode this product exists to avoid |
| One company is one lead per campaign | partial uniques `lead_entity_within_campaign` and `lead_entity_without_campaign` | A campaign run twice against the same target must not become three prospects, and a lead filed outside any campaign still cannot be duplicated |
| A score has to agree with its own explanation | `lead_score_display_matches_value`, `lead_score_threshold_met_matches_value`, `lead_score_below_coverage_floor_unranked`, `lead_score_weights_sum_to_whole` | The stored verdict is derived from the stored number, and the number is derived from the four dimensions. A row where the display says 74 and the value says 680 is a row a user cannot be shown |
| A score that was explained once stays explained | `lead_score_reason` requires a non-blank factor and detail, a contribution inside the scale, and a unique position per version | The explanation is the product. A reason line that says nothing, or two lines both claiming position 0, reads as a bug the user has to diagnose |
| Scoring history is write-once too | `lead_score_version`, `lead_score_dimension` and `lead_score_reason` carry insert and read policies only, with no `UPDATE` or `DELETE` grant to `scalevia_app` | Re-scoring a lead is a new version, so "why did this say 71 last week?" stays answerable |
| Which columns a status fills in is decided in TypeScript | `moveLeadStatus` in `repositories/leads.ts` passes three booleans instead of testing `$2 in ('disqualified', 'duplicate')` in SQL | Measured: a parameter reused against bare literals is deduced twice with two different types, and PostgreSQL refuses the statement as `inconsistent types deduced` |
| A deal is counted in the board it was opened in | `crm_deal_stage_fk` is the composite `(workspace_id, pipeline_id, stage_id) → crm_stage(workspace_id, pipeline_id, id)`, and `repositories/crm.ts` reads the board from the stage rather than accepting one | A bare stage id proves the stage exists somewhere in the workspace, not that the deal and the stage share a board. Without the composite key a cross-board move is a valid-looking row reported inside the wrong pipeline total |
| A second board does not double a company | partial unique `crm_deal_one_open_per_lead_within_pipeline` on `(workspace_id, pipeline_id, lead_id)` where neither stamp is set | §11 wants independent pipelines per channel, which needs one live deal per lead *per board* — a plain unique would refuse the legitimate case and a non-unique one would add the same company to two totals |
| A price is an amount and a currency, or neither | `crm_deal_amount_pairing`, `crm_deal_amount_non_negative`, `crm_deal_currency_iso` | Amounts are integer minor units, so a column of figures with no currency beside them is a sum waiting to be wrong |
| An outcome that was reported stays reported | `crm_deal_outcome_frozen`, a `BEFORE UPDATE` trigger refusing with `42501`; `moveDeal` refuses the same move first, with a reason | Measured: a row-level-security `WITH CHECK` cannot compare the stored row with the incoming one, so the policy version accepted clearing `won_at`. Reopening a deal takes `scalevia_admin` *and* `app.crm_mutation`, as the audit trail does |
| The trail refuses the session that wrote it | `audit_event` is granted `INSERT, SELECT` to `scalevia_app`, with `audit_event_append_only` firing `reject_audit_mutation()` on `BEFORE UPDATE OR DELETE` unless the role holds `scalevia_admin` *and* the transaction sets `app.audit_mutation` | A record a user of the system can edit is not a record. Being append-only also has to be usable by the session writing it, so the two policies compare only the tenant pair with no role claim: the suite files an entry from a scope that carries no user and asserts `actor_user_id` is NULL rather than invented, which is the shape a future worker run needs |
| Migrations run before the test files, not inside them | `tooling/vitest-database-setup.ts` | `pg_advisory_lock` taken while holding one of five pooled connections made unrelated suites time out with no shared state |

| A token does not choose how it is verified | `verifier.ts` pins the algorithm set from configuration before any key lookup: `jwks` mode allows ES256/RS256 only, `secret` mode HS256 only | Reading `alg` from the header is the confusion attack — the provider's public key is public, so an HS256 token signed with it verifies as a valid session. `alg: none` never reaches a key lookup either |
| A valid signature is not a session | `identityFromClaims` in `claims.ts` requires a UUID `sub`, refuses the provider roles `anon` and `service_role`, and reads `email_verified` as true-or-unverified | Measured: a Supabase publishable/anon key is itself a correctly signed JWT with the right issuer and an expiry years out. Without this gate it would be the most durable session in the system |
| An unprovable token is the provider's fault, not the caller's | `failures.ts` maps each of the fourteen codes to 401 or 503, and anything unclassifiable — an unreachable key endpoint — to 503 | 401 tells the client to discard its session and show sign-in; 503 tells it to keep the token and retry. Returning 401 because the key server was down signs every user out of a working session during a provider outage |
| The acting user is a claim the session sets | `app.user_id` in `withTenantSession`, written beside the tenant pair in one `set_config` and read back before the body runs | A client-supplied user id is a claim about somebody else. Reading the claims back is what catches a server that ignored them, which would otherwise run every query against a scope nobody chose |
| Identity policies only ever read a caller's own rows | `app_user_self`, `membership_self`, `workspace_member_self`, `workspace_visible_to_its_members` — migration 0008, all `FOR SELECT` | Permissive SELECT policies are OR'd with migration 0001's organization policies, so a new one can widen what a caller sees about itself and nothing else. `WITH CHECK` is untouched: the ability to see a tenant is not the ability to write into it |
| An account is found by its subject, never by its address | `resolveSignedInUser` keys on `identity_subject`; `app_user_email_unique` turns a collision into `IdentityEmailTakenError` on the insert path and on the update path | An email can be released and re-registered by somebody else. Resolving on it, relinking a subject onto an existing row, or renaming an account onto a colleague's address hands the new owner the previous one's companies, leads and history |
| A workspace you may not open is indistinguishable from one that does not exist | `findWorkspaceAccess` returns `null` for both, and `WorkspaceGuard` answers 404 with one constant sentence — for a stranger, for a missing row, and for an id that is not a UUID. `GET /auth/workspaces/:workspaceId` reads that same grant | A distinguishable 403 is an enumeration oracle for workspace ids, which are UUIDs the API hands out in URLs and error pages. One answerer for both questions also means the listing and the detail cannot disagree, and no route can be added that answers the second question differently. A 403 exists in this layer only for a caller already proven to be a member, where the extra fact costs nothing |

Not built yet: the signup and password-reset flows against the provider, the tables the CRM board leans on but a deal does not (`task`, `activity`, `note`, `custom_field`), a route that reads the audit trail back, and any read that pages — the leads, campaigns and plan listings are capped at 100 by their repositories, and both list routes refuse a `?limit=` they cannot honour. The step from a principal to a tenant session is built: `WorkspaceGuard` combines `request.auth` with `findWorkspaceAccess` and hands the result to `withTenantSession`, which is what all five business routes run on.

## Package boundaries

| Package | Responsibility | Must not |
| --- | --- | --- |
| `schemas` | Zod schemas shared by API, web, workers | import DB or HTTP code |
| `domain` | entities, invariants, status machines | know about providers or frameworks |
| `scoring` | ICP fit, evidence confidence, opportunity, contactability | persist anything |
| `research-connectors` | one adapter per provider: search, crawl, enrichment, validation | write to the database |
| `source-policies` | per-connector retention/storage/display/attribution rules | be bypassed by callers |
| `data-validation` | email/phone/url normalisation, verification status transitions | invent values for missing data |
| `intelligence` | workspace memory, strategy versions, experiments | mutate production code or permissions |
| `auth` | session/token verification, RBAC primitives | be the only tenant check |
| `configuration` | env parsing, per-stage defaults | contain secrets |
| `api-client` | typed client generated from OpenAPI | duplicate schema definitions |
| `ui` | design system, light/dark, accessible primitives | embed business logic |

Connectors return **normalized internal records plus evidence**; the orchestrator persists. This keeps provider swap (`Brave` → another search API) a one-file change and keeps provider terms enforceable in one place.

## Research orchestrator

One orchestrator with explicit, testable stages — not dozens of autonomous agents. Stages are the 25 steps in specification §6, grouped into six resumable phases:

`plan` → `discover` → `resolve` → `investigate` → `verify` → `qualify`

Each phase:
- reads its input from Postgres (never from memory of the previous call),
- writes a `ResearchJob` step record with counts and cost,
- is idempotent — keyed by `(campaignId, stage, entityKey)` so a retry does not double-charge or duplicate a lead,
- can be cancelled between stages,
- records which sources were *actually* queried. "Searched" is a persisted fact, not an assumption.

Iteration: after `qualify`, if requested count is unmet and missing-field analysis shows headroom within budget, the orchestrator may schedule another `discover` pass with refined queries. The shortfall report is always emitted; the loop ends on budget, exhaustion of new candidates, or the iteration cap.

## Data store

PostgreSQL is the only source of truth. Redis holds queues, rate-limit counters, and transient progress events — never primary data. `pgvector` for semantic similarity in deduplication and niche clustering; `PostGIS` only where radius/service-area queries actually need it (added when the first geographic filter is implemented, not before).

Full model: [database-design.md](file:///E:/ScaleVia/scalevia-signal/docs/database-design.md).

## AI layer

A model-provider abstraction (OpenAI/Anthropic/other behind one interface) with structured output, tool calling, token accounting per campaign, model fallback, and prompt versioning. No vendor hardcoded in domain code.

The LLM is used for what it is good at and constrained where it is not:

| Task | Method |
| --- | --- |
| Query generation, extraction from pages, summarisation, draft outreach | LLM with structured output |
| Whether a contact may be stored/exported | deterministic policy code |
| Score arithmetic and thresholds | deterministic code |
| Tenant authorisation | deterministic code |
| Fact presentation | only fields with an `EvidenceRecord` |

A model claim is never authoritative on its own: extraction results land as *candidate* fields with a confidence, and become verified facts only through the verification pipeline.

## Desktop

Tauri 2 + Rust. It is a native shell around the packaged web frontend, not a URL shortcut: native window lifecycle, OS credential storage for the session token, OS notifications, file import/export, signed updater, and a local cache of workspace data and unsent drafts that syncs on reconnect. Heavy research stays in the cloud.

Requires the Rust toolchain, which is **not installed** on this machine.

## Blocking unknowns

- Where PostgreSQL/Redis will run (no Docker locally).
- Whether search/enrichment provider credentials exist yet — Phase 2 needs at least one real search API key before any vertical slice is honest.
- Tauri/Rust and code-signing certificates for Windows distribution.
