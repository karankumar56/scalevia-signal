# Deployment

One cloud environment first, with the architecture ready to scale. Nothing here is provisioned yet.

## Processes

| Process | Purpose | Scaling signal |
| --- | --- | --- |
| `apps/web` | Next.js application | mostly static + server rendering |
| `apps/api` | NestJS HTTP + SSE | request concurrency |
| `apps/research-workers` | BullMQ consumers | queue depth — scales independently of the API |
| `apps/marketing` | public site | CDN-cached |

Research never runs inside an API request worker. If a crawl would block a user request, it belongs in a queue.

## Managed dependencies (to be chosen)

- **PostgreSQL** — managed, with `pgvector`; `PostGIS` when geography queries need it. Backups and PITR enabled. Not "a separate database per feature".
- **Redis** — queues, rate limits, transient progress. Not a system of record.
- **S3-compatible object storage** — uploads, processed documents, permitted research artefacts, exports, application assets. Retention per source policy; lifecycle rules so content a provider forbids keeping is actually deleted.
- **Secrets manager** — provider keys, never in source or the client bundles.
- **Identity provider** — Supabase Auth (GoTrue). Configured with `AUTH_MODE`, `AUTH_ISSUER`, `AUTH_JWKS_URL` and `AUTH_AUDIENCE`; a self-hosted GoTrue instead sets `AUTH_MODE=secret` with `AUTH_JWT_SECRET`. See `docs/integrations.md`.
- **Error reporting + monitoring + structured logs** — with PII redaction.

## Local development

Blocked as of 2026-12-25: **no Docker and no PostgreSQL installed**, and C: has limited space. Options, in the order I'd take them:

1. Install Docker Desktop and run `infra/docker-compose.yml` (Postgres 17 + pgvector + Redis). Largest disk cost, so images should be relocated to E: in Docker's settings — the whole reason this project lives on E:.
2. A hosted Postgres (Neon/Supabase) plus local Redis — near-zero disk, needs an account and network.
3. A native Windows PostgreSQL service.

Whichever is chosen, the connection string comes from `.env` and every environment reads the same shape.

## CI/CD

Per-milestone gate, from specification §22: install → lint → typecheck → unit/integration tests → verify migrations apply on a fresh database → dependency and secret scanning → build → deploy staging → smoke test the research slice.

Ephemeral preview environments for pull requests once the API has a stable health endpoint.

## Desktop distribution

Tauri 2 with signed Windows packages first; macOS and Linux later (both need a Rust toolchain, currently absent). Update mechanism with signed packages and tested install/upgrade paths. Windows code-signing certificate is an open procurement item — an unsigned build is not a shippable release.

## Release integrity rule

A platform is announced as released only when the installer has been built, installed and tested on that OS. "Configured in CI" is not the same as "shipped".

## Rollback

Migrations must stay backward-compatible for one release window (expand, backfill, contract later) so a deploy can roll back without a data restore. Restore procedures are tested, not assumed.
