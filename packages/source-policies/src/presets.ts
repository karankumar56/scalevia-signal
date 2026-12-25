import type { PermissionRule, SourcePolicy } from "./policy";

/**
 * DRAFT STARTING POLICIES — NOT LEGAL ADVICE AND NOT VERIFIED TERMS.
 *
 * Every preset below is an engineering default derived from
 * `docs/PRODUCT-SPECIFICATION.md` §5.1/§5.4/§5.5/§17 and `docs/security.md`. None
 * of them was read against a named provider's current terms of service, data-flow
 * agreement or licence, because no provider terms have been reviewed for this
 * repository. Each must pass legal review, per-provider, before it governs
 * production traffic; the `notes` field is where that review is recorded.
 */

const may = (field: string, reason: string): PermissionRule => ({ field, allowed: true, reason });
const mayNot = (field: string, reason: string): PermissionRule => ({ field, allowed: false, reason });
const mayAll = (fields: readonly string[], reason: string): PermissionRule[] =>
  fields.map((field) => may(field, reason));

const businessIdentityFields = [
  "company_name",
  "official_website_url",
  "description",
  "industry",
  "country",
] as const;

const contactRouteFields = ["business_email", "business_phone"] as const;

// `country` lives in businessIdentityFields so the lists below stay duplicate-free.
const addressFields = ["address_line", "city", "region", "postal_code"] as const;

const personalDataDenial =
  "person-level data is not a business contact route; data minimisation (§17 GDPR principles) refuses it by default";

const accessControlDenial =
  "login walls, paywalls and gated pages are never bypassed; only content reachable without authentication may be fetched";

export const searchDefaultPolicy: SourcePolicy = {
  id: "search-default",
  connectorId: "search-default",
  sourceKind: "search",
  collect: [
    may("company_name", "A result listing names the business it points at."),
    may("website_domain", "Needed to resolve the result to one company."),
    may("official_website_url", "The result target is the discovery output."),
    may("result_title", "Shown so the user can judge the hit."),
    may("result_url", "Provenance for the candidate."),
    may("result_snippet", "Short quoted text supports the relevance explanation."),
    may("country", "Geographic qualification input."),
    mayNot("personal_email", personalDataDenial),
    mayNot("personal_phone_number", personalDataDenial),
    mayNot("rank_position", "Provider ranking is the provider's product, not data to retain."),
  ],
  process: [
    may("company_name", "Identity resolution and deduplication."),
    may("website_domain", "Domain-first identity anchor."),
    may("official_website_url", "Canonical site selection."),
    may("result_title", "Relevance scoring against the ICP."),
    may("result_snippet", "Relevance scoring against the ICP."),
    may("country", "Geographic fit scoring."),
    may("result_url", "Deduplication across providers."),
  ],
  display: [
    may("result_title", "Result row label."),
    may("result_url", "Evidence link."),
    may("official_website_url", "Primary action."),
    may("company_name", "Result row label."),
    may("country", "Qualification explanation."),
    may("result_snippet", "Why-this-result explanation."),
    may("website_domain", "Identity context."),
  ],
  store: { permitted: true, retentionDays: 90, mustDeleteAfterDays: null },
  export: { permitted: true, formats: ["csv", "json"] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: true,
    text: "Discovery results include search provider data; attribute the provider wherever results are presented.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 60,
  requiresLiveProbeBeforeUse: true,
  permittedAccessBases: null,
  notes:
    "DRAFT — requires legal review before production use; no provider terms have been verified. Search listings may fund discovery only: the listing, its snippet and the provider ranking are not a dataset to warehouse or resell.",
};

export const crawlDefaultPolicy: SourcePolicy = {
  id: "crawl-default",
  connectorId: "crawl-default",
  sourceKind: "crawl",
  collect: [
    ...mayAll(businessIdentityFields, "Published on the company's own public site for the purpose of being found."),
    ...mayAll(contactRouteFields, "A published business contact route is the product's legitimate output."),
    ...mayAll(addressFields, "Location is a qualification input the site publishes."),
    may("page_url", "Evidence must point at the exact page."),
    may("page_title", "Evidence excerpt context."),
    may("page_text_excerpt", "Verbatim support for each extracted fact."),
    may("services", "Business characteristic the site advertises."),
    may("products", "Business characteristic the site advertises."),
    may("headcount", "Published company size."),
    may("location_count", "Published footprint."),
    may("social_profile_url", "Outbound link from the company's own site."),
    may("contact_name", "Only where the site publishes a person in a business capacity."),
    may("position", "Business role attached to a published contact route."),
    mayNot("authenticated_area_content", accessControlDenial),
    mayNot("paywalled_content", accessControlDenial),
    mayNot("captcha_gated_content", "CAPTCHAs and anti-automation checks are respected, never solved."),
    mayNot("personal_mobile_number", personalDataDenial),
    mayNot("personal_email", personalDataDenial),
  ],
  process: [
    ...mayAll(businessIdentityFields, "Scoring and qualification inputs."),
    ...mayAll(contactRouteFields, "Contactability scoring."),
    ...mayAll(addressFields, "Geographic qualification."),
    may("page_url", "Evidence anchoring."),
    may("page_text_excerpt", "Extraction and evidence confidence."),
    may("services", "ICP fit."),
    may("products", "ICP fit."),
    may("headcount", "Firmographic fit."),
    may("location_count", "Firmographic fit."),
    may("social_profile_url", "Cross-source corroboration."),
    may("contact_name", "Decision-maker identification, publicly stated."),
    may("position", "Decision-maker identification, publicly stated."),
    may("page_title", "Extraction context."),
  ],
  display: [
    ...mayAll(businessIdentityFields, "Lead detail page."),
    ...mayAll(contactRouteFields, "Contact route with its evidence link."),
    ...mayAll(addressFields, "Location block."),
    may("page_url", "Evidence link."),
    may("page_text_excerpt", "Evidence panel shows verbatim text."),
    may("services", "Company profile."),
    may("products", "Company profile."),
    may("headcount", "Company profile."),
    may("location_count", "Company profile."),
    may("social_profile_url", "Company profile."),
    may("contact_name", "Shown with its evidence and verification status."),
    may("position", "Shown with its evidence and verification status."),
    may("page_title", "Evidence panel context."),
  ],
  store: { permitted: true, retentionDays: 180, mustDeleteAfterDays: null },
  export: { permitted: true, formats: ["csv", "xlsx", "json"] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: false,
    text: "Each field links to the page it was read from; the retrieval date is the record's as-of date.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 6,
  requiresLiveProbeBeforeUse: false,
  permittedAccessBases: null,
  notes:
    "DRAFT — requires legal review before production use; no site's terms have been verified. Only the company's own public pages, read politely and within the crawl budget; extracted facts keep their page URL and retrieval date so the record can be re-checked or deleted.",
};

export const directoryDefaultPolicy: SourcePolicy = {
  id: "directory-default",
  connectorId: "directory-default",
  sourceKind: "directory",
  collect: [
    may("company_name", "The directory entry exists to name the member."),
    may("official_website_url", "Member link published by the directory."),
    ...mayAll(contactRouteFields, "Directory members supply these for public enquiry."),
    ...mayAll(["category", "description", "member_since", "logo_url", "listing_url"], "Listing attributes."),
    may("city", "Listing location."),
    may("region", "Listing location."),
    may("postal_code", "Listing location."),
    may("country", "Listing location."),
    mayNot("review_text", "Member reviews are the directory's editorial content, not licensed data."),
    mayNot("member_email_list", "A directory's member list is the directory's asset; bulk harvesting is refused."),
    mayNot("contact_name", personalDataDenial),
  ],
  process: [
    may("company_name", "Identity resolution."),
    may("official_website_url", "Identity resolution."),
    ...mayAll(contactRouteFields, "Contact reliability scoring."),
    may("category", "ICP fit."),
    may("description", "ICP fit."),
    may("city", "Geographic fit."),
    may("region", "Geographic fit."),
    may("postal_code", "Geographic fit."),
    may("country", "Geographic fit."),
    may("member_since", "Stability signal."),
  ],
  display: [
    may("company_name", "Directory listing is displayed in product."),
    may("official_website_url", "Directory listing is displayed in product."),
    ...mayAll(contactRouteFields, "Directory listing is displayed in product."),
    may("category", "Directory listing is displayed in product."),
    may("description", "Directory listing is displayed in product."),
    may("city", "Directory listing is displayed in product."),
    may("region", "Directory listing is displayed in product."),
    may("postal_code", "Directory listing is displayed in product."),
    may("country", "Directory listing is displayed in product."),
    may("member_since", "Directory listing is displayed in product."),
    may("logo_url", "Directory listing is displayed in product."),
    may("listing_url", "Evidence link back to the directory."),
  ],
  store: { permitted: true, retentionDays: 365, mustDeleteAfterDays: null },
  export: { permitted: false, formats: [] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: true,
    text: "Listing supplied by the source directory on the date shown; directory data stays inside ScaleVia.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 20,
  requiresLiveProbeBeforeUse: true,
  permittedAccessBases: null,
  notes:
    "DRAFT — requires legal review before production use; no directory licence has been verified. Display is licensed, resale is not: the columns are viewable with attribution and export is refused so a listing feed cannot be rebuilt outside the product.",
};

export const registryDefaultPolicy: SourcePolicy = {
  id: "registry-default",
  connectorId: "registry-default",
  sourceKind: "registry",
  collect: [
    may("legal_entity_name", "Public register entry."),
    may("trading_name", "Public register entry."),
    may("registration_number", "Public identifier used for deduplication."),
    may("company_status", "Public register entry."),
    may("incorporation_date", "Public register entry."),
    may("filing_date", "Establishes the record's as-of date."),
    may("industry_code", "Public register classification."),
    may("registered_address_line", "Public registered office."),
    may("city", "Public registered office."),
    may("region", "Public registered office."),
    may("postal_code", "Public registered office."),
    may("country", "Public registered office."),
    mayNot("officer_name", personalDataDenial),
    mayNot("officer_residential_address", personalDataDenial),
    mayNot("officer_date_of_birth", personalDataDenial),
  ],
  process: [
    may("legal_entity_name", "Identity resolution."),
    may("trading_name", "Alias detection."),
    may("registration_number", "Deduplication key."),
    may("company_status", "Disqualifies dissolved companies."),
    may("incorporation_date", "Company maturity."),
    may("industry_code", "ICP fit."),
    may("city", "Geographic fit."),
    may("region", "Geographic fit."),
    may("postal_code", "Geographic fit."),
    may("country", "Geographic fit."),
    may("registered_address_line", "Geographic fit."),
    may("filing_date", "Freshness computation."),
  ],
  display: [
    may("legal_entity_name", "Registry block on the lead page."),
    may("trading_name", "Registry block on the lead page."),
    may("registration_number", "Registry block on the lead page."),
    may("company_status", "Registry block, with the filing date beside it."),
    may("incorporation_date", "Registry block on the lead page."),
    may("filing_date", "Always shown: the register is a snapshot, not live data."),
    may("industry_code", "Registry block on the lead page."),
    may("registered_address_line", "Registry block on the lead page."),
    may("city", "Registry block on the lead page."),
    may("region", "Registry block on the lead page."),
    may("postal_code", "Registry block on the lead page."),
    may("country", "Registry block on the lead page."),
  ],
  store: { permitted: true, retentionDays: 1825, mustDeleteAfterDays: null },
  export: { permitted: true, formats: ["csv", "json"] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: true,
    text: "Company data derives from a public register; the filing date shown is the record's as-of date.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 20,
  requiresLiveProbeBeforeUse: true,
  permittedAccessBases: null,
  notes:
    "DRAFT — requires legal review before production use; register terms and re-use licences vary by jurisdiction and are unverified. Registry rows are historical by nature: `labelHistoricalRecord` is what keeps a filing presented as a filing rather than as current trading information.",
};

export const socialDefaultPolicy: SourcePolicy = {
  id: "social-default",
  connectorId: "social-default",
  sourceKind: "social",
  collect: [
    may("platform", "Which network the profile belongs to."),
    may("profile_url", "Evidence link and identity anchor."),
    may("handle", "Profile identity."),
    may("official_business_page", "The page represents the business."),
    may("business_description", "Profile description the page publishes."),
    may("business_category", "Category the page selected itself."),
    may("published_services", "Services the page advertises."),
    may("follower_count", "Public growth evidence."),
    may("content_frequency", "Public activity evidence."),
    may("announcement_date", "Buying-signal dating."),
    may("announcement_text", "Buying-signal evidence."),
    mayNot("private_message", "Private messages are never accessed, and never implied to have been."),
    mayNot("private_profile_content", "Private account permissions are not a technical obstacle to route around."),
    mayNot("connection_graph", "A person's connections are their data, not the business's."),
    mayNot("individual_profile_activity", personalDataDenial),
    mayNot("personal_email", personalDataDenial),
  ],
  process: [
    may("platform", "Source attribution on every derived fact."),
    may("profile_url", "Identity resolution."),
    may("handle", "Identity resolution."),
    may("official_business_page", "Identity resolution."),
    may("business_description", "ICP fit."),
    may("business_category", "ICP fit."),
    may("published_services", "ICP fit."),
    may("follower_count", "Opportunity scoring."),
    may("content_frequency", "Opportunity scoring."),
    may("announcement_date", "Buying-signal recency."),
    may("announcement_text", "Buying-signal extraction."),
  ],
  display: [
    may("platform", "Attribution line."),
    may("profile_url", "Evidence link."),
    may("handle", "Profile row."),
    may("official_business_page", "Profile row."),
    may("business_description", "Profile row."),
    may("published_services", "Profile row."),
    may("follower_count", "Profile row."),
    may("content_frequency", "Activity row."),
    may("announcement_date", "Activity row, always with its date."),
    may("announcement_text", "Activity row, always with its date."),
    mayNot("business_category", "Provider taxonomy is not shown to users without review."),
  ],
  store: { permitted: true, retentionDays: 30, mustDeleteAfterDays: 30 },
  export: { permitted: false, formats: [] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: true,
    text: "Social profile data observed on the stated date through the declared access route; it may not be redistributed.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 25,
  requiresLiveProbeBeforeUse: true,
  permittedAccessBases: ["official_api", "authorized_connection", "licensed_provider"],
  notes:
    "DRAFT — requires legal review before production use; platform terms are unverified and change often. `permittedAccessBases` is the §5.5 gate: scraped, logged-in or otherwise unlicensed access is refused at evaluation time even for fields this policy otherwise permits.",
};

export const enrichmentDefaultPolicy: SourcePolicy = {
  id: "enrichment-default",
  connectorId: "enrichment-default",
  sourceKind: "enrichment",
  collect: [
    may("company_name", "Licensed firmographic field."),
    may("website_domain", "Join key."),
    may("industry", "Licensed firmographic field."),
    may("sub_industry", "Licensed firmographic field."),
    may("headcount", "Licensed firmographic field."),
    may("employee_count_range", "Ranges are what the licence covers, not point estimates."),
    may("revenue_estimate", "Licensed estimate, labelled as an estimate."),
    may("location_count", "Licensed firmographic field."),
    ...mayAll(contactRouteFields, "Licensed business contact data."),
    may("technology_stack", "Licensed firmographic field."),
    may("social_profile_url", "Licensed reference link."),
    mayNot("contact_name", personalDataDenial),
    mayNot("contact_email", "Person-level enrichment needs a lawful basis and a licensed seat; the default refuses it."),
    mayNot("personal_mobile_number", personalDataDenial),
    mayNot("provider_dataset_snapshot", "Redistributing a provider's dataset back into our warehouse is resale."),
  ],
  process: [
    may("company_name", "Identity resolution."),
    may("website_domain", "Identity resolution."),
    may("industry", "ICP fit."),
    may("sub_industry", "ICP fit."),
    may("headcount", "Firmographic fit and scoring."),
    may("employee_count_range", "Firmographic fit and scoring."),
    may("revenue_estimate", "Opportunity scoring."),
    may("location_count", "Opportunity scoring."),
    ...mayAll(contactRouteFields, "Contactability scoring."),
    may("technology_stack", "Buying-signal context."),
    may("social_profile_url", "Cross-source corroboration."),
  ],
  display: [
    may("company_name", "Enrichment block."),
    may("website_domain", "Enrichment block."),
    may("industry", "Enrichment block."),
    may("sub_industry", "Enrichment block."),
    may("headcount", "Enrichment block, labelled as an estimate."),
    may("employee_count_range", "Enrichment block."),
    may("revenue_estimate", "Enrichment block, labelled as an estimate."),
    may("location_count", "Enrichment block."),
    ...mayAll(contactRouteFields, "Contact block with provider and date."),
    may("technology_stack", "Enrichment block."),
    may("social_profile_url", "Enrichment block."),
  ],
  store: { permitted: true, retentionDays: 90, mustDeleteAfterDays: 365 },
  export: { permitted: true, formats: ["csv", "xlsx", "json"] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: true,
    text: "Enriched by a licensed provider for this workspace's internal use only; the licence does not cover redistribution.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 10,
  requiresLiveProbeBeforeUse: true,
  permittedAccessBases: null,
  notes:
    "DRAFT — requires legal review before production use; no provider data-flow agreement has been verified. Paid enrichment is per-seat and perishable: short retention keeps the warehouse from becoming a shadow copy of a licensed dataset.",
};

export const validationDefaultPolicy: SourcePolicy = {
  id: "validation-default",
  connectorId: "validation-default",
  sourceKind: "validation",
  collect: [
    may("verification_status", "The verdict is what the product needs."),
    may("verified_at", "A status without a date is a claim, not a result."),
    may("verified_by", "Attribution and re-check routing."),
    may("email_deliverability", "Verification ladder input."),
    may("mx_checked", "Verification ladder input."),
    may("phone_reachability", "Verification ladder input."),
    mayNot("provider_response_body", "The raw payload is licensed for the check, not for retention; only the verdict is kept."),
    mayNot("provider_candidate_emails", "A provider's list of plausible addresses is not evidence of a real one."),
    mayNot("provider_credit_balance", "Account telemetry is not company data and has no place on a lead record."),
    mayNot("submitted_personal_email", personalDataDenial),
  ],
  process: [
    may("verification_status", "Qualification gate and contactability scoring."),
    may("verified_at", "Freshness of the verification."),
    may("verified_by", "Trust weighting between providers."),
    may("email_deliverability", "Qualification gate."),
    may("mx_checked", "Qualification gate."),
    may("phone_reachability", "Qualification gate."),
  ],
  display: [
    may("verification_status", "Status chip on the contact row."),
    may("verified_at", "Shown as last verified on X, never as currently valid."),
    may("verified_by", "Explains who checked."),
    may("email_deliverability", "Detail panel."),
    may("mx_checked", "Detail panel."),
    may("phone_reachability", "Detail panel."),
  ],
  store: { permitted: true, retentionDays: 90, mustDeleteAfterDays: null },
  export: { permitted: true, formats: ["csv"] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: true,
    text: "Verification supplied by the named provider on the stated date; a status is a point-in-time result, not a guarantee.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: 30,
  requiresLiveProbeBeforeUse: true,
  permittedAccessBases: null,
  notes:
    "DRAFT — requires legal review before production use; validation provider terms are unverified. Storage is effectively status-only because `provider_response_body` is denied at collect, so the persist-time evaluation cannot be handed a body to write.",
};

export const datasetDefaultPolicy: SourcePolicy = {
  id: "dataset-default",
  connectorId: "dataset-default",
  sourceKind: "dataset",
  collect: [
    may("web_page_url", "The pointer back into the crawl is the evidence."),
    may("page_text_excerpt", "Verbatim support, truncated."),
    may("captured_at", "The crawl segment date is the record's only claim of currency."),
    may("crawl_segment", "Reproducibility: which snapshot the fact came from."),
    may("company_name", "Extracted from archived public pages."),
    may("business_email", "Extracted from archived public pages."),
    may("business_phone", "Extracted from archived public pages."),
    may("mention_text", "Supporting context."),
    mayNot("raw_html_document", "Full archived payloads stay in the dataset store; only the extracted fact and its pointer are kept."),
    mayNot("image_asset", "Archived media carries third-party rights we cannot clear."),
    mayNot("third_party_tracker_data", "Tracking artefacts in a crawl are not licensed business data."),
  ],
  process: [
    may("web_page_url", "Evidence anchoring."),
    may("page_text_excerpt", "Extraction and confidence scoring."),
    may("company_name", "Identity resolution."),
    may("business_email", "Contact candidate discovery, always re-verified."),
    may("business_phone", "Contact candidate discovery, always re-verified."),
    may("mention_text", "Buying-signal context."),
    may("captured_at", "Freshness computation."),
    may("crawl_segment", "Provenance."),
  ],
  display: [
    may("web_page_url", "Evidence link with its capture date."),
    may("page_text_excerpt", "Evidence panel shows verbatim text."),
    may("captured_at", "Shown beside the fact: this is what the crawl saw, when."),
    may("crawl_segment", "Provenance line."),
    may("company_name", "Candidate row."),
    may("business_email", "Contact candidate, labelled as needing verification."),
    may("business_phone", "Contact candidate, labelled as needing verification."),
  ],
  store: { permitted: true, retentionDays: 365, mustDeleteAfterDays: null },
  export: { permitted: true, formats: ["csv", "json"] },
  share: { permittedWithCustomer: true, permittedWithThirdParties: false },
  attribution: {
    required: true,
    text: "Extracted from a historical public web crawl; the capture date shown is the only claim of currency.",
  },
  geographicRestrictions: "worldwide",
  robotsMustBeHonored: true,
  maxRequestsPerMinute: null,
  requiresLiveProbeBeforeUse: false,
  permittedAccessBases: null,
  notes:
    "DRAFT — requires legal review before production use; dataset licences (Common Crawl style) and the rights in archived pages are unverified. Historical labelling is mandatory: every record goes through `labelHistoricalRecord`, and a snapshot date is never rendered as current information.",
};

export const policyPresetNames = [
  "search-default",
  "crawl-default",
  "directory-default",
  "registry-default",
  "social-default",
  "enrichment-default",
  "validation-default",
  "dataset-default",
] as const;

export type PolicyPresetName = (typeof policyPresetNames)[number];

/** Presets are templates: `connectorId` is replaced before registration. */
export const policyPresets: Readonly<Record<PolicyPresetName, SourcePolicy>> = {
  "search-default": searchDefaultPolicy,
  "crawl-default": crawlDefaultPolicy,
  "directory-default": directoryDefaultPolicy,
  "registry-default": registryDefaultPolicy,
  "social-default": socialDefaultPolicy,
  "enrichment-default": enrichmentDefaultPolicy,
  "validation-default": validationDefaultPolicy,
  "dataset-default": datasetDefaultPolicy,
};

export const allPolicyPresets = (): SourcePolicy[] =>
  policyPresetNames.map((name) => policyPresets[name]);

/**
 * Copies a preset onto a real connector instead of mutating the shared default, so
 * one provider's reviewed terms cannot rewrite every other provider's policy.
 * `share` and `robotsMustBeHonored` are excluded from the overrides: a derived
 * policy can never widen resale or switch off robots.txt.
 */
export const derivePresetForConnector = (
  presetName: PolicyPresetName,
  connectorId: string,
  overrides: Partial<Omit<SourcePolicy, "share" | "robotsMustBeHonored">> = {},
): SourcePolicy => {
  const preset = policyPresets[presetName];
  // A typo'd preset name reaches here untyped (config, JSON, a JS caller), so it
  // fails with the valid names instead of a property access on undefined.
  if (preset === undefined) {
    throw new Error(
      `unknown policy preset ${String(presetName)}; expected one of ${policyPresetNames.join(", ")}`,
    );
  }
  return {
    ...preset,
    ...overrides,
    // Renaming keeps the audit trail legible: a derived policy is not the template.
    id: overrides.id ?? `${preset.id}-${connectorId}`,
    connectorId,
  };
};
