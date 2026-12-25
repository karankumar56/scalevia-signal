# Research engine design

Specification §5–§9. This is the highest-priority subsystem and gets more engineering effort than any dashboard.

## Non-negotiable behaviour

- A lead list is only as long as the businesses that genuinely qualify. Shortfalls are reported with reasons, never backfilled.
- Every material fact carries an evidence row: source URL, source name, source type, retrieval date, publication date if known, supporting excerpt, verification status, confidence.
- Missing data stays explicitly `unknown` / `unavailable` / `not_found`. Empty is a value with a reason code, not a blank.
- A source listed as available must have been *actually queried* in that campaign, and the log proves it.

## Connector contract

Every connector implements one interface; the registry knows nothing provider-specific.

```ts
interface SourceConnector {
  readonly id: string;                    // "brave-search"
  readonly kind: "search" | "crawl" | "directory" | "registry"
           | "social" | "enrichment" | "validation" | "dataset";
  readonly countries: CountryCoverage;    // supported / partial / unknown
  readonly operations: Operation[];       // what it can actually do
  readonly fields: FieldDescriptor[];     // fields it can return
  readonly limits: { rpm; daily; maxConcurrency; pageSize };
  readonly cost: CostModel;               // estimated units per operation
  readonly policy: SourcePolicy;          // retention, storage, display, attribution
  readonly status: ConnectorState;        // see below
  probe(): Promise<HealthReport>;         // real credential + reachability check
  execute(op: Operation, input: NormalizedQuery): Promise<NormalizedResult[]>;
}
```

`ConnectorState` is surfaced verbatim in the UI, including the negative ones:
`available · connected · active · disabled · requires_credentials · temporarily_unavailable · rate_limited · not_yet_integrated · restricted_by_source_policy`.

A connector that has never passed `probe()` cannot appear as connected. Planned-but-unbuilt providers stay visible as `not_yet_integrated` so nobody mistakes a roadmap item for a capability.

## Discovery → qualification pipeline

| Stage | What runs | Output |
| --- | --- | --- |
| **1. Plan** | LLM expands the ICP into query variants (industry × geography × service × buyer-type), selects connectors, estimates cost | `ResearchPlan` awaiting approval |
| **2. Discover** | Parallel search adapters + directory/registry connectors | candidate companies with source URLs |
| **3. Resolve** | domain-first identity resolution, alias/branch detection, fuzzy name match with `pgvector` | `BusinessEntity` (merged) + duplicate map |
| **4. Investigate** | controlled crawl of the official site (sitemap → about/contact/services/locations/team/pricing/hiring/case studies), structured-data + PDF/CSV extraction, permitted social profiles | company facts, each with evidence |
| **5. Verify** | email/phone discovery from public pages and licensed enrichment, then validation ladder | contact records with status |
| **6. Qualify** | deterministic scoring, fit checks, evidence-coverage gate | qualified / incomplete / disqualified |

Nothing before approval is expensive: stage 1 is plan-only, and the user approves estimated spend before stage 2 starts.

## Crawling rules

Budgets are enforced by the crawler, not suggested by config: max crawl depth, max pages per company, max campaign pages, max page bytes, request timeout, domain allowlist, per-domain polite delay, retry cap, total cost cap. Cancellation is checked between pages.

Incremental: content hash + `ETag`/`Last-Modified` per URL, so unchanged pages are not re-downloaded where source policy permits; changed pages refresh only the fields derived from them.

Prohibited by design, not by comment: CAPTCHA solving, paywall/login bypass, anti-automation evasion, private-network access. `robots.txt` and each connector's declared policy are enforced before a request is issued.

SSRF defence is in the fetch layer, not the caller: resolve-then-deny private/link-local/loopback ranges at *connection* time (defeats DNS rebinding), http(s) only, redirect chain revalidated per hop, size and content-type limits applied to the stream, no credential forwarding to third-party hosts, executable and archive payloads refused or sandboxed.

## Contact verification ladder

Statuses are distinct and never silently upgraded:

`publicly_listed → syntax_valid → domain_mx_checked → provider_verified` with `unverified`, `risky`, `invalid`, `unknown` as terminal qualifiers.

- A pattern-guessed address (`first.last@domain`) may only be `unverified` and must be labelled as inferred.
- A phone that passes formatting is *not* reachable. Reachability requires a validation provider result with a date.
- Every status carries the source, the checking method and the check date.

## Freshness

`last_researched`, `last_verified`, `source_as_of`, `potentially_outdated`, `reverification_required`. Historical dataset records (Common Crawl, registries, filings) always display their real capture date. A contact checked months ago is presented as *last verified on X*, never as currently valid.

## Depth modes

| Mode | Sources | Pages/company | Use |
| --- | --- | --- | --- |
| Quick | 1–2 search providers | ≤ 3 | identity, site, obvious contacts |
| Standard | multi-source discovery + site research | ≤ 8 | default; dedupe, qualify |
| Deep | + directories, registries, documents, social | ≤ 20 | opportunity analysis |
| Comprehensive | all *connected* permitted sources, multi-source verification | budget-capped | hardest niches |

Comprehensive is capped by the approved budget and available connectors. It is not an unbounded scrape. Each mode publishes a cost estimate before running and records actual spend afterwards.

## Cost and usage accounting

Every provider call writes a `UsageEvent` (campaign, connector, operation, units, estimated cost, latency, outcome). Campaigns track cost per qualified lead, and hard spend caps halt the worker mid-stage rather than at a checkpoint boundary.

## Test targets (spec §20)

Benchmark fixtures per industry and country; adversarial cases: two real companies with near-identical names, a franchise with 30 branches, a company with no website, a directory record with a stale phone, contradictory sources for the same fact, a malicious URL, a 200 MB PDF, a rate-limited provider, a provider returning 5xx mid-campaign.

Measured, not asserted: identity correctness, official-website correctness, contact accuracy, evidence coverage, ICP relevance, duplicate rate, cost per qualified lead — scored against human-reviewed sets. No claim of outperforming experienced business developers without a comparative benchmark.
