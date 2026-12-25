/**
 * Company identity resolution keys. Two real businesses with similar names must
 * not merge, so the strongest key is the registrable domain and name-only
 * agreement is explicitly treated as weak.
 */

/**
 * Collapses case, punctuation, spacing and corporate suffixes so
 * "Smith's Roofing Co." and "smith roofing company" compare equal.
 */
const LEGAL_SUFFIXES = new Set([
  "inc",
  "llc",
  "ltd",
  "limited",
  "plc",
  "gmbh",
  "sarl",
  "sas",
  "spa",
  "oy",
  "ab",
  "as",
  "nv",
  "bv",
  "co",
  "company",
  "corp",
  "corporation",
  "group",
  "holdings",
  "partners",
  "the",
]);

export const normalizeCompanyName = (raw: string): string => {
  const words = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    // Apostrophes are possessives, not word boundaries: "Smith's" must not
    // become "smith s", which would break the dedup key it feeds.
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0 && !LEGAL_SUFFIXES.has(word));
  return words.join(" ");
};

/**
 * Strips subdomains and `www` so branch sites collapse onto the parent domain.
 *
 * A naive "last two labels" rule is wrong for countries that use two-part
 * public suffixes: `smiths.co.uk` would reduce to `co.uk` and merge every
 * British company in the database into one identity. The suffixes below are
 * handled as a special case. This is a curated shortlist, not the full
 * Public Suffix List; replace it with `@scalevia/utilities` PSL data before
 * relying on identity resolution for countries outside the covered set.
 */
const TWO_PART_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "net.uk", "ltd.uk", "plc.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.nz", "net.nz", "org.nz", "govt.nz",
  "co.in", "net.in", "org.in", "gen.in", "firm.in",
  "com.br", "net.br", "org.br",
  "co.za", "org.za", "net.za", "web.za",
  "com.sg", "net.sg", "org.sg", "gov.sg",
  "com.hk", "org.hk", "net.hk",
  "co.jp", "or.jp", "ne.jp", "ac.jp", "go.jp",
  "com.mx", "com.ar", "com.co", "com.pe", "com.cl", "com.ve", "com.ec",
  "com.tr", "com.pl", "com.tw", "com.my", "com.ph", "com.vn", "com.pk",
  "com.sa", "com.eg", "com.ng", "co.ke", "com.gt", "com.bo", "com.uy",
  "com.cn", "com.ua", "com.gr", "com.pt", "co.il", "com.qa", "com.kw",
]);

export const twoPartSuffixes: readonly string[] = [...TWO_PART_SUFFIXES];

export const domainKey = (host: string): string => {
  const cleaned = host
    .toLowerCase()
    .trim()
    .replace(/^\./, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  const labels = cleaned.split(".").filter((label) => label.length > 0);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  const depth = TWO_PART_SUFFIXES.has(lastTwo) ? 3 : 2;
  return labels.slice(-depth).join(".");
};

export type IdentityMatch =
  | { readonly strength: "strong"; readonly key: string }
  | { readonly strength: "weak"; readonly key: string }
  | { readonly strength: "none"; readonly key: null };

/**
 * Domain equality is a strong signal. Name plus city is weak and must go to
 * human review, because franchisees and same-named firms collide constantly.
 */
export const identityMatch = (input: {
  readonly domainA: string | null;
  readonly domainB: string | null;
  readonly nameA: string;
  readonly nameB: string;
  readonly cityA: string | null;
  readonly cityB: string | null;
  readonly countryA: string;
  readonly countryB: string;
}): IdentityMatch => {
  const a = input.domainA === null ? null : domainKey(input.domainA);
  const b = input.domainB === null ? null : domainKey(input.domainB);
  if (a !== null && b !== null) {
    return a === b
      ? { strength: "strong", key: `domain:${a}` }
      : { strength: "none", key: null };
  }
  const nameA = normalizeCompanyName(input.nameA);
  const nameB = normalizeCompanyName(input.nameB);
  const sameGeography =
    input.countryA.toLowerCase() === input.countryB.toLowerCase() &&
    (input.cityA === null || input.cityB === null ||
      input.cityA.toLowerCase() === input.cityB.toLowerCase());
  if (nameA.length > 0 && nameA === nameB && sameGeography) {
    return { strength: "weak", key: `name+geo:${nameA}:${input.countryA.toLowerCase()}` };
  }
  return { strength: "none", key: null };
};
