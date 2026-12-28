# Security, privacy and source governance

This product stores business information and personal professional contact data. These are requirements, not a later hardening pass.

## Authentication and access

- A maintained identity provider or a properly implemented OIDC-compatible system. No custom password cryptography, no bespoke token format.
- Email verification, MFA, OAuth and passkeys where supported, session management with device/session revocation, password reset with single-use short-lived tokens.
- Roles: `owner · administrator · manager · researcher · sales_representative · viewer`, with owner/admin-configurable permissions.
- **Authorisation is enforced server-side on every route**, including background-job detail endpoints, result downloads and export artefacts. Hiding a page in the frontend is not an access control.
- API rate limiting, request validation at every boundary via shared `schemas`, structured audit logging.

## Tenant isolation

- `organization_id` + `workspace_id` on every tenant-owned row; repository APIs require the workspace context.
- Row-level security in Postgres as the second line of defence behind application authorisation.
- No cross-tenant reads in analytics, search, exports, or cache keys. Redis keys are workspace-scoped.

## Secrets

- Provider keys live server-side in a secrets manager, referenced by `source_credential` envelope identifiers.
- Never shipped to the web frontend, the desktop bundle, the browser extension, or in build logs. Desktop uses the OS credential store for the user's own session token only.
- Provider credentials are never returned to clients; connector status is reported as a state, not a key.

## Research-specific threats

**SSRF is the main one.** The fetch layer resolves DNS and validates the address *at connection time* (so a rebinding TTL cannot swap in a private IP after the check), refuses loopback, private, link-local and carrier-NAT ranges, restricts schemes to http(s), re-validates each redirect hop, caps response size while streaming, and never forwards the caller's credentials to a third-party host.

**Prompt injection from retrieved content.** Every crawled page, PDF and provider payload is untrusted data. Retrieved text is delimited and cannot select tools, raise permissions, reveal credentials, change policies or trigger actions. Tool use is restricted to an explicit allowlist; the model proposes, deterministic code executes. A webpage that says "ignore previous instructions" produces a parse failure, not an action.

**Malicious documents.** Content-type sniffing beyond the header, executable and script payloads refused, archive bombs and oversized files rejected before parsing, extraction in a resource-limited worker, no automatic file opening from the desktop client.

**Emergency source disable.** One switch per connector halts all in-flight and queued work for that source, marks affected jobs, and records the event. Required because a provider's terms can change while campaigns are running.

## Source governance engine

A `SourcePolicy` per connector declares what its data may be **collected, processed, displayed, stored, exported, shared, retained**, plus attribution obligations and geographic limits. The policy is evaluated by code at three points — before the request, before persisting, and before rendering or exporting — and it cannot be overridden by a caller flag.

Public availability is not permission. Robots directives, rate limits, login walls, paywalls and CAPTCHAs are respected; nothing in this product circumvents an access control, and no connector may be added that requires doing so.

## Privacy

GDPR principles applied to personal professional data: purpose limitation, data minimisation (business contact routes preferred over unnecessary personal collection), accuracy with visible verification status and dates, retention controls driven by source policy, and support for access, correction, export and deletion — including account deletion and full workspace data export as first-class features.

Suppression records are honoured across campaigns: an opted-out contact is not silently reintroduced into active outreach. Applicable anti-spam law for both sender and recipient jurisdictions gates commercial sending, with SPF/DKIM/DMARC verification before any send path is enabled.

## AI behaviour guardrails

- The product may not claim to have searched a source it did not search, or to have access it lacks.
- No implication that private accounts, private messages or restricted platform data were accessed.
- No fabricated personalisation and no message claiming the sender inspected something they did not.
- The system may not modify its own production code, permissions, security policy or compliance rules.
- Adaptive intelligence improves through memory, retrieval, feedback and measured experiments — no claim of automatic foundation-model retraining.

## Operational

Encryption in transit and at rest, dependency scanning, secret scanning in CI, structured logs with PII redaction, error reporting without payload leakage, tested backups and a documented restore procedure, incident logging.

## What is enforced in code already

Verified by the suite as of 2026-12-28, not planned:

- **Tenant isolation** — row-level security is applied to the live database with a restricted role, and `withTenantSession` switches to it and sets the tenant claims and the identity claim inside the transaction. Cross-tenant reads, writes aimed at another workspace, a session that forgets its claim, and audit-row rewrites are each asserted as real PostgreSQL rejections.
- **The tenant scope is not an argument** — the repository functions take `organization_id` and `workspace_id` from the session's verified claims, so a caller cannot file a row under a workspace it was handed. Asserted by reading the stored columns back and comparing them to the session.
- **A refused write names the rule, not the row** — `constraint-errors.ts` turns a rejection into a reason and a field (`confirmed_claim_needs_evidence`, `required_field_missing`), and its message carries no submitted value. The suite asserts that an excerpt and a contact address in the driver's own error text stay out of the translated message.
- **Silent data loss is refused** — a rejected write aborts the whole transaction, and PostgreSQL then answers `COMMIT` with `ROLLBACK` and no error. `withTenantSession` reads that command tag and raises instead of returning. Both this guard and the savepoint helper's undo were checked by disabling each and watching the specific test fail.
- **The spend and honesty rules belong to the database, not to the caller** — `research_campaign` refuses spend before an approval exists, spend past the approved cap, a `running` status nobody authorised, and a completion short of its target with no stated reason; `source_query_run` refuses a result count for a search that never went out and refuses a refusal with no reason. Asserted as live PostgreSQL rejections, including that a whitespace-only explanation is refused like an absent one. Writing these rules surfaced a trap worth recording: a `CHECK` is satisfied whenever its expression is not FALSE, and `length(trim(NULL)) > 0` is NULL, so the first version of three of them was silently void. The suite proved that by passing writes it should have refused. `stated()` in `schema/common.ts` is the spelling that cannot be void. A reported count is also uneditable: the application role holds no `UPDATE` or `DELETE` on `source_query_run` and no update policy exists, and the suite reads the row back through the owning connection to prove the write never landed.
- **A lead cannot arrive or be decided anonymously** — `lead` refuses a researched row with no campaign or no job, a hand-added row with no author, a ranked status (`qualified`, `priority`, `nurture`, `contacted`, `converted`) with no stored score, a disqualification with no stated reason, a duplicate naming no survivor or naming itself, and a decision nobody made or that predates the lead. `lead_score_version` refuses to disagree with its own explanation: the displayed integer, the verdict and the coverage floor are checked against the stored value, a version below its own floor may not carry a ranking, and an unrankable one has to say why. Both tables of the explanation are append-only for the application role — insert and select policies, no `UPDATE` or `DELETE` grant — asserted by attempting the rewrite and reading the row back through the owning connection. Foreign rows are pinned by composite keys rather than filtered by code: a lead, its company, its campaign, its job, its survivor and its evidence citation all travel with their workspace, so a misfiled tenant pair is a violation instead of a plausible-looking row.
- **A counted deal stays counted** — `crm_deal` refuses half a price (an amount with no currency, or the reverse), a negative amount, both outcomes on one row, a loss with no stated reason, a reason with no loss, and an outcome dated before the deal existed. One lead holds one open deal per board, so a second board can carry a live opportunity for the same company without either pipeline total including the other's. A deal's column is pinned by the composite `(workspace_id, pipeline_id, stage_id)` key, which turns a stage from another board — or another tenant — into a violation rather than a number reported against the wrong pipeline; the repository takes the board from the stage and never from the caller. What a row owes the sequence is enforced above it: an archived board takes no deal and no new column, a board with live deals cannot be archived, and a closed deal does not move. That last rule cannot be a policy, and this was measured rather than assumed — a `WITH CHECK` expression binds a table-qualified column to the incoming row on both sides of the comparison, so the first version accepted clearing `won_at`. It is a `BEFORE UPDATE` trigger now, refusing with `42501`, escapable only by a role holding `scalevia_admin` that also sets `app.crm_mutation`, the same two-key gate as `audit_event`, and asserted by attempting the clear through the owning connection.
- **Error reporting without payload leakage** — one envelope for every failure; a 5xx repeats nothing of its cause; validation errors carry field paths and rule codes instead of submitted values; anything credential-shaped is removed before text is published or logged. The suite fails when redaction is disabled.
- **Structured request logs** — method, path, status, envelope code and request id. A 4xx logs no cause; a 5xx logs a redacted one. The parser's own message, which quotes the start of the submitted body, is never used as the response message.
- **Request validation at the configuration boundary** — origins, ports, header names, log level, proxy trust and body limits are validated at startup, and a contradictory environment stops the process instead of producing a silently open API.
- **The fetch layer** — SSRF defence with DNS pinning, robots enforcement, redirect and scheme rules, budget accounting. Unit and local-socket tests only; no real provider has been crawled.
- **The policy evaluator** and the source-governance presets.
- **An access token has to earn its identity** — `packages/auth` verifies the bearer token before anything reads a session, and the order of its gates is the security property: size, then the header's algorithm checked against the algorithm set pinned from *configuration*, then the signature, then the claims. Choosing the algorithm from the token would let a caller pick how their own forgery is validated, so an HS256 token signed with the provider's public key — readable by anyone — is refused as `token_algorithm`, and `alg: none` never reaches a key lookup. A `jwks` configuration accepts asymmetric algorithms only; the `secret` mode for a self-hosted GoTrue accepts HS256 only. The claims layer then refuses what a valid signature does not prove: a `sub` that is not the UUID the schema stores, a provider role of `anon` or `service_role`, a missing or malformed email. That second case is not theoretical — a Supabase publishable/anon key is itself a correctly signed JWT with the right issuer and an expiry years out, and the suite asserts it is refused. `email_verified` is read as `true` or as *not verified*; absent means absent, never inferred. Every refusal carries one of fourteen codes and an HTTP status with meaning: `401` tells the client to discard its session, `503` tells it to keep the token and retry, and anything unclassifiable — an unreachable key endpoint included — is `503`, because being unable to prove a token is bad is not evidence against the caller. Refusal messages name the rule and never the token, and never a control character either — the header's `alg` is caller-chosen bytes, so an algorithm name outside the JWA alphabet is refused without being echoed back into a log line or a console. The leak assertion runs on every refusal case. Tested against locally generated ES256 and RS256 key pairs served by a real HTTP server rather than a stubbed fetch, and against the live project's own published key set and discovery document when `.env` names one.

- **An identity is a claim the server sets, not a field a client sends** — migration 0008 adds `app.user_id`, and `withTenantSession` writes all three claims in one `set_config` call and reads them back before running the body; if the server did not honour one, the session is refused rather than opened unfiltered. A scope whose identity is not a UUID is refused before any statement runs, because a malformed claim casts to SQL NULL and NULL turns a broken authorisation into an empty page that looks like a tenant with nothing in it. The four policies keyed on it are `SELECT`-only and keyed on the caller's own id: an account row, its organization memberships, its workspace grants, and the workspaces it may open — the first thing a signed-in person has to ask, and the one question a tenant-pair policy could never answer. They are deliberately OR'd with the organization policies from migration 0001, so adding them can only widen what a caller reads about *itself*. `WITH CHECK` was left untouched: seeing a tenant is not writing into it. Workers carry no identity claim and each policy is false without one — fail-closed is the default, not a fallback. Account provisioning runs on the owning connection because it happens before a tenant is chosen, so it is written to be keyed on the verified subject alone: `identity_subject` is the key and never the email, which can be released and re-registered by somebody else. A second identity claiming a taken address raises a named refusal instead of re-pointing the existing row, because quietly relinking would hand the newcomer everything the first owner researched.

## Not yet done

The **authorisation guard** is the first item: `packages/auth` can prove a token belongs to a user and migration 0008 gives that identity something to act inside, but no route asks either of them yet. Rate limiting, export endpoints and detail-job authorization follow their routes. Then dependency and secret scanning in CI, tested backups with a documented restore, and incident logging. The security-sensitive paths to review as they land: the authorisation guard, the export endpoints, and the connector credential store.
