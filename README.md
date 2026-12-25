# ScaleVia Signal

Global AI business intelligence, prospect research and client acquisition software.

**Tagline:** Intelligence That Finds Opportunity.
**Company:** ScaleVia AI
**Developer:** Karan Kumar
**Repository:** https://github.com/karankumar56/scalevia-signal (public)

The authoritative product specification is [docs/PRODUCT-SPECIFICATION.md](file:///E:/ScaleVia/scalevia-signal/docs/PRODUCT-SPECIFICATION.md). It supersedes earlier drafts and product names.

## What this product must actually do

A user describes what they sell, defines an ideal customer profile and a target market, and the system returns **real businesses** that fit — with the official website, available business email and phone, the evidence behind every claim, a contact-reliability status and a recommended next action.

If 100 prospects are requested and only 63 qualify, the product returns 63 and explains the shortfall. Lead counts are never inflated to hit a target.

## Current status

Phase 0 — engineering plan and repository scaffold. **No application code exists yet.**

| Area | State |
| --- | --- |
| Monorepo scaffold | Created (npm workspaces, TypeScript base config) |
| Architecture / database / security / roadmap docs | Written |
| Web app, API, desktop app, workers | Not started |
| Research connectors | Not started |
| Database migrations | Not started |

## Environment blockers on the development machine

Verified 2026-12-25:

| Tool | Status | Blocks |
| --- | --- | --- |
| Node v26.15.1, npm 11.21.3, git 2.56.1 | Present | — |
| Docker | **Not installed** | Local PostgreSQL, Redis, pgvector, PostGIS |
| PostgreSQL | **Not installed** | API persistence, migrations, research tests |
| Rust (rustc) | **Not installed** | Tauri 2 desktop client |

Nothing is silently skipped. The API is designed for PostgreSQL as the single source of truth; a hosted Postgres (Neon/Supabase) or a local install unblocks it. See [docs/deployment.md](file:///E:/ScaleVia/scalevia-signal/docs/deployment.md).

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

## Open decision for the product owner

The specification still names **SFS Innovations** in four places and leaves the Company field blank. ScaleVia AI is recorded as the company in this README, but the specification text has not been edited — renaming those preset sections versus keeping SFS as a named pilot tenant changes shipped scoring-preset labels, so it needs an explicit answer. Details in [docs/development-roadmap.md](file:///E:/ScaleVia/scalevia-signal/docs/development-roadmap.md).

## Development rules carried from the specification

- Research quality over lead quantity. Every material fact needs traceable evidence.
- Never fabricate contacts, websites, business characteristics or buying signals.
- Never claim a source was searched when it was not; never claim coverage that does not exist.
- No bypassing logins, paywalls, CAPTCHAs, rate limits or platform restrictions.
- Mocks only in tests and development fixtures, never wired into production paths.
- Every visible button works, every filter filters, every dashboard number comes from persisted records.
