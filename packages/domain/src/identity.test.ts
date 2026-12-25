import { describe, expect, it } from "vitest";
import { domainKey, identityMatch, normalizeCompanyName, twoPartSuffixes } from "./identity";

describe("normalizeCompanyName", () => {
  it("keeps a possessive as one word instead of splitting it", () => {
    expect(normalizeCompanyName("Smith's Roofing Co.")).toBe("smiths roofing");
    expect(normalizeCompanyName("O’Brien’s HVAC")).toBe("obriens hvac");
  });

  it("strips legal suffixes and punctuation", () => {
    expect(normalizeCompanyName("Acme Construction LLC")).toBe("acme construction");
    expect(normalizeCompanyName("ACME CONSTRUCTION")).toBe("acme construction");
    expect(normalizeCompanyName("Acme-Construction  Ltd.")).toBe("acme construction");
  });

  it("folds accents so diacritic variants collapse", () => {
    expect(normalizeCompanyName("Café Plumbing")).toBe("cafe plumbing");
    expect(normalizeCompanyName("Cafe Plumbing")).toBe("cafe plumbing");
  });

  it("returns empty rather than inventing a comparable name", () => {
    expect(normalizeCompanyName("LLC")).toBe("");
  });
});

describe("domainKey", () => {
  it("drops subdomains and www onto the registrable domain", () => {
    expect(domainKey("WWW.Acme.com")).toBe("acme.com");
    expect(domainKey("dallas.tx.acme.com")).toBe("acme.com");
    expect(domainKey("acme.com")).toBe("acme.com");
  });

  it("does not collapse every UK company onto the public suffix", () => {
    expect(domainKey("smiths.co.uk")).toBe("smiths.co.uk");
    expect(domainKey("jones.co.uk")).toBe("jones.co.uk");
    expect(domainKey("london.jones.co.uk")).toBe("jones.co.uk");
    expect(twoPartSuffixes).toContain("co.uk");
  });

  it("leaves a bare public suffix usable rather than blank", () => {
    expect(domainKey("co.uk")).toBe("co.uk");
  });
});

describe("identityMatch", () => {
  const base = {
    nameA: "Acme Roofing",
    nameB: "Acme Roofing",
    cityA: "Austin",
    cityB: "Austin",
    countryA: "US",
    countryB: "US",
  };

  it("treats the same domain as a strong match", () => {
    const match = identityMatch({ ...base, domainA: "acme.com", domainB: "www.acme.com" });
    expect(match.strength).toBe("strong");
  });

  it("treats different domains as no match even on an identical name", () => {
    const match = identityMatch({ ...base, domainA: "acme.com", domainB: "acme-roofing.net" });
    expect(match.strength).toBe("none");
  });

  it("treats name plus geography without domains as weak, never strong", () => {
    const match = identityMatch({ ...base, domainA: null, domainB: null });
    expect(match.strength).toBe("weak");
    expect(match.key).toContain("name+geo");
  });

  it("refuses to match same-named businesses in different countries", () => {
    const match = identityMatch({
      ...base,
      domainA: null,
      domainB: null,
      countryA: "US",
      countryB: "GB",
    });
    expect(match.strength).toBe("none");
  });
});
