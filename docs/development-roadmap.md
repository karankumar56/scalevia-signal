# Development roadmap

Phase numbering follows specification §21. **Current position: Phase 0.**

## Decisions the product owner still owes

1. **SFS Innovations naming.** The specification names it at [docs/PRODUCT-SPECIFICATION.md](file:///E:/ScaleVia/scalevia-signal/docs/PRODUCT-SPECIFICATION.md) lines 861, 863, 1162 and 1193, and leaves `**Company:**` blank at line 6. ScaleVia AI is recorded as the company. Two options: rename all four to ScaleVia, or keep "SFS Innovations" as the named pilot tenant for the 10-point scoring preset and the Day 1 / Day 4–5 / Day 9–10 / Day 15 follow-up preset. This ships in UI-visible preset labels, so it needs an explicit answer before Phase 2.
2. **Where Postgres and Redis run.** No Docker or Postgres on this machine.
3. **Search API credentials.** Phase 2 is not honest without at least one real search provider key.
4. **Billing provider and jurisdiction** for ScaleVia AI.
5. **Identity provider** — managed service vs self-hosted OIDC.

## Phase 0 — plan and scaffold · done today

- Inspected the environment (Node 26.15.1, npm 11.21.3, git 2.56.1; no Docker/Postgres/Rust).
- Monorepo workspace tree on `E:\ScaleVia\scalevia-signal`, npm cache pinned off C:.
- Product specification copied verbatim; architecture, database, research-engine, security, integrations and deployment docs written.
- No code, no migrations.

## Phase 1 — working foundation

Blocking prerequisite: a reachable PostgreSQL and Redis.

Build: workspace packages with real code, shared Zod schemas, NestJS API with health/config/error envelope, auth via the chosen identity provider (signup, login, email verification, MFA, sessions, revocation, password reset), organizations/workspaces/memberships/roles, migrations for the identity and context tables, the design system with light/dark themes, Next.js app shell with the 13 navigation areas, and a Tauri 2 desktop shell with OS credential storage and notification plumbing.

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
