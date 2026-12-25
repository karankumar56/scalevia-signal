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
