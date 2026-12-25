import { err, ok, type Err, type Result } from "@scalevia/shared";
import type { EmailType, VerificationStatus } from "@scalevia/schemas";

/**
 * Malformed input is untrusted data, so every rejection carries a reason code
 * instead of a normalised guess.
 */
export type EmailRejectionReason =
  | "empty"
  | "control_character"
  | "whitespace"
  | "missing_at"
  | "multiple_at"
  | "non_ascii_local_part"
  | "local_part_invalid"
  | "local_part_too_long"
  | "domain_empty"
  | "domain_invalid"
  | "domain_too_long"
  | "ip_literal_required"
  | "address_literal_invalid"
  | "private_address_literal"
  | "inferred_pattern_as_verified";

export type EmailRejection = {
  readonly reason: EmailRejectionReason;
  readonly detail: string;
};

const reject = (reason: EmailRejectionReason, detail: string): Err<EmailRejection> =>
  err({ reason, detail });

const isNonAscii = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return true;
  }
  return false;
};

const LOCAL_MAX = 64;
const DOMAIN_MAX = 253;
const LOCAL_ATOM = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV4_LOOKALIKE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export const freeMailDomains: readonly string[] = [
  "gmail.com",
  "googlemail.com",
  "google.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.fr",
  "yahoo.ca",
  "yahoo.com.au",
  "ymail.com",
  "rocketmail.com",
  "hotmail.com",
  "hotmail.co.uk",
  "hotmail.fr",
  "outlook.com",
  "outlook.fr",
  "live.com",
  "live.co.uk",
  "msn.com",
  "aol.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "protonmail.com",
  "proton.me",
  "pm.me",
  "mail.com",
  "gmx.com",
  "gmx.net",
  "web.de",
  "t-online.de",
  "yandex.ru",
  "yandex.com",
  "mail.ru",
  "bk.ru",
  "list.ru",
  "inbox.ru",
  "qq.com",
  "163.com",
  "126.com",
  "sina.com",
  "naver.com",
  "daum.net",
  "zoho.com",
  "fastmail.com",
  "hushmail.com",
  "att.net",
  "btinternet.com",
  "telus.net",
  "rogers.com",
  "shaw.ca",
  "bigpond.com",
  "rediffmail.com",
];

/** Checked in this order: a shared generic word beats a narrower one. */
export const generalInquiryLocalParts: readonly string[] = [
  "info",
  "infos",
  "hello",
  "hi",
  "contact",
  "contacts",
  "contactus",
  "office",
  "enquiry",
  "enquiries",
  "inquiry",
  "inquiries",
  "question",
  "questions",
  "reception",
  "frontdesk",
  "general",
  "mail",
  "email",
  "inbox",
  "welcome",
];

export const departmentalLocalParts: readonly string[] = [
  "sales",
  "support",
  "service",
  "services",
  "help",
  "marketing",
  "billing",
  "accounts",
  "accounting",
  "finance",
  "careers",
  "careersat",
  "recruiting",
  "recruitment",
  "jobs",
  "hr",
  "humanresources",
  "press",
  "media",
  "pr",
  "legal",
  "compliance",
  "operations",
  "ops",
  "logistics",
  "delivery",
  "dispatch",
  "projects",
  "estimating",
  "estimates",
  "quotes",
  "quote",
  "partners",
  "partnerships",
  "vendors",
  "procurement",
  "bookkeeping",
  "payroll",
  "development",
  "engineering",
  "success",
];

export const roleLocalParts: readonly string[] = [
  "owner",
  "founder",
  "cofounder",
  "admin",
  "administrator",
  "manager",
  "mgr",
  "supervisor",
  "director",
  "president",
  "principal",
  "ceo",
  "cto",
  "coo",
  "cfo",
  "vp",
  "team",
  "staff",
  "webmaster",
  "postmaster",
];

const validIpv4 = (value: string): boolean => {
  const octets = IPV4.exec(value);
  if (octets === null) return false;
  for (let i = 1; i <= 4; i += 1) {
    const octet = Number(octets[i] ?? "");
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return false;
  }
  return true;
};

const validIpv6 = (value: string): boolean => {
  if (value.length === 0 || value.includes(":::")) return false;
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const group = /^[0-9A-Fa-f]{1,4}$/;
  const sides = halves.map((half) => (half === "" ? [] : half.split(":")));
  const left = sides[0] ?? [];
  const right = sides[1] ?? [];
  for (const side of [left, right]) {
    for (const part of side) {
      if (!group.test(part)) return false;
    }
  }
  const count = left.length + right.length;
  return halves.length === 2 ? count <= 7 : count === 8;
};

/** Loopback, private, link-local and unique-local literals never receive business mail. */
const isPrivateLiteral = (innerLower: string): boolean => {
  if (innerLower.startsWith("ipv6:")) {
    const body = innerLower.slice("ipv6:".length);
    if (body === "::1") return true;
    const head = body.split(":")[0] ?? "";
    return head.startsWith("fe8") || head.startsWith("fe9") || head.startsWith("fea")
      || head.startsWith("feb") || head.startsWith("fc") || head.startsWith("fd");
  }
  const octets = IPV4.exec(innerLower);
  if (octets === null) return false;
  const a = Number(octets[1] ?? "");
  const b = Number(octets[2] ?? "");
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 169 && b === 254;
};

const isAddressLiteral = (domain: string): boolean =>
  domain.startsWith("[") && domain.endsWith("]");

const validateLiteralDomain = (domain: string): Result<string, EmailRejection> => {
  const inner = domain.slice(1, -1);
  if (inner.length === 0) {
    return reject("address_literal_invalid", "address literal has no address inside the brackets");
  }
  const innerLower = inner.toLowerCase();
  const v6 = innerLower.startsWith("ipv6:");
  const address = v6 ? innerLower.slice("ipv6:".length) : innerLower;
  const shapeOk = v6 ? validIpv6(address) : validIpv4(address);
  if (!shapeOk) {
    return reject("address_literal_invalid", `address literal ${domain} is not a valid IPv4 or IPv6 form`);
  }
  if (isPrivateLiteral(innerLower)) {
    return reject("private_address_literal", "non-public address literals are refused as contact domains");
  }
  // The IPv6 tag is case-insensitive on the wire but canonical in storage.
  return ok(v6 ? `[IPv6:${innerLower.slice("ipv6:".length)}]` : `[${innerLower}]`);
};

const validatePlainDomain = (domain: string): Result<string, EmailRejection> => {
  if (IPV4_LOOKALIKE.test(domain)) {
    return reject(
      "ip_literal_required",
      "an IP address used as a domain must be written as a bracketed address literal",
    );
  }
  if (domain.length > DOMAIN_MAX) {
    return reject("domain_too_long", `domain exceeds ${DOMAIN_MAX} characters`);
  }
  const labels = domain.split(".");
  if (labels.length < 2) {
    return reject("domain_invalid", "domain must be a fully qualified host with a public suffix");
  }
  for (const label of labels) {
    if (!LABEL.test(label)) {
      return reject("domain_invalid", `domain label ${JSON.stringify(label)} is not RFC-5322 compliant`);
    }
  }
  const last = labels[labels.length - 1] ?? "";
  if (/^\d+$/.test(last)) {
    return reject("ip_literal_required", "a numeric final label looks like an IP address, not a domain");
  }
  return ok(domain);
};

/** IDN hosts become punycode here so the stored value is the ASCII form DNS actually uses. */
const asciiDomain = (domain: string): string | null => {
  try {
    const host = new URL(`http://${domain}`).hostname;
    return /^[\x21-\x7e]+$/.test(host) ? host.toLowerCase() : null;
  } catch {
    return null;
  }
};

const validateDomain = (raw: string): Result<string, EmailRejection> => {
  if (raw.length === 0) return reject("domain_empty", "no domain after the @");
  if (isAddressLiteral(raw)) return validateLiteralDomain(raw.toLowerCase());
  const ascii = isNonAscii(raw) ? asciiDomain(raw) : raw.toLowerCase();
  if (ascii === null) return reject("domain_invalid", "internationalized domain could not be encoded");
  return validatePlainDomain(ascii);
};

const validateLocalPart = (local: string): Result<string, EmailRejection> => {
  if (local.length === 0) return reject("local_part_invalid", "no local part before the @");
  if (isNonAscii(local)) {
    return reject(
      "non_ascii_local_part",
      "non-ASCII local parts are refused: SMTPUTF8 support cannot be assumed for the receiving domain",
    );
  }
  if (local.length > LOCAL_MAX) {
    return reject("local_part_too_long", `local part exceeds ${LOCAL_MAX} characters`);
  }
  if (!LOCAL_ATOM.test(local)) {
    return reject(
      "local_part_invalid",
      "quoted, dotted-edge and spaced local parts are refused because they are usually harvesting noise",
    );
  }
  return ok(local);
};

const splitEmail = (value: string): Result<{ local: string; domain: string }, EmailRejection> => {
  const at = value.indexOf("@");
  if (at === -1) return reject("missing_at", "no @ separator");
  if (value.indexOf("@", at + 1) !== -1) {
    return reject("multiple_at", "more than one @ separator; quoted local parts are not accepted");
  }
  return ok({ local: value.slice(0, at), domain: value.slice(at + 1) });
};

/**
 * Returns the stored form: trimmed, `mailto:` removed, domain lowercased (punycoded),
 * local part case preserved because RFC-5322 makes it technically significant.
 */
export const normalizeEmail = (raw: string): Result<string, EmailRejection> => {
  if (typeof raw !== "string") return reject("empty", "expected a string");
  let value = raw.trim();
  if (/^mailto:/i.test(value)) value = value.slice("mailto:".length).trim();
  if (value.length === 0) return reject("empty", "nothing left after trimming and mailto: removal");
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return reject("control_character", "control characters are never valid in an address");
    }
  }
  if (/\s/.test(value)) {
    return reject("whitespace", "internal whitespace is not a valid address; strip it at the source instead");
  }
  const parts = splitEmail(value);
  if (!parts.ok) return parts;
  const domain = validateDomain(parts.value.domain);
  if (!domain.ok) return domain;
  const local = validateLocalPart(parts.value.local);
  if (!local.ok) return local;
  return ok(`${local.value}@${domain.value}`);
};

export const validateEmailSyntax = (email: string): boolean => {
  const value = typeof email === "string" ? email.trim() : "";
  if (value.length === 0 || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  const parts = splitEmail(value);
  if (!parts.ok) return false;
  return validateLocalPart(parts.value.local).ok && validateDomain(parts.value.domain).ok;
};

export type MxRecord = { readonly exchange: string; readonly priority: number };

/** Injectable so tests never touch DNS and production can add caching or a resolver pool. */
export type MxResolver = (domain: string) => Promise<readonly MxRecord[]>;

export type DnsRejectionReason =
  | "invalid_domain"
  | "address_literal_domain"
  | "resolver_failed"
  | "resolver_misconfigured";

export type DnsRejection = {
  readonly reason: DnsRejectionReason;
  readonly detail: string;
};

// Kept behind a call so bundlers for the web and desktop clients never pull node:dns in.
export const systemMxResolver: MxResolver = async (domain) => {
  const dns = await import("node:dns/promises");
  const records = await dns.resolveMx(domain);
  return records.map((record) => ({ exchange: record.exchange, priority: record.priority }));
};

export const checkDomainMx = async (
  domain: string,
  resolver: MxResolver = systemMxResolver,
): Promise<Result<boolean, DnsRejection>> => {
  const validated = validateDomain(domain.trim());
  if (!validated.ok) {
    return err({ reason: "invalid_domain", detail: validated.error.detail });
  }
  if (isAddressLiteral(validated.value)) {
    return err({
      reason: "address_literal_domain",
      detail: "an address literal has no DNS name to query, so MX cannot be claimed",
    });
  }
  let records: readonly MxRecord[];
  try {
    records = await resolver(validated.value);
  } catch (cause) {
    return err({
      reason: "resolver_failed",
      detail: `MX lookup for ${validated.value} failed: ${String(cause).slice(0, 200)}`,
    });
  }
  if (!Array.isArray(records)) {
    return err({ reason: "resolver_misconfigured", detail: "resolver must resolve to an array of records" });
  }
  const usable = records.filter(
    (record) =>
      typeof record?.exchange === "string"
      && record.exchange.trim().length > 0
      && record.exchange.trim() !== ".",
  );
  return ok(usable.length > 0);
};

const nameTokens = (value: string): string[] =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((token) => token.length > 0);

const localTokens = (local: string): string[] => local.toLowerCase().split(/[._+-]+/).filter(Boolean);

const firstMatch = (
  tokens: readonly string[],
  lists: readonly (readonly string[])[],
): number => {
  for (let i = 0; i < lists.length; i += 1) {
    const list = lists[i];
    if (list === undefined) continue;
    if (tokens.some((token) => list.includes(token))) return i;
  }
  return -1;
};

/**
 * A single unseparated token is as likely to be "newsletter" as "jsmith", so it
 * only counts as a person name when the display name corroborates the spelling.
 */
const looksLikePersonName = (local: string, domainBase: string, displayName: string | null): boolean => {
  const tokens = localTokens(local);
  const only = tokens[0];
  if (tokens.length === 0 || tokens.length > 3) return false;
  if (!tokens.every((token) => /^[a-z]+$/.test(token))) return false;
  // joe@joeconsulting.com is the company's own label, not evidence of a person.
  if (tokens.some((token) => token === domainBase)) return false;
  if (tokens.length === 1) {
    if (only === undefined) return false;
    const names = nameTokens(displayName ?? "");
    if (names.length < 2) return false;
    const given = names[0] ?? "";
    const family = names[names.length - 1] ?? "";
    return [`${given}${family}`, `${family}${given}`, `${given}${family.charAt(0)}`,
      `${given.charAt(0)}${family}`].includes(only);
  }
  return tokens.join("").length >= 4;
};

/**
 * Conservative by construction: true only for an exact firstlast / first.last /
 * firstl / flast spelling of the display name. Anything looser stays unknown.
 */
export const detectPatternInferred = (
  email: string,
  domain: string,
  displayName: string | null,
): boolean => {
  if (typeof displayName !== "string") return false;
  const at = email.lastIndexOf("@");
  const local = (at === -1 ? email : email.slice(0, at)).toLowerCase();
  if (local.length === 0) return false;
  const names = nameTokens(displayName);
  const host = domain.toLowerCase().replace(/^\[/, "");
  const base = (host.split(".")[0] ?? "").replace(/[^a-z0-9]/g, "");
  const given = names[0];
  if (given === undefined) return false;
  const family = names[names.length - 1] ?? "";
  const single = names.length === 1;
  const separators = [".", "-", "_", ""];
  const candidates = single
    ? [given]
    : [
        ...separators.map((sep) => `${given}${sep}${family}`),
        `${given}${family[0] ?? ""}`,
        `${given[0] ?? ""}${family}`,
      ];
  if (base.length > 0 && !single) {
    // john@acme.com for a contact named John Smith is the most common guess of all
    // and indistinguishable from a discovered mailbox, so it is labelled inferred.
    candidates.push(given, family);
  }
  return candidates.includes(local);
};

export type EmailTypeOptions = {
  readonly knownRoleWords?: readonly string[] | undefined;
  /** Caller-asserted derivation. Wins over every other classification. */
  readonly inferred?: boolean | undefined;
  /** When supplied, a naming-pattern match classifies as inferred_pattern. */
  readonly displayName?: string | null | undefined;
};

export const classifyEmailType = (email: string, opts?: EmailTypeOptions): EmailType => {
  const normalized = normalizeEmail(email);
  if (!normalized.ok) return "unknown";
  const at = normalized.value.lastIndexOf("@");
  const local = normalized.value.slice(0, at).toLowerCase();
  const domain = normalized.value.slice(at + 1);
  const host = isAddressLiteral(domain) ? domain.slice(1, -1) : domain;
  const domainBase = (host.split(".")[0] ?? "").replace(/[^a-z0-9]/g, "");

  if (opts?.inferred === true) return "inferred_pattern";
  if (detectPatternInferred(local, domain, opts?.displayName ?? null)) return "inferred_pattern";
  if (freeMailDomains.includes(host)) return "personal";

  const tokens = localTokens(local);
  const roleWords = opts?.knownRoleWords;
  const matched = firstMatch(tokens, [
    generalInquiryLocalParts,
    departmentalLocalParts,
    roleWords === undefined ? roleLocalParts : [...roleLocalParts, ...roleWords],
  ]);
  if (matched === 0) return "general_inquiry";
  if (matched === 1) return "departmental";
  if (matched === 2) return "role_based";

  return looksLikePersonName(local, domainBase, opts?.displayName ?? null)
    ? "individual_business"
    : "unknown";
};

/**
 * The headline rule: a pattern-guessed address may never carry a label that
 * implies a check happened. Only assertions of nothing are allowed.
 */
export const assertNotInferredAsVerified = (
  status: VerificationStatus,
  inferred: boolean,
): Result<true, EmailRejection> => {
  if (!inferred) return ok(true);
  if (status === "unverified" || status === "unknown") return ok(true);
  return reject(
    "inferred_pattern_as_verified",
    `a pattern-derived address cannot be labelled ${status}; only unverified or unknown is honest`,
  );
};
