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

## Not yet done

Nothing in this document is implemented — Phase 0 records the requirements. The security-sensitive paths to review first when code lands: the fetch layer, the authorisation guard, the policy evaluator, and the export endpoints.
