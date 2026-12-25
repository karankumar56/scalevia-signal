/**
 * Research connector subsystem: the contract, the network guard that every fetch
 * passes through, robots handling, extraction, registry state and cost accounting.
 *
 * Two entry points matter for safety review:
 * - `SafeFetcher` is the only code that opens a socket, so SSRF, robots, size and
 *   content-type rules are enforced there and nowhere else;
 * - `ConnectorRegistry.assertProductionReady()` is what keeps a `fixture` source or
 *   an unprobed connector out of a real campaign.
 */

export type {
  CandidateCompany,
  ConnectorDescriptor,
  HealthReport,
  NormalizedQuery,
  NormalizedResult,
} from "./connector";
export {
  candidateCompanySchema,
  connectorDescriptorSchema,
  healthReportSchema,
  normalizedQuerySchema,
  normalizedResultSchema,
} from "./connector";

export type {
  ConnectorFailure,
  ConnectorFailureKind,
  FailureOptions,
  SourceConnector,
} from "./interface";
export { cancelled, failure, isTerminalForSource } from "./interface";

export type {
  AddressClass,
  DnsResolver,
  LookupCallback,
  SsrfCheckOk,
  SsrfOptions,
  SsrfRejection,
  SsrfRejectionKind,
} from "./ssrf";
export { assertUrlAllowed, classifyAddress, makePinnedLookup, systemResolver } from "./ssrf";

export type {
  FetchRobotsText,
  RobotsAvailability,
  RobotsCacheOptions,
  RobotsDirectives,
  RobotsLookup,
  RobotsRule,
} from "./robots";
export { isPathAllowed, parseRobots, RobotsCache } from "./robots";

export type { FetchOutcome, GetOptions, SafeFetcherOptions } from "./fetcher";
export { DEFAULT_USER_AGENT, SafeFetcher } from "./fetcher";

export type {
  Extracted,
  EvidenceSeed,
  PostalAddress,
  SocialLink,
  SocialNetwork,
  StructuredEntity,
} from "./extract";
export {
  delimitUntrusted,
  extractCanonicalDomain,
  extractEmails,
  extractPhones,
  extractSocialLinks,
  extractStructuredData,
  fragment,
  MAX_EXCERPT_CHARS,
  pageText,
  stripTags,
  toEvidenceRecord,
} from "./extract";

export type { ProductionViolation, RegisterError, RegisterErrorKind } from "./registry";
export { ConnectorRegistry } from "./registry";

export type {
  BudgetError,
  BudgetErrorKind,
  BudgetSnapshot,
  CostAccountantOptions,
  SpendInput,
  UsageRecord,
  UsageTotals,
} from "./budget";
export { CostAccountant } from "./budget";

export type { FixtureConnectorOptions } from "./fixture";
export { FIXTURE_ORIGIN, fixtureUrl, FixtureConnector } from "./fixture";
