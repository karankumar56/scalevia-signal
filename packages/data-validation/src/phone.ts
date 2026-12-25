import { err, ok, type Result } from "@scalevia/shared";

/**
 * Phone handling is deliberately narrow. Real reachability needs per-country
 * numbering rules (subscriber lengths, valid NPA/NXX allocations, carrier
 * ranges), which belong to a numbering library or a validation provider, not
 * here. Everything below is *formatting* only.
 *
 * Therefore:
 * - `normalizePhone` output proves nothing but shape.
 * - `phoneHeuristics(...).plausible` means the digits look like a phone number
 *   by length and allocation-shape heuristics. It is NOT evidence of reachability.
 * - The ceiling for a contact whose only check is this file is `syntax_valid`.
 *   `provider_verified` requires a validation provider response, recorded with a
 *   date and the provider id by the caller (see verification.ts).
 */

export type PhoneRejectionReason =
  | "empty"
  | "control_character"
  | "unsupported_character"
  | "unresolved_letters"
  | "extension_unsupported"
  | "no_digits"
  | "too_short"
  | "too_long"
  | "missing_default_country"
  | "invalid_default_country";

export type PhoneRejection = {
  readonly reason: PhoneRejectionReason;
  readonly detail: string;
};

const reject = (reason: PhoneRejectionReason, detail: string): Result<string, PhoneRejection> =>
  err({ reason, detail });

const KEYPAD_GROUPS: readonly [string, string][] = [
  ["abc", "2"],
  ["def", "3"],
  ["ghi", "4"],
  ["jkl", "5"],
  ["mno", "6"],
  ["pqrs", "7"],
  ["tuv", "8"],
  ["wxyz", "9"],
];

const keypadDigit = (letter: string): string | null => {
  const lower = letter.toLowerCase();
  for (const [group, digit] of KEYPAD_GROUPS) {
    if (group.includes(lower)) return digit;
  }
  return null;
};

const MIN_DIGITS = 6;
const MAX_DIGITS = 15;

const stripSeparators = (raw: string): string =>
  raw
    .normalize("NFKC")
    .replace(/[\s.()\-/\u2010-\u2015\u00A0\u202F\u2007]/g, "")
    .replace(/^tel:/i, "");

const letterCount = (value: string): number => (value.match(/[A-Za-z]/g) ?? []).length;
const digitCount = (value: string): number => (value.match(/\d/g) ?? []).length;

const bodyForPattern = (raw: string): string | null => {
  const body = stripSeparators(typeof raw === "string" ? raw.trim() : "").replace(/^\+/, "");
  return /^[0-9A-Za-z]+$/.test(body) ? body : null;
};

/**
 * A vanity number reads as a word inside a real dial string: digits first, then
 * at least two letters, with enough digits around them to still be a number.
 * "call me" and "FLOWERS" are marketing text, not numbers, and stay rejected.
 */
export const isVanityPhone = (raw: string): boolean => {
  const body = bodyForPattern(raw);
  if (body === null) return false;
  const letters = letterCount(body);
  const digits = digitCount(body);
  return (
    /^[0-9]/.test(body) && letters >= 2 && digits >= 3 && body.length >= 8 && body.length <= 15
  );
};

const expandVanity = (body: string): string | null => {
  let out = "";
  for (const char of body) {
    if (/\d/.test(char)) {
      out += char;
      continue;
    }
    if (/[A-Za-z]/.test(char)) {
      const digit = keypadDigit(char);
      if (digit === null) return null;
      out += digit;
      continue;
    }
    return null;
  }
  return out;
};

const hasExtension = (raw: string): boolean => {
  const compact = stripSeparators(raw);
  return (
    /(?:^|[^a-z])(?:ext|extension)[^a-z0-9]*\d/i.test(compact)
    || /(?:x|#)\d{1,7}$/.test(compact)
    || /(?:^|[^0-9])pp\d+/i.test(compact)
  );
};

export type NormalizedPhone = {
  /** E.164-style digits including the country code, without the `+`. */
  readonly digits: string;
  /** Dial code when it came from a leading `+`, `00`, or the default country. */
  readonly countryCode: string | null;
};

const countryCodeOf = (digits: string): string | null => {
  // Only the two single-digit codes are unambiguous without a numbering table;
  // everything else is reported as unknown instead of guessed.
  const first = digits.charAt(0);
  return first === "1" || first === "7" ? first : null;
};

/** `defaultCountry` is a dial code (`"1"`, `"+44"`), not an ISO code: mapping ISO to dial codes is a numbering-table job. */
export const normalizePhone = (raw: string, defaultCountry?: string): Result<string, PhoneRejection> => {
  if (typeof raw !== "string") return reject("empty", "expected a string");
  const trimmed = raw.trim();
  if (trimmed.length === 0) return reject("empty", "no phone number after trimming");
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return reject("control_character", "control characters never belong in a phone number");
    }
  }
  if (hasExtension(trimmed)) {
    return reject(
      "extension_unsupported",
      "extensions cannot be stored in an E.164 value; keep them in a separate note field",
    );
  }
  if (/\(\s*0\s*\)/.test(trimmed)) {
    return reject(
      "unsupported_character",
      "the (0) trunk-prefix notation means the zero is dialled only domestically; resolving it needs the country's numbering rules",
    );
  }

  let body = stripSeparators(trimmed);
  let international = false;
  if (body.startsWith("+")) {
    body = body.slice(1);
    international = true;
  } else if (body.startsWith("00")) {
    body = body.slice(2);
    international = true;
  }

  if (/[A-Za-z]/.test(body)) {
    if (!isVanityPhone(trimmed)) {
      return reject(
        "unresolved_letters",
        "letters map to keypad digits only for a clear vanity pattern; ambiguous alphanumeric input is refused",
      );
    }
    const expanded = expandVanity(body);
    if (expanded === null) return reject("unsupported_character", "letters could not be mapped to keypad digits");
    body = expanded;
  }
  if (/[^0-9]/.test(body)) {
    return reject(
      "unsupported_character",
      "characters other than digits, separators and a leading + cannot be resolved into a number",
    );
  }
  if (body.length === 0) return reject("no_digits", "no digits remain after stripping formatting");

  if (!international) {
    const cc = (defaultCountry ?? "").trim().replace(/^\+/, "");
    if (defaultCountry !== undefined && !/^\d{1,3}$/.test(cc)) {
      return reject("invalid_default_country", `default country dial code ${JSON.stringify(defaultCountry)} must be 1-3 digits`);
    }
    if (cc.length === 0) {
      return reject(
        "missing_default_country",
        "a national number cannot be normalised internationally without knowing the market",
      );
    }
    // A leading trunk zero is dialled nationally but is not part of the E.164 number.
    // A body that already carries the dial code plus a full subscriber length is left
    // alone; callers who mean a national number should omit the country code, or write
    // an explicit `+` / `00`. Ambiguity here cannot be resolved without a numbering table.
    const alreadyCarriesCountryCode = body.startsWith(cc) && body.length - cc.length >= 9;
    if (!alreadyCarriesCountryCode) {
      body = cc + (body.startsWith("0") ? body.slice(1) : body);
    }
  }

  if (body.length < MIN_DIGITS) return reject("too_short", `${body.length} digits is below the ${MIN_DIGITS}-digit floor`);
  if (body.length > MAX_DIGITS) return reject("too_long", `${body.length} digits exceeds E.164's ${MAX_DIGITS}`);
  if (/^0+$/.test(body)) return reject("no_digits", "an all-zero digit string is a placeholder, not a number");
  return ok(`+${body}`);
};

export const parsedPhone = (raw: string, defaultCountry?: string): Result<NormalizedPhone, PhoneRejection> => {
  const normalized = normalizePhone(raw, defaultCountry);
  if (!normalized.ok) return normalized;
  const digits = normalized.value.slice(1);
  return ok({ digits, countryCode: countryCodeOf(digits) });
};

export type PhoneHeuristics = {
  readonly plausible: boolean;
  readonly reasons: string[];
};

const SEQUENTIAL = /(0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210)/;

/**
 * Formatting heuristics only. `plausible: true` caps the status at
 * `syntax_valid`; a reachable claim requires provider evidence with a date.
 */
export const phoneHeuristics = (
  phone: string,
  opts?: { readonly minLength?: number | undefined },
): PhoneHeuristics => {
  const reasons: string[] = [];
  if (!/^\+?[0-9]+$/.test(phone.trim())) {
    return { plausible: false, reasons: ["not_e164_shape"] };
  }
  const digits = phone.trim().replace(/^\+/, "");
  const minLength = opts?.minLength ?? 8;
  if (digits.length < minLength) reasons.push(`shorter_than_${minLength}_digits`);
  if (digits.length > MAX_DIGITS) reasons.push("longer_than_e164");
  if (digits.charAt(0) === "0") reasons.push("country_code_starts_with_zero");
  if (/^(\d)\1+$/.test(digits)) reasons.push("single_repeated_digit");
  if (SEQUENTIAL.test(digits)) reasons.push("sequential_digit_run");
  if (digits.startsWith("1") && digits.length === 11) {
    if (digits.slice(4, 7) === "555" && digits.slice(7, 9) === "01") {
      reasons.push("reserved_fictional_nanp_range");
    }
    const areaCodeLead = digits.charAt(1);
    if (areaCodeLead === "0" || areaCodeLead === "1") reasons.push("north_american_area_code_invalid");
  }
  return { plausible: reasons.length === 0, reasons };
};
