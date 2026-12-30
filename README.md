# ScaleVia Signal

Global AI business intelligence, prospect research and client acquisition software.

**Tagline:** Intelligence That Finds Opportunity.

**Developer:** Karan Kumar
**Repository:** https://github.com/karankumar56/scalevia-signal (public)

The authoritative product specification is [docs/PRODUCT-SPECIFICATION.md](file:///E:/ScaleVia/scalevia-signal/docs/PRODUCT-SPECIFICATION.md). It supersedes earlier drafts and product names.

## License

AGPL-3.0-only, see [LICENSE](file:///E:/ScaleVia/scalevia-signal/LICENSE). Copyright Karan Kumar / ScaleVia AI, 2026.

Chosen so the project can be genuinely open source without a hosted clone staying closed: anyone may run, study and modify it, and anyone offering a modified version over a network must make that version's source available to the people using it. The agency's own deployment is unaffected — using an unmodified copy, or a modified one internally, imposes no release obligation.

## What this product must actually do

A user describes what they sell, defines an ideal customer profile and a target market, and the system returns **real businesses** that fit — with the official website, available business email and phone, the evidence behind every claim, a contact-reliability status and a recommended next action.

If 100 prospects are requested and only 63 qualify, the product returns 63 and explains the shortfall. Lead counts are never inflated to hit a target.

## Current status

Phase 1 — working foundation. The database exists with nine migrations applied and reachable from code, including the lead, scoring and CRM tables; the API serves real HTTP traffic, every route is private until it says otherwise, and five business routes run behind a resolved workspace grant with role checks — leads read and added, campaigns listed and read, and the approval that turns a plan into a budget, which is the first write in the product that files an audit record. The web app and desktop shell are not started.

| Area | State |
| --- | --- |
| Monorepo scaffold | Created (npm workspaces, TypeScript strict config) |
| Architecture / database / security / roadmap docs | Written |
| Shared primitives, Zod contracts, domain transitions | Built — tested |
| Explainable scoring, source governance policy | Built — tested |
| Research connector safety layer (SSRF, DNS pinning, robots, extraction, budget) | Built — tested |
| Database connection + TLS trust for Supabase | Built — verified against the live server |
| Migrations 0000 (tenancy, audit, evidence spine, first fact tables) | Applied to Supabase, Postgres 17.12 |
| Migration 0001 (row-level security, restricted roles) | Applied — 11 policies, cross-tenant tests pass |
| Migration 0002 (campaigns, plan versions, jobs, query runs) | Applied — 4 tables, 5 enums, 49 check constraints |
| Migration 0003 (row-level security for the execution tables) | Applied — query runs are insert-and-read only for the app role |
| Migration 0004 (leads, score versions, dimensions, reason lines) | Applied — 4 tables, 3 enums, 38 check constraints, 15 foreign keys |
| Migration 0005 (row-level security for the lead tables) | Applied — 7 policies; a score that was stored cannot be edited by the app role |
| Migration 0006 (CRM pipelines, stages, deals) | Applied — 3 tables, 1 enum, 15 check constraints, 8 foreign keys |
| Migration 0007 (row-level security for the CRM tables) | Applied — 3 policies, plus a trigger that keeps a closed deal's outcome closed |
| Migration 0008 (`app.user_id` claim) | Applied — `current_user_id()` plus 4 `SELECT`-only policies keyed to the caller's own rows |
| Tenant session layer (`withTenantSession`) | Built — commit, rollback and claim-carryover verified live |
| Repository layer (evidence, companies, contacts) | Built — field round-trip, named refusals and transaction consequences verified live |
| Execution repositories (campaigns, plans, jobs, source coverage) | Built — budget, approval, replay and searched-or-not refusals verified live |
| Lead repository (origins, status machine, scoring history) | Built — provenance, deduplication, decision attribution and score self-agreement refusals verified live |
| CRM repository (boards, columns, opportunities) | Built — cross-board moves, half a price, an unexplained loss and a second open deal refused live |
| Audit trail writer (`repositories/audit.ts`) | Built — files under the session's own tenant pair, refuses an entry aimed at another workspace and an actor the identity table has never heard of, and cannot rewrite or delete what it wrote; 12 live tests |
| Access-token verification (`packages/auth`) | Built — 82 tests, including the live project's own published key set and discovery document |
| Identity → account provisioning (`repositories/identity.ts`) | Built — subject-keyed provisioning, the email-collision refusal, and the identity-keyed read policies verified live |
| Authorisation guard (`SessionGuard`, bound as `APP_GUARD`) | Built — every route private unless it says `@Public()`; 17 token shapes refused before the database is contacted |
| Authenticated routes (`/auth/me`, `/auth/workspaces`, `/auth/workspaces/:id`) | Built — driven over real sockets with locally signed tokens against the live database; suspended, deleted and merged identities each refused with their own status |
| Tenant grant (`WorkspaceGuard`, second `APP_GUARD`) | Built — a `:workspaceId` in a path is resolved to a role-checked scope or the request ends; the string from the URL reaches no column, the grant is the only producer of a `TenantScope` in the API, and an archived workspace refuses a write with 409 while still reading |
| Per-operation role checks | Built — the verb decides read/write, `viewer` writes nothing anywhere, an unrecognised role is refused both ways; no grant answers the indistinguishable 404, a forbidden verb answers 403 naming the role |
| First business routes (`GET`/`POST /workspaces/:id/leads`) | Built — over `repositories/leads.ts` with the scope from the grant; strict request schemas refuse a body that names its own tenant, origin or author; 18 live tests |
| Campaign routes (`GET` `/workspaces/:id/campaigns`, `GET …/:campaignId`, `POST …/:campaignId/approvals`) | Built — the same grant and the same 404 for another tenant's campaign, a typo and a random uuid; an approval names a plan **version** rather than a row id, stamps campaign and plan in one compare-and-set and files `campaign.approved` in the same transaction; 24 live tests |
| Enum parity between schema, contracts and scoring | Built — `schema/enums.test.ts` fails if the two sides drift, or reorder |
| API process: config validation, request identity, error envelope | Built — driven over real HTTP, booted as a process |
| Health endpoints (`/health`, `/ready`) | Built — `/ready` probes the live database and answers 200 or 503 with a reason code |
| Automated tests | 951 passing across 52 files; `tsc --noEmit` clean |
| Web app, desktop app, research workers | Not started |
| Live provider connectors | Not started — Brave key verified working, connector not written |

Verification status: the connector layer is exercised by unit and local-socket tests only — no real provider has been crawled, so do not read the green suite as proof that research works. The database layer is different: `tenant-isolation.test.ts` and `session.test.ts` run against the live Supabase project and assert the real rejections (a confirmed fact with no evidence row, evidence borrowed from another workspace, a scoped session reading another tenant's rows, an audit-row rewrite) plus the session layer's own contract (a commit that persists, a throw that rolls back, and no tenant claim left on a connection the pool hands to the next caller). Those are PostgreSQL behaviour, not mocks. The repository layer above them is tested the same way: `packages/database/src/repositories/repositories.test.ts` writes a company whose domain is confirmed by evidence stored in the same session and reads every column back, provokes each refusal the schema declares and checks the reason it is translated into, and asserts the transaction consequence — a session whose body swallowed a rejected write raises instead of reporting success, because PostgreSQL answers a `COMMIT` issued after an abort with `ROLLBACK` and no error at all. `session.attempt()` is how one refusal is tolerated, and the suite shows it undoes exactly that unit's rows. The execution tables are tested the same way: `execution.test.ts` opens a campaign, approves its plan, then tries to spend past the cap, start without an approval, close short of its target without saying why, replay the same queued message, and record a result count for a source it never searched — each one a PostgreSQL refusal with a named reason, not an assertion about a mock. That suite earned itself on the first run: three of those rules were **void** as written, because a `CHECK` is satisfied whenever its expression is not FALSE and `length(trim(NULL)) > 0` is NULL. Two tests reported a success where a refusal was expected, which no type checker would have caught. `leads.test.ts` holds the lead layer to the same standard: a researched lead with no campaign, a manual lead with no author, the same company twice inside one campaign, `discovered` jumping straight to `qualified`, a disqualification that says nothing, a duplicate that names no survivor, a decision nobody made, a score whose displayed number disagrees with the stored one, a version confident enough to rank on coverage below its own floor, and a reason line citing evidence from another workspace — each refused by PostgreSQL with a name this package translates. That suite found two real problems on its first run: `moveLeadStatus` reused one query parameter both as an enum and against bare literals, which PostgreSQL refuses as `inconsistent types deduced for parameter`, and two tests asked for a status change the domain machine has never allowed. `crm.test.ts` puts the board under the same pressure: a column borrowed from another board, a deal moved sideways onto a different board, a price with no currency, a loss that says nothing, a second open opportunity for the same lead, an archived board asked to take work, one workspace reading another's board — each refused, and refused by name. That suite measured a limit of the tool rather than of the design: a row-level-security `WITH CHECK` cannot compare the stored row with the incoming one, because a table-name qualifier inside the expression binds to the new row on both sides of the comparison. The first version of "a won deal stays won" therefore passed a write it should have refused; the rule now lives in a `BEFORE UPDATE` trigger, proven by clearing `won_at` through the owning connection and watching the trigger refuse what the policy had accepted. The API layer is tested the same way it will be used: `app.http.test.ts` boots the application on an ephemeral port and sends real requests, so the assertions are about the bytes a client receives — status codes, headers, the JSON envelope, a CORS preflight, a body the parser rejected. Redaction is not taken on trust: the suite fails when credential redaction is disabled or when a 5xx is allowed to repeat its cause. The identity layer is tested the way it will run: `packages/auth` verifies tokens signed with real ES256 and RS256 keys against a key set served by a real local HTTP server — nothing stubbed — and `live-provider.test.ts` asks the actual project what it publishes, then tries to get a forged token past it. That file skips with a warning rather than passing silently when `.env` names no provider, so a green run on a fresh clone does not mean the live assertions ran. `identity.test.ts` then asks the database what an identity may see: the same workspace listing read through the repository and through a policy-bound session has to agree, a revoked organization membership hides its workspaces but not its own rows, a session with no identity claim cannot reach the membership rows outside its own organization, and a session carrying an identity that names no user sees exactly what an anonymous one sees — the workspace it was pointed at, and no other; two subjects cannot share an address, and a deleted account is refused with `last_sign_in_at` read back to prove nothing was written. Three things had to change on the first run: a multi-row insert whose placeholders did not match its parameter list, fixture subjects that were readable strings rather than the UUIDs GoTrue actually issues, and two assertions that assumed the new policies were the only ones on those tables — migration 0001 already lets a member read their organization's users and roles, so the tests now name which row arrives through which policy instead of counting rows.

The authorisation layer is tested so that "refused" cannot mean "never reached the check". `session.guard.test.ts` is handed a database handle that counts every connection attempt and rejects it, so a pass with zero touches proves the token was refused before any query ran — and the one test that expects a touch (a lower-case `bearer` scheme, which the parser legitimately accepts) proves the fixture would have noticed otherwise. Seventeen caller-chosen token shapes are driven through it that way, each asserted to keep its own failure code rather than collapsing into a generic unauthorised response, and each also checked against the status the provider's code implies. `auth.http.test.ts` then runs the same guard for real: the app boots on an ephemeral port, tokens are signed locally with the GoTrue claim shape, and the assertions are the bytes a client gets — three 401s with `retryable: false` and `{"path": "authorization", "issue": "token_missing"}`, no `app_user` row created by a request whose token was never verified (counted before and after), a first sign-in that provisions and returns the lower-cased address, a suspended account answering 403 rather than the sign-out instruction of 401, an erased one refused at provisioning, and another tenant's workspace id answering exactly what a nonexistent one answers. That suite also caught a defect its own repository test had missed: `resolveSignedInUser` mapped the taken-address collision on the insert path only, so an existing account presenting a colleague's address — the ordinary case of changing a primary email at the provider — surfaced as a raw `23505` and a **500** instead of a 409. Both write paths translate now, with a live repository test for the update case. Adding a sixteenth live suite to this run also made the run itself flaky in a way worth naming: the readiness probe answers in 2 s or reports `timeout`, the pool is willing to wait 15 s for a connection, and Vitest's default per-test budget is 5 s — so with eight live files each holding their own pool, a test that was merely queueing was reported as a failure. The live suites now declare a 20 s budget (the pool's own 30 s `statement_timeout` still ends a genuinely stuck statement), the readiness assertion prints the refusal it got, and the `/ready` test warms its pool in its hook. Two consecutive full runs, both green.

A grant is only real if a row lands under the tenant it names, so the first business routes are tested against the live database rather than against an expectation. `workspace.guard.test.ts` hands the guard a handle that records every statement and its parameters, so the assertions are about what the process actually asked the database: one query with the caller's id and the path's workspace id as its parameters and no second query, the tenant pair copied from the returned row rather than from the URL, a route without `:workspaceId` passing through with zero queries, and a `@Public()` handler staying unscoped. The role table is walked rather than sampled — every value in `organizationRoleSchema` against both actions — plus a role the enum does not contain, which is refused for reads and writes alike and asserted not to echo the raw value back. `leads.http.test.ts` then runs it over real sockets against Supabase: a lead created through `POST /workspaces/:id/leads` is read back on the owning connection with `organization_id`, `workspace_id` and `added_by_user_id` equal to the grant's and the session's, a member of a second tenant cannot see it, a viewer's read is a 200 and its write a 403 that leaves the row count unchanged, a body naming `workspaceId`, `organizationId`, `origin` or `addedByUserId` is refused by field name with zero rows written, a company belonging to another workspace is a 409 `company_missing` rather than a row that points across the boundary, the same company twice is a 409 `duplicate_lead_in_workspace` with the count still one, and a stranger's workspace, a nonexistent one and a malformed id answer byte-identical 404s. One limit of that proof is stated in docs/security.md rather than glossed: `lead`'s policy is `FOR ALL` and compares only the two tenant claims, so the difference between a `manager` and a `viewer` exists solely inside this API process. The other thing left open there — whether an archived workspace should stop taking writes — was put to the owner and answered at the start of the next increment. 905 tests across 50 files, two consecutive full runs green.

A grant that only ever protected one table was still a claim, so the read side moved behind it and the write that starts a campaign came with it: `apps/api/src/campaigns/` now serves `GET /workspaces/:id/campaigns`, `GET /workspaces/:id/campaigns/:campaignId` and `POST /workspaces/:id/campaigns/:campaignId/approvals`, and `campaigns.http.test.ts` drives all three over real sockets against Supabase with locally signed tokens. The assertions are about rows, not responses. A manager's approval returns 201 and the suite then reads the campaign on the owning connection to find `status` `approved`, `approved_by_user_id` equal to that account's id, `approved_at` a timestamp the request never carried, the named plan version stamped and its sibling untouched, and one `audit_event` row whose `request_id` matches the correlation id in the response and whose `detail` JSON is the plan version, the requested count, the currency and the budget cap as they stood at that instant. The refusal cases are the same kind of check: a viewer's approval is a 403 naming the role and leaves the campaign `draft`, the plan unstamped and the trail empty; a second approval of the same campaign is a 409 `conflict` with `retryable: false` — and the plan it had already stamped is unstamped again afterwards, which is the transaction rollback observed as data rather than asserted about a mock; a version the campaign never had is the same 404 as a campaign in another workspace or an id that is not a UUID, with no digits in it to enumerate against; and a body that tries to approve a bigger budget is refused naming all four invented fields while the stored cap stays at 5000 minor units. The archived board answers 200 to both reads and 409 to the write with nothing filed, and a caller who is not a member there gets the missing-workspace 404 instead — membership before state, proven by the order. `audit.test.ts` holds the trail to the same standard one layer down: twelve cases, all through a row-level-security session, covering the tenant pair a row is filed under, a null actor for a scope with no user, `actor_ip` asserted empty rather than trusted, the four refusals (blank action, unknown actor, foreign workspace, and the trigger refusing an update and a delete of the entry that was just written), newest-first reads with filters, nothing visible to another tenant, the 100-row cap against a fixture that wrote 105, plus the role's privileges asked of `has_column_privilege`/`has_table_privilege` and the constraint names read out of `pg_constraint`. Teardown for the last of those is the retention flag's actual use case: `begin; set local app.audit_mutation = 'on'; delete …; commit`. Re-running this file's own curl record against the booted process then found something no test had asked about: every handler marked its success body `no-store` and the exception filter marked none of its refusals, so `cache-control: no-store` is set in the filter now — one place, covering the 401s, 404s, 413s and 400s that are decided before a handler exists, asserted over real sockets. 46 new tests, 951 across 52 files.

## Running the API locally

```bash
npm install
npm test              # everything, including the live-database suites
npm run typecheck
npm run api:dev       # reads .env, listens on http://127.0.0.1:3001
curl http://127.0.0.1:3001/health
curl http://127.0.0.1:3001/ready
curl -i http://127.0.0.1:3001/auth/me   # 401 — every route but the two above needs a session
curl -i http://127.0.0.1:3001/workspaces/$(node -e 'console.log(crypto.randomUUID())')/leads   # 401 before the workspace is looked up
curl -i http://127.0.0.1:3001/workspaces/$(node -e 'console.log(crypto.randomUUID())')/campaigns
curl -i -X POST -H 'content-type: application/json' -d '{"version":1}' \
  http://127.0.0.1:3001/workspaces/$(node -e 'console.log(crypto.randomUUID())')/campaigns/$(node -e 'console.log(crypto.randomUUID())')/approvals
```

`/health` answers without touching anything else, so it is what a process supervisor should watch. `/ready` runs the probes and answers 200 or 503; it reports which dependency failed and a machine-readable reason code, never the driver's own text. Everything else, including the three `/auth` routes and the five business routes, sits behind `SessionGuard` and answers 401 with `{"path": "authorization", "issue": "token_missing"}` until it carries `Authorization: Bearer <access token>` — the caller's own session token, never the publishable/anon key. Verified against this process on 2026-12-30: `/health` and `/ready` answer 200 (the probe reports its own duration, 594 ms on a warm pooler), `/auth/me` answers 401 `token_missing`, a non-decodable bearer answers `token_malformed`, an HS256-signed one answers `token_algorithm` because a hosted project pins the API to ES256 or RS256, and `GET`/`POST /workspaces/…/leads`, `GET /workspaces/…/campaigns` and `POST …/campaigns/…/approvals` answer those same 401s — including with `?limit=1`, a `?status=` outside the enum, a campaign id that is not a UUID and a workspace id that is not one either, which is the proof that a session is decided before the query string is parsed, before the path ids are validated and before any workspace is looked up. Every one of those refusals carries `cache-control: no-store` — set in the exception filter, so it holds for the responses that never reach a handler: the unmatched `/campaigns` (singular, no workspace) answers the envelope's 404 with the same header. Node 22.12 or newer is required because `api:dev` loads `.env` through Node itself.

## Environment blockers on the development machine

Verified 2026-12-25:

| Tool | Status | Blocks |
| --- | --- | --- |
| Node v26.15.1, npm 11.21.3, git 2.56.1 | Present | — |
| Docker | **Not installed** | Nothing currently. Database hosting moved to Supabase; the self-host compose file comes with packaging. |
| PostgreSQL | **Not installed locally** | Nothing. Supabase hosts the database and all nine migrations are applied there — checked against `drizzle.__drizzle_migrations` (9 rows) and by reading for the objects each one creates: the lead and CRM tables, `current_user_id()`, and the `crm_deal_outcome_frozen` trigger. |
| Redis | **Not installed** | Needs a hosted instance, or a Postgres-backed queue. |
| Rust (rustc) | **Not installed** | Tauri 2 desktop client |

Nothing is silently skipped. Production data runs on managed cloud PostgreSQL rather than this machine, and the development machine is deliberately not the deployment target. See [docs/deployment.md](file:///E:/ScaleVia/scalevia-signal/docs/deployment.md).

## Repository layout

```
apps/
  web/                Next.js App Router application (primary cloud client)
  api/                NestJS REST API + SSE job progress
  desktop/            Tauri 2 + Rust native client (Windows first)
  research-workers/   BullMQ consumers running cloud research campaigns
  marketing/          Public product website
  browser-extension/  Chrome/Edge companion (later release)
packages/
  ui/ shared/ schemas/ configuration/ auth/ domain/ api-client/
  research-connectors/ source-policies/ intelligence/ scoring/
  data-validation/ utilities/
docs/
  architecture.md database-design.md research-engine.md security.md
  development-roadmap.md integrations.md deployment.md
```

Storage rule: this project, its `node_modules`, npm cache and build output stay on **E:** (`E:\ScaleVia\`). C: is low on space; the npm cache is pinned to `E:/ScaleVia/.npm-cache` in [.npmrc](file:///E:/ScaleVia/scalevia-signal/.npmrc).

## Owner decisions

**Resolved 2026-12-25 — branding.** The product belongs to ScaleVia AI. The earlier third-party company name is not part of this project and must not appear in code, documentation, UI labels, presets or exports; the four references in the specification were renamed and the Company field filled. A test asserts no vendor name leaks into a serialized scoring preset.

**Direction set — deployment.** Intended as an open-source release with hosted subscriptions later, and the owner's agency will operate it as a second tenant. The application therefore treats database host, model provider and search provider as configuration, never as fixed assumptions, and keeps tenant isolation independent of the deployment target so self-hosted installs stay correct.

**Resolved 2026-12-25 — database.** Supabase (Mumbai, `ap-south-1`) hosts PostgreSQL 17.12 with `pgvector` loaded. Connection strings live in `.env`, and the self-signed Supabase root CA is bundled at [config/certificates/supabase-root-2021-ca.pem](file:///E:/ScaleVia/scalevia-signal/config/certificates/supabase-root-2021-ca.pem) after being compared against the fingerprint the server presents, so TLS verifies instead of being switched off. [tooling/verify-database.mjs](file:///E:/ScaleVia/scalevia-signal/tooling/verify-database.mjs) re-checks both hosts on demand.

**Still owed:** backups before the agency stores real prospects (the free plan takes none), and a billing provider that can pay out to Pakistan (blocks Phase 5 only). Identity is settled — Supabase Auth, verified through `packages/auth` — and the publishable/anon key still has to reach the client environments. Brave credentials are issued and verified against the live index. Current list in [docs/development-roadmap.md](file:///E:/ScaleVia/scalevia-signal/docs/development-roadmap.md).

## Development rules carried from the specification

- Research quality over lead quantity. Every material fact needs traceable evidence.
- Never fabricate contacts, websites, business characteristics or buying signals.
- Never claim a source was searched when it was not; never claim coverage that does not exist.
- No bypassing logins, paywalls, CAPTCHAs, rate limits or platform restrictions.
- Mocks only in tests and development fixtures, never wired into production paths.
- Every visible button works, every filter filters, every dashboard number comes from persisted records.
