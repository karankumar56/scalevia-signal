# Integrations and source registry

Every entry below is **planned** unless marked otherwise. No connector has been built or authenticated yet, and none may be shown as connected in the product until it passes a live `probe()`.

Provider capabilities, pricing, storage rights and attribution terms change. Each row must be re-verified against the provider's current terms **before** integration; the notes here are a starting shortlist, not a legal basis for shipping.

## Search providers

| Provider | Status | Notes to verify |
| --- | --- | --- |
| Brave Search API | `not_yet_integrated` · chosen by owner 2026-12-25 | First target for Phase 2. Verified from brave.com/search/api the same day: Search plan **$5 per 1,000 requests** with **$5 of free credits monthly**, prepaid credits rather than a subscription, capacity **50 queries per second**, authenticated with `X-Subscription-Token` against `https://api.search.brave.com/res/v1/web/search`. A payment card is required even to use only the free credits. |
| Second independent search API | `not_yet_integrated` | Required so the engine is never single-provider dependent. Candidate set to be chosen on coverage + licensing, not familiarity. |
| Local business discovery API | `not_yet_integrated` | Coverage varies sharply by country; declare per-country coverage honestly. |
| News / specialised search | `not_yet_integrated` | Useful for growth signals; check republication rights on excerpts. |

Fallback between providers is allowed, but a failed paid query must not be silently re-run on another paid provider without budget accounting.

### Brave storage rights — a design constraint, not paperwork

Brave's own FAQ states that storing API results "in part or whole" requires a plan that
explicitly grants storage rights, and that those permissions sit outside the general terms.
This product's evidence spine stores URLs and verbatim excerpts for every asserted fact, so
the connector cannot simply persist Brave's payload on the base plan.

Handling, encoded as source policy rather than a comment:

- Brave is governed as `collect: allow`, `store: deny` by default. Its results are used to
  discover candidate websites, then our own fetcher visits those pages and the evidence rows
  cite the pages we retrieved — not Brave's response body.
- Where a campaign genuinely needs persisted provider data, the policy flips only if the
  account's plan grants storage rights, and the connector reports that it does not
  independently of the policy.
- Enterprise terms are the route to storage rights at volume; the owner decides at that point.

This keeps the honest-reporting rule intact: the UI must not claim we hold evidence we were
not permitted to keep.

## Crawling and extraction

| Component | Status | Notes |
| --- | --- | --- |
| Direct HTTP fetch + HTML parser | `planned` | Own code; the SSRF layer lives here. |
| Sitemap discovery | `planned` | |
| Schema.org / JSON-LD extraction | `planned` | |
| Playwright rendering | `not_yet_integrated` | Only where the site permits it; browser binaries add real disk and memory cost. |
| Firecrawl or equivalent | `not_yet_integrated` | Evaluate against doing it ourselves; check their retention and ToS stance. |

## Public datasets and registries

Common Crawl (historical — every record must carry its capture date), government business registries, public company filings, trade associations, professional directories, chambers of commerce, public procurement and tender portals, company newsrooms.

Access differs per registry: some publish bulk datasets, some require registration, some forbid automated collection. Each becomes its own connector with its own policy rather than one "directories" bucket.

## Enrichment and contact discovery

Hunter, People Data Labs and properly licensed alternatives. Verification questions before selection: do they licence the data for our storage model, may we cache and re-export it to the customer, do they require attribution, do they forbid appending to their records, and how do they handle personal-data compliance?

## Email/phone validation

Licensed validation services only. Never claim deliverability beyond what the provider's response supports, and never present a pattern-inferred email as verified.

## Social

Framework first, connectors later. LinkedIn, Facebook, Instagram, YouTube, TikTok, X, Reddit — **only** through official APIs, customer-authorized connections, or properly licensed data providers. Where a platform restricts automated collection, the connector does not exist. Several of these platforms are likely to yield thin business intelligence under their real terms; the product must show `restricted_by_source_policy` rather than pretending coverage.

## Communication

Gmail and Outlook through approved OAuth scopes and official APIs. An email-provider sending adapter behind a compliance gate: verified sending identity, domain authentication, SPF/DKIM/DMARC checked, sender details, required postal address, opt-out handling, suppression list, sending limits, bounce and complaint monitoring. Approval-based drafting first; automated sending only if and when the controls are demonstrably enforced.

## Payments and billing

Provider not chosen. Must suit ScaleVia AI's operating jurisdiction **and** international card/APM coverage, with a subscription model whose plans, limits and prices are administrator-configurable. A billing adapter interface, not provider logic woven through the app. Candidates for evaluation: Stripe, Paddle/Lemon Squeezy-style merchant-of-record. Decision depends on the company's registered jurisdiction — needs an owner answer.

## Model providers

At least two, behind one abstraction, with fallback, token tracking and versioned prompts. No hard dependency on a single vendor.

## Authentication

A maintained identity provider (or self-hosted OIDC-compatible system) covering email verification, MFA, OAuth, passkeys, session revocation. **Decided 2026-12-28: Supabase Auth (GoTrue)**, with the provider reached only through `packages/auth` so a self-hosted GoTrue stays a configuration change rather than a rewrite. Clients authenticate with the provider directly; the API verifies the access token they bring back and stores nothing secret. Remaining here: the publishable key for the clients, the owner's own SMTP for verification mail, and the MFA/passkey flows.

## Credential handling

All provider keys are configured server-side and referenced by the `source_credential` table. The UI shows connection state and last successful use, never the secret. A connector without working credentials surfaces `requires_credentials` in the campaign planning screen so a user knows which sources will actually run before approving spend.
