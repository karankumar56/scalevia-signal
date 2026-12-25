export type {
  DnsRejection,
  DnsRejectionReason,
  EmailRejection,
  EmailRejectionReason,
  EmailTypeOptions,
  MxRecord,
  MxResolver,
} from "./email";
export {
  assertNotInferredAsVerified,
  checkDomainMx,
  classifyEmailType,
  generalInquiryLocalParts,
  systemMxResolver,
  departmentalLocalParts,
  detectPatternInferred,
  freeMailDomains,
  normalizeEmail,
  roleLocalParts,
  validateEmailSyntax,
} from "./email";

export type { NormalizedPhone, PhoneHeuristics, PhoneRejection, PhoneRejectionReason } from "./phone";
export { isVanityPhone, normalizePhone, parsedPhone, phoneHeuristics } from "./phone";

export type { ParsedHttpUrl, UrlRejection, UrlRejectionReason } from "./url";
export { isProbablyAsset, normalizeUrl, parseHttpUrl } from "./url";

export type {
  Freshness,
  LadderRejection,
  LadderRejectionReason,
  ProviderOutcome,
  StampedVerification,
  VerificationEvidenceInput,
  VerificationMethod,
} from "./verification";
export {
  freshnessLabel,
  nextVerificationStatus,
  stampVerification,
  verificationLadder,
} from "./verification";
