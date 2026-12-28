# Development roadmap

Phase numbering follows specification §21. **Current position: Phase 1, database layer applied and tested against the live project, tenancy/evidence and campaign/job repository layers verified against real rejections, API serving and validating real HTTP traffic.**

## Owner decisions

Recorded 2026-12-25.

1. **Branding — resolved.** ScaleVia AI owns the product and the earlier third-party company name is not part of this project. The four specification references were renamed and the `**Company:**` field filled; no vendor name may appear in code, docs, UI labels, presets or exports. Enforced by an assertion in [packages/scoring/src/presets/marketing-gap-10.test.ts](file:///E:/ScaleVia/scalevia-signal/packages/scoring/src/presets/marketing-gap-10.test.ts).
2. **Deployment shape — resolved in direction.** Production data lives in the cloud, not on the development machine. The product is intended for open-source release with hosted subscriptions later, and the owner's agency will run it as a second tenant. Consequences carried into the design: no single-machine assumptions, no provider or host baked into the application code, and every tenant boundary (`organization_id` + `workspace_id`) must hold for self-hosted deployments too.
3. **Docker — deferred, not needed for development.** The owner asked for it, then inspection showed the machine is not admin-privileged, has 7.9 GB RAM and no active hypervisor, so installing Docker Desktop would need elevation, a Windows feature enablement and a reboot to put a multi-GB VM on hardware that also runs the API, web app and a browser. Since the databases are moving to Supabase, nothing in the current phases requires it. Docker returns as a `docker-compose.yml` for self-hosting the open-source release, verified on a cheap cloud VM rather than this laptop.

4. **Data layer — resolved.** Supabase chosen as managed PostgreSQL. `pgvector` and `PostGIS` are enabled there, which is what the database design assumes. The application keeps to a standard connection string and the session pooler, so a self-hosted or rival Postgres remains a working target for open-source users.
5. **Search provider — resolved in choice, awaiting credentials.** Brave Search API selected and its terms verified (see [integrations.md](file:///E:/ScaleVia/scalevia-signal/docs/integrations.md)). The key has not been issued yet, so Phase 2 remains blocked.

## Still owed by the owner

1. ~~Brave API key~~ — issued and verified against the live index (five real Karachi businesses, 1.7 s).
2. ~~Supabase project connection string~~ — in `.env`, both hosts verified with real TLS. The Supabase root CA was downloaded, compared to the fingerprint the server presents, and committed to the repository.
3. **Identity provider** — Supabase Auth is the convenient answer now that Supabase is chosen, but it couples the product to the platform and complicates self-hosting. Deferred by the owner; must be settled before the Phase 1 auth build.
4. **Backups** — the free plan takes none. Needed before the agency stores real prospects, not before.
5. **Billing provider.** Must actually pay out to Pakistan; decision needed before Phase 5, not before.

## Phase 0 — plan and scaffold · done 2026-12-25

- Inspected the environment (Node 26.15.1, npm 11.21.3, git 2.56.1; no Docker/Postgres/Rust).
- Monorepo workspace tree on `E:\ScaleVia\scalevia-signal`, npm cache pinned off C:.
- Product specification copied in; architecture, database, research-engine, security, integrations and deployment docs written.
- No code, no migrations at commit time.

## Phase 1 — working foundation

Blocking prerequisite: a reachable PostgreSQL (**met** — Supabase, migrations applied) and Redis (not yet needed; the queue waits for the first job type, not for the API).

Built so far: shared value/money/result primitives, Zod contracts, domain transitions, explainable scoring, source governance policy, and the research connector safety layer (SSRF defence, DNS pinning, robots enforcement, extraction, budget accounting).

Database, added 2026-12-25: `packages/database` with Drizzle schema for organizations, workspaces, users, memberships, invitations, audit events, the evidence spine and the first two fact tables. Two migrations applied to the live project — `0000_tenancy_and_evidence`, then `0001_row_level_security` with a restricted role and eleven policies. `withTenantSession` is the access path on top of them: it switches role, sets both tenant claims inside the transaction, verifies the server honoured them, commits on success and rolls back on any throw. Isolation, the evidence-without-claim rejections, audit immutability and the session contract are verified against the real server, not mocked.

API, added 2026-12-25: `apps/api` on NestJS 12.7.6 — environment validation that refuses to start a process with a contradictory configuration, a request id attached before routing, one error envelope for every failure with redaction of anything credential-shaped, `/health` and `/ready` where readiness publishes probe names and reason codes instead of driver text, a CORS allowlist with credentials, and a body limit applied before any handler runs. Dependency injection uses explicit `Symbol()` tokens because the tests and the dev runner transform with esbuild, which cannot emit `design:paramtypes`. Tests boot the application on an ephemeral port and drive it with real requests, including a request written straight to a socket, so the assertions cover what a client receives rather than what a controller returns. `npm run api:dev` was run for real: the process booted against Supabase, `/ready` reported the database healthy in 58 ms, an unknown route answered with the JSON envelope, and a malformed body answered 400 `invalid_json` without repeating any of the submitted text. Disabling redaction makes the suite fail, which is the check that the leak assertions have teeth. The suite stood at 481 tests across 33 files at that point.

Repository layer, added 2026-12-26: `packages/database/src/repositories` writes the evidence spine, a company with its per-field domain claim, and contact channels — all through `withTenantSession`, with the tenant columns taken from the session rather than the caller, and with `DomainClaim`/`ContactClaim` unions that make a confirmed claim without a citation, or a "not found" claim with a value behind it, impossible to express. `constraint-errors.ts` turns a rejection into a reason and a field. Three behaviours were measured against the live server instead of assumed, and each changed the design: `23502` reports a column and no constraint name (and NOT NULL is not a `pg_constraint` check row on PostgreSQL 17), so a missing value is classified from the column; a cross-tenant write is stopped by the row-level security policy before the composite foreign key is ever consulted; and — the one that would have been a silent data-loss bug — a rejected write aborts the transaction, every later statement fails with `25P02`, yet `COMMIT` answers **with no error** and the tag `ROLLBACK`, storing nothing. `withTenantSession` now reads that tag and refuses to report success, and `session.attempt()` is the supported way to tolerate one refusal, rolling back only that unit inside a savepoint. Both guards were checked by disabling each and watching the specific test fail. This increment also found a real defect: the repository passed an explicit `NULL` for the `text[]` columns, which overrides their `not null default '{}'` and refused every company without aliases and every piece of evidence without provider restrictions. 537 tests pass across 35 files.

One further measured change is in the test runner rather than the product: migrations now run once in `tooling/vitest-database-setup.ts`. Each live suite had called `applyMigrations` itself, which takes `pg_advisory_lock` while holding one of five pooled connections, so three suites starting together made two of them queue across a trans-pacific round trip and tests in unrelated files timed out.

Execution layer, added 2026-12-28: `research_campaign`, `research_plan_version`, `research_job` and `source_query_run` (migration `0002`, plus `0003` for their policies and grants) with repositories over them in `repositories/campaigns.ts` and `repositories/jobs.ts`. This is where the specification's money and honesty rules stop being prose: spend is refused before an approval exists and after the approved cap, a campaign cannot be marked complete without an end date, closing short of the target requires a written reason, a redelivered queue message is refused by a unique idempotency key, a failure or partial result has to say what went wrong, and a source may carry a result count only if the search actually ran — with `refused` and `failed` rows recorded so the gap is visible in coverage instead of looking like a search that found nothing. `source_query_run` is append-only physically: insert and select policies, no update or delete grant, asserted by attempting the rewrite and reading the row back. 50 new live tests, 587 in total.

Three findings came out of writing them. A `CHECK` is satisfied whenever its expression is not FALSE, and `length(trim(NULL)) > 0` is NULL — so three of the new rules ("must be explained") were silently void, and the suite proved it by passing writes it should have refused; `stated()` in `schema/common.ts` is the corrected spelling, with a test that a whitespace-only reason is refused like an absent one. Timestamp ordering across two writers needs a tolerance, because the API stamps `queued_at` and a worker stamps `started_at` on different machines; `clockSkew` forgives 60 seconds, tested in both directions so the tolerance is real and an hour of inversion is still refused. And `textArray` columns are `not null default '{}'`, which an explicit NULL overrides — the same defect the company repository had.

Leads and scoring, added 2026-12-28: `lead`, `lead_score_version`, `lead_score_dimension` and `lead_score_reason` (migration `0004`, with `0005` for their policies and grants), and `repositories/leads.ts` over them. This is where a score stops being a number in a column. A stored version carries the algorithm name, the four weights that produced it, the coverage it was computed on and that coverage's own floor; the dimensions and reason lines underneath it are read back in the order they were written, and each reason may cite an evidence row in the same workspace. A lead cannot exist without saying where it came from — a researched lead names the campaign and the job that found it, a manual or imported lead names the person who added it. One company is one lead per campaign, and one lead with no campaign at all. A status cannot outrank the row that justifies it: `qualified` needs a stored score, `contacted` needs a time, `converted` needs a contact before it, `disqualified` needs a written reason, `duplicate` needs the survivor it duplicates, and a decision is attributed to a person or to a job — never to nobody. The number has to agree with its own explanation: the displayed integer is derived from the tenths, the verdict from the threshold, and a version whose coverage fell below its floor is not allowed to carry a ranking. Scoring history is append-only the way `source_query_run` is — insert and select policies, no `UPDATE` or `DELETE` grant — because "why did this say 71 last week" has to stay answerable. `business_entity` also gained its composite `(workspace_id, id)` key so contacts and leads are pinned to a company inside their own workspace rather than trusting a bare id. 70 new tests, 60 of them live; 657 in total.

Two things this increment required that no design note predicted. `moveLeadStatus` reused one query parameter both as the status enum (`status = $2`) and against bare literals (`case when $2 in ('disqualified', 'duplicate')`), and PostgreSQL refused the whole statement as *inconsistent types deduced for parameter $2* — so which columns a target status fills in is now decided in TypeScript and passed as three booleans. The rules still live in the database; the SQL string simply cannot be where that reasoning happens. And the weights check had to become `between 9980 and 10020` basis points, because `@scalevia/scoring` accepts a config whose weights sum to within 1e-3 of a whole, and four shares rounded to whole basis points cannot be demanded to total exactly 10000. A rule stricter than the domain's own would have refused legal configurations.

One more gap closed on the way: a comment in `schema/enums.ts` says the role enum is "asserted equal in tests", and nothing in the repository asserted it — the `Mirrors xSchema` claims above the other declarations were notes, not checks. `schema/enums.test.ts` now compares nine pairs against the Zod contracts and the scoring dimension order that `recordLeadScore` relies on when it reads those rows back.

Two things about this increment are verified only as far as stated: graceful shutdown is tested as the extracted ordering rule (`stop` before `release`, second signal ignored), but signal **delivery** from a Windows console was not exercised, because a detached process here can only be killed forcefully; and the API has no authentication, no OpenAPI document and no business routes yet, so nothing about Phase 1 acceptance is met by it.

Remaining: auth via the chosen identity provider (signup, login, email verification, MFA, sessions, revocation, password reset), the workspace-visibility policy that a signed-in user needs before they can pick a workspace (blocked on the same identity decision — see database-design open items), the CRM tables and their repositories (`crm_pipeline`, `crm_stage`, `crm_deal` — the lead and scoring half of that layer is built), pagination on the read side — `listCampaigns` and `listLeads` are capped rather than paged — the design system with light/dark themes, Next.js app shell with the 13 navigation areas, and a Tauri 2 desktop shell with OS credential storage and notification plumbing.

Acceptance: register, verify email, sign in on web and desktop, create a workspace, see the same records in both, and every private route rejected server-side without a session. **Tests, not screenshots.**

## Phase 2 — real research vertical slice · first commercial milestone

The whole chain end to end on real data: account → business profile → ICP → campaign → AI plan → user approval of plan and budget → live search provider → candidate discovery → website research → public information extraction → business email/phone discovery → validation where supported → deduplication → qualification → evidence rows → persisted results → inspectable prospect pages → export.

Explicitly out: hardcoded records, fake results, mock providers in production paths.

Gate: a user runs a real campaign for a real niche and finds real companies. If a provider needs credentials, the UI says so instead of pretending.

## Phase 3 — research depth

More search providers, directories, public registries, Common Crawl, document extraction, advanced crawling with incremental refresh, enrichment, verification, decision-maker discovery, permitted social connectors, richer evidence, source health monitoring, advanced deduplication, scheduled research refresh.

## Phase 4 — CRM and acquisition

Pipelines with the 16 stages, activities, notes, tasks, follow-ups, AI outreach drafts, Gmail/Outlook connectors, approval workflows, compliant sending, sales metrics.

## Phase 5 — adaptive intelligence

Workspace-scoped memory, feedback capture, search performance analysis, outcome analysis, strategy versioning, controlled experiments with baselines and holdouts, daily and scheduled analysis, weekly reports, rollback.

## Phase 6 — global releases

macOS and Linux desktop, browser extension, mobile apps, more international connectors, enterprise controls, regional deployment where justified.

## Rule held throughout

No release is described as complete unless it has been built and tested. Each milestone ends with: build, lint, typecheck, test, verify migrations, review security-sensitive diffs, update docs, and report what is done **and what is still missing**.
