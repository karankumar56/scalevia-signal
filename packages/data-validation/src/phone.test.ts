import { describe, expect, it } from "vitest";
import type { Result } from "@scalevia/shared";
import {
  isVanityPhone,
  normalizePhone,
  parsedPhone,
  phoneHeuristics,
  type PhoneRejection,
} from "./phone";

const reasonOf = <T, E extends { reason: string }>(result: Result<T, E>): string => {
  if (result.ok) throw new Error("expected a rejection");
  return result.error.reason;
};

const digitsOf = (result: Result<string, PhoneRejection>): string => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.value;
};

describe("normalizePhone", () => {
  it("treats a leading 00 as the international prefix", () => {
    expect(digitsOf(normalizePhone("00155512345"))).toBe("+155512345");
    expect(digitsOf(normalizePhone("00 44 20 7946 0018"))).toBe("+442079460018");
  });

  it("strips separators and keeps a leading plus", () => {
    expect(digitsOf(normalizePhone("+1 (555) 123-4567"))).toBe("+15551234567");
    expect(digitsOf(normalizePhone("tel:+44-20-7946-0018"))).toBe("+442079460018");
    expect(digitsOf(normalizePhone("+39 02 1234 5678"))).toBe("+390212345678");
  });

  it("adds a default country code only for a national number", () => {
    expect(digitsOf(normalizePhone("555 123 4567", "1"))).toBe("+15551234567");
    expect(digitsOf(normalizePhone("020 7946 0018", "+44"))).toBe("+442079460018");
    expect(digitsOf(normalizePhone("+15551234567", "44"))).toBe("+15551234567");
  });

  it("refuses a national number with no country context", () => {
    expect(reasonOf(normalizePhone("5551234567"))).toBe("missing_default_country");
    expect(reasonOf(normalizePhone("5551234567", "us"))).toBe("invalid_default_country");
  });

  it("maps letters only for a clear vanity pattern", () => {
    expect(digitsOf(normalizePhone("+1-800-FLOWERS"))).toBe("+18003569377");
    expect(reasonOf(normalizePhone("call me now"))).toBe("unresolved_letters");
    expect(reasonOf(normalizePhone("FLOWERS"))).toBe("unresolved_letters");
    expect(reasonOf(normalizePhone("+1555AB"))).toBe("unresolved_letters");
  });

  it("refuses extensions, trunk-prefix notation and stray characters", () => {
    expect(reasonOf(normalizePhone("+44 20 7946 0018 ext. 89"))).toBe("extension_unsupported");
    expect(reasonOf(normalizePhone("+15551234567 x89"))).toBe("extension_unsupported");
    expect(reasonOf(normalizePhone("+1 (0) 207 946 0018"))).toBe("unsupported_character");
    expect(reasonOf(normalizePhone("+1555*1234"))).toBe("unsupported_character");
  });

  it("bounds the digit count and rejects placeholders and control characters", () => {
    expect(reasonOf(normalizePhone("+12345"))).toBe("too_short");
    expect(reasonOf(normalizePhone("+123456789012345678"))).toBe("too_long");
    expect(reasonOf(normalizePhone("00000000"))).toBe("no_digits");
    expect(reasonOf(normalizePhone("+1555123\r4567"))).toBe("control_character");
    expect(reasonOf(normalizePhone(""))).toBe("empty");
    expect(reasonOf(normalizePhone("----"))).toBe("no_digits");
  });

  it("exposes parsed digits and only an unambiguous country code", () => {
    const nanp = parsedPhone("+15551234567");
    expect(nanp.ok && nanp.value).toEqual({ digits: "15551234567", countryCode: "1" });
    const uk = parsedPhone("+442079460018");
    expect(uk.ok && uk.value.countryCode).toBeNull();
  });
});

describe("isVanityPhone", () => {
  it("recognises digits followed by a spelled word", () => {
    expect(isVanityPhone("1-800-FLOWERS")).toBe(true);
    expect(isVanityPhone("+1 800 GOT JUNK")).toBe(true);
  });

  it("is false for plain numbers and for word-only text", () => {
    expect(isVanityPhone("+1 800 243 5837")).toBe(false);
    expect(isVanityPhone("FLOWERS")).toBe(false);
    expect(isVanityPhone("call me")).toBe(false);
    expect(isVanityPhone("")).toBe(false);
  });
});

describe("phoneHeuristics", () => {
  it("reports a well-formed number as plausible", () => {
    expect(phoneHeuristics("+442079460018")).toEqual({ plausible: true, reasons: [] });
  });

  it("names formatting problems instead of returning a bare boolean", () => {
    expect(phoneHeuristics("+44123").reasons).toContain("shorter_than_8_digits");
    expect(phoneHeuristics("+44123", { minLength: 4 }).plausible).toBe(true);
    expect(phoneHeuristics("+11111111111").reasons).toContain("single_repeated_digit");
    expect(phoneHeuristics("+0123456789").reasons).toContain("country_code_starts_with_zero");
    expect(phoneHeuristics("+442071234567").reasons).toContain("sequential_digit_run");
    expect(phoneHeuristics("+123").plausible).toBe(false);
  });

  it("flags the reserved fictional NANP block and an impossible area code", () => {
    expect(phoneHeuristics("+15555550123").reasons).toContain("reserved_fictional_nanp_range");
    expect(phoneHeuristics("+10234567890").reasons).toContain("north_american_area_code_invalid");
  });

  it("refuses to judge anything that is not a digit string", () => {
    expect(phoneHeuristics("call me")).toEqual({ plausible: false, reasons: ["not_e164_shape"] });
    expect(phoneHeuristics("")).toEqual({ plausible: false, reasons: ["not_e164_shape"] });
  });
});
