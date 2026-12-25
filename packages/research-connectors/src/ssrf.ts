import { err, ok, type Result } from "@scalevia/shared";
import dns from "node:dns/promises";

/**
 * Network-literal guard for every outbound request.
 *
 * SECURITY GUARANTEE (docs/security.md, "SSRF is the main one"):
 * `assertUrlAllowed` resolves DNS itself and returns the addresses it vetted.
 * Callers MUST pin the socket to those addresses with `makePinnedLookup` (see
 * `fetcher.ts`) instead of letting the HTTP stack resolve the hostname again.
 * A short-TTL record can otherwise answer a public address to the check and a
 * private one to the connection; pinning removes the second lookup, so there is
 * nothing left to rebind.
 */

export type AddressClass =
  | "public"
  | "private"
  | "loopback"
  | "link_local"
  | "carrier_grade_nat"
  | "multicast"
  | "unspecified"
  | "invalid";

/** Production fetches public addresses and nothing else. */
const FETCHABLE: readonly AddressClass[] = ["public"];
/**
 * Test mode widens to loopback only - see `SsrfOptions.allowPrivateNetworks`.
 * Link-local stays blocked, so 169.254.169.254 remains refused even in tests.
 */
const FETCHABLE_IN_TEST_MODE: readonly AddressClass[] = ["public", "loopback"];

export interface DnsResolver {
  /** Every address a hostname currently resolves to. */
  lookup(hostname: string): Promise<string[]>;
}

/**
 * What a real socket would use. `dns.lookup` rather than `dns.resolve` so that
 * `/etc/hosts` entries and `localhost` behave identically in the check and at
 * the connection; if the two disagree the check is decorative.
 */
export const systemResolver: DnsResolver = {
  async lookup(hostname: string): Promise<string[]> {
    const answers = await dns.lookup(hostname, { all: true, verbatim: true });
    return answers.map((answer) => answer.address);
  },
};

export type SsrfRejectionKind =
  | "invalid_url"
  | "scheme_not_allowed"
  | "credentials_in_url"
  | "ip_literal_host"
  | "internal_host_name"
  | "no_addresses"
  | "restricted_address"
  | "port_not_allowed";

export interface SsrfRejection {
  kind: SsrfRejectionKind;
  message: string;
  hostname: string;
  address?: string;
  addressClass?: AddressClass;
}

export interface SsrfCheckOk {
  url: string;
  hostname: string;
  /** Vetted addresses, in preference order. Pin the connection to these. */
  ips: string[];
  port: number;
  scheme: "http" | "https";
}

export interface SsrfOptions {
  resolver?: DnsResolver;
  /**
   * TEST ONLY. Permits loopback so a vitest `node:http` server on 127.0.0.1 can
   * be reached, and permits IP-literal hosts because that is how such a server
   * is addressed. Narrower than the name suggests: private, link-local (the
   * 169.254.169.254 cloud metadata endpoint), carrier-NAT and reserved ranges
   * stay blocked, so tests exercise the same guard production uses.
   * Throws when `NODE_ENV === "production"`.
   */
  allowPrivateNetworks?: true;
  /** Permit a hostname written as a raw IP literal. Off unless test mode sets it. */
  allowIpLiteralHost?: boolean;
  /** Effective-port allowlist. Defaults to 80/443: a public host on :6379 is still internal. */
  allowedPorts?: readonly number[];
  /** Names exempt from the single-label refusal, for allowlisted internal tooling. */
  allowHostNames?: readonly string[];
}

const DEFAULT_PORTS: readonly number[] = [80, 443];

const octets = (raw: string): number[] | null => {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    // Leading zeros are rejected: `010.0.0.1` reads as 8.0.0.0 in some
    // resolvers, which is the classic way to write 10.0.0.0 past a filter.
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    out.push(value);
  }
  return out;
};

const hexGroup = (segment: string): number | null =>
  /^[0-9a-fA-F]{1,4}$/.test(segment) ? Number.parseInt(segment, 16) : null;

/** Expands an IPv6 literal into exactly eight 16-bit groups, or null. */
const hextets = (raw: string): number[] | null => {
  const withoutZone = raw.split("%", 1)[0] ?? "";
  if (withoutZone.length === 0) return null;
  const body = withoutZone.startsWith("[") && withoutZone.endsWith("]")
    ? withoutZone.slice(1, -1)
    : withoutZone;
  if (body.length === 0 || /[^0-9a-fA-F:.]/.test(body)) return null;

  const halves = body.split("::");
  if (halves.length > 2) return null;
  const compressed = halves.length === 2;
  const leftText = (halves[0] ?? "").length === 0 ? [] : (halves[0] ?? "").split(":");
  const rightText = !compressed || (halves[1] ?? "").length === 0 ? [] : (halves[1] ?? "").split(":");
  const segments = [...leftText, ...rightText];

  // An embedded IPv4 is only legal as the final group of the address.
  const trailingAllowed = compressed ? rightText.length > 0 : true;
  const groups: number[] = [];
  for (const [index, segment] of segments.entries()) {
    if (segment.includes(".")) {
      const isLast = index === segments.length - 1;
      if (!isLast || !trailingAllowed) return null;
      const v4 = octets(segment);
      if (v4 === null) return null;
      groups.push((v4[0] ?? 0) * 256 + (v4[1] ?? 0), (v4[2] ?? 0) * 256 + (v4[3] ?? 0));
      continue;
    }
    const value = hexGroup(segment);
    if (value === null) return null;
    groups.push(value);
  }

  if (!compressed) {
    if (segments.length !== 8) return null;
    return groups;
  }
  const missing = 8 - groups.length;
  if (missing < 1) return null;
  const leftGroups = groups.slice(0, leftText.length);
  const rightGroups = groups.slice(leftText.length);
  return [...leftGroups, ...Array.from({ length: missing }, () => 0), ...rightGroups];
};

const classifyIPv4 = (o: readonly number[]): AddressClass => {
  const [a = 0, b = 0] = o;
  if (a === 0) return "unspecified"; // 0.0.0.0/8 "this network", including 0.0.0.0
  if (a === 10) return "private";
  if (a === 127) return "loopback";
  if (a === 169 && b === 254) return "link_local"; // includes the cloud metadata endpoint
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 198 && b === 18) return "private"; // 198.18.0.0/15 benchmarking
  if (a === 100 && b >= 64 && b <= 127) return "carrier_grade_nat"; // 100.64.0.0/10
  if (a >= 224 && a <= 239) return "multicast";
  // Reserved and documentation ranges are not fetchable destinations. Calling
  // them "unspecified" keeps the refusal honest without inventing a class.
  if (a >= 240) return "unspecified"; // reserved + 255.255.255.255 broadcast
  if (a === 192 && b === 0) return "unspecified"; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && b === 51) return "unspecified"; // TEST-NET-2
  if (a === 203 && b === 0) return "unspecified"; // TEST-NET-3
  return "public";
};

/** True when the low 32 bits carry an IPv4 literal (::ffff:, 64:ff9b::). */
const embeddedIPv4 = (g: readonly number[]): number[] | null => {
  const zeroHead = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  const mapped = zeroHead && g[5] === 0xffff;
  // Deprecated IPv4-compatible form, excluding `::` and `::1` handled by caller.
  const v4Compatible =
    zeroHead && g[5] === 0 && ((g[6] ?? 0) !== 0 || (g[7] ?? 0) > 1);
  const nat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0;
  if (!mapped && !v4Compatible && !nat64) return null;
  const hi = g[6] ?? 0;
  const lo = g[7] ?? 0;
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
};

const classifyIPv6 = (g: readonly number[]): AddressClass => {
  if (g.every((group) => group === 0)) return "unspecified"; // ::
  if (g[7] === 1 && g.slice(0, 7).every((group) => group === 0)) return "loopback"; // ::1
  // Decode first: `::ffff:127.0.0.1` is loopback, not "some public IPv6".
  const embedded = embeddedIPv4(g);
  if (embedded !== null) return classifyIPv4(embedded);
  const [a = 0] = g;
  if (a >= 0xfc00 && a <= 0xfdff) return "private"; // fc00::/7 unique-local
  if ((a & 0xffc0) === 0xfe80) return "link_local"; // fe80::/10
  if (a >= 0xff00) return "multicast"; // ff00::/8
  if (a === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return "unspecified"; // 100::/64 discard
  if (a === 0x2001 && g[1] === 0x0db8) return "unspecified"; // 2001:db8::/32 documentation
  // 2002::/16 (6to4) and 2001:db8:1::/48-style tunnelling embed an IPv4 in the
  // groups; refusing the whole prefix is honest where decoding is ambiguous.
  if (a === 0x2002) return "unspecified";
  return "public";
};

export const classifyAddress = (ip: string): AddressClass => {
  const trimmed = ip.trim();
  if (trimmed.length === 0) return "invalid";
  const v4 = octets(trimmed);
  if (v4 !== null) return classifyIPv4(v4);
  if (!trimmed.includes(":")) return "invalid";
  const groups = hextets(trimmed);
  if (groups === null) return "invalid";
  return classifyIPv6(groups);
};

const isIpLiteral = (host: string): boolean =>
  octets(host) !== null || (host.includes(":") && hextets(host) !== null);

const rejection = (
  kind: SsrfRejectionKind,
  message: string,
  hostname: string,
  extra?: { address?: string; addressClass?: AddressClass },
): SsrfRejection => ({
  kind,
  message,
  hostname,
  ...(extra?.address === undefined ? {} : { address: extra.address }),
  ...(extra?.addressClass === undefined ? {} : { addressClass: extra.addressClass }),
});

/** Validates a URL and returns the addresses the connection must be pinned to. */
export const assertUrlAllowed = async (
  rawUrl: string,
  opts: SsrfOptions = {},
): Promise<Result<SsrfCheckOk, SsrfRejection>> => {
  if (opts.allowPrivateNetworks === true && process.env.NODE_ENV === "production") {
    throw new Error("allowPrivateNetworks is test-only and is refused when NODE_ENV=production");
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return err(rejection("invalid_url", "url could not be parsed", ""));
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return err(
      rejection(
        "scheme_not_allowed",
        `scheme "${url.protocol.replace(":", "")}" is not fetched; only http and https are`,
        url.hostname,
      ),
    );
  }

  // Credentials belong in a header the caller sets deliberately, never in the
  // URL, where they leak into logs and get forwarded on redirects.
  if (url.username.length > 0 || url.password.length > 0) {
    return err(rejection("credentials_in_url", "url embeds credentials", url.hostname));
  }

  const hostText = url.hostname.replace(/\.$/, "").toLowerCase();
  if (hostText.length === 0) {
    return err(rejection("invalid_url", "url has no host", ""));
  }
  const scheme = url.protocol === "https:" ? "https" : "http";
  const port = url.port.length > 0 ? Number(url.port) : scheme === "https" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return err(rejection("invalid_url", "url has an unusable port", hostText));
  }
  // Test mode skips the *default* port policy because a local server listens on
  // an ephemeral port. Any other caller must declare its ports explicitly
  // through `allowedPorts`, so the relaxation is not a general bypass.
  if (opts.allowedPorts !== undefined) {
    if (!opts.allowedPorts.includes(port)) {
      return err(rejection("port_not_allowed", `port ${port} is outside the allowed set`, hostText));
    }
  } else if (opts.allowPrivateNetworks !== true && !DEFAULT_PORTS.includes(port)) {
    return err(rejection("port_not_allowed", `port ${port} is not 80 or 443`, hostText));
  }

  const permitted = opts.allowPrivateNetworks === true ? FETCHABLE_IN_TEST_MODE : FETCHABLE;
  const hostname = hostText.startsWith("[") ? hostText.slice(1, -1) : hostText;
  const connectHost = hostText;

  const vet = (addresses: readonly string[]): Result<string[], SsrfRejection> => {
    for (const address of addresses) {
      const cls = classifyAddress(address);
      if (!permitted.includes(cls)) {
        return err(
          rejection(
            "restricted_address",
            `${hostText} resolves to ${address} (${cls}), which is not a public destination`,
            hostText,
            { address, addressClass: cls },
          ),
        );
      }
    }
    return ok([...addresses]);
  };

  if (isIpLiteral(hostText)) {
    const literal = hostname;
    if (opts.allowPrivateNetworks !== true && opts.allowIpLiteralHost !== true) {
      return err(
        rejection(
          "ip_literal_host",
          `host ${literal} is an IP literal; only hostnames are fetched`,
          hostText,
          { address: literal },
        ),
      );
    }
    const checked = vet([literal]);
    if (!checked.ok) return checked;
    return ok({ url: url.toString(), hostname: connectHost, ips: checked.value, port, scheme });
  }

  // Single-label names are the shape of internal service discovery
  // (`http://redis/`, `http://metadata/`), which resolve through search
  // domains that a public hostname would never use.
  const allowlisted = opts.allowHostNames?.includes(hostText) === true;
  if (!hostText.includes(".") && !allowlisted && opts.allowPrivateNetworks !== true) {
    return err(
      rejection("internal_host_name", `host ${hostText} is an internal single-label name`, hostText),
    );
  }

  const resolver = opts.resolver ?? systemResolver;
  let addresses: string[];
  try {
    addresses = await resolver.lookup(hostText);
  } catch (cause) {
    return err(
      rejection(
        "no_addresses",
        `dns lookup for ${hostText} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        hostText,
      ),
    );
  }
  if (addresses.length === 0) {
    return err(rejection("no_addresses", `dns returned no addresses for ${hostText}`, hostText));
  }

  const checked = vet(addresses);
  if (!checked.ok) return checked;
  return ok({ url: url.toString(), hostname: connectHost, ips: checked.value, port, scheme });
};

export type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | Array<{ address: string; family: number }> | null,
  family?: number,
) => void;

/**
 * A `lookup` implementation answering from the vetted addresses only.
 *
 * It never consults DNS, and it refuses any host other than the one that was
 * checked, so neither a redirect nor a pooled agent can smuggle a second name
 * through the same pin. Params are `unknown` because Node's `LookupFunction`
 * union is wider than the single shape used here; the values are narrowed at the
 * top of the function body.
 */
export const makePinnedLookup = (
  expectedHostname: string,
  ips: readonly string[],
): ((hostname: string, options: unknown, callback: unknown) => void) => {
  const list = ips.filter((ip) => classifyAddress(ip) !== "invalid");
  const expected = expectedHostname.replace(/\.$/, "").toLowerCase();
  return (hostname, options, callback) => {
    const done = callback as LookupCallback;
    const fail = (message: string, code: string): void => {
      done(Object.assign(new Error(message), { code }) as NodeJS.ErrnoException, null);
    };
    const requested = String(hostname).replace(/\.$/, "").toLowerCase();
    if (requested !== expected) {
      fail(`pinned lookup refused an unexpected host: ${hostname}`, "EREFUSED");
      return;
    }
    if (list.length === 0) {
      fail("no pinned addresses available", "ENOTFOUND");
      return;
    }
    const wanted =
      typeof options === "number"
        ? options
        : typeof options === "object" && options !== null
          ? Number((options as { family?: unknown }).family ?? 0)
          : 0;
    const pick = (family: number): string | undefined =>
      list.find((ip) => (family === 4 ? octets(ip) !== null : ip.includes(":")));
    const chosen = (wanted === 4 || wanted === 6 ? pick(wanted) : undefined) ?? list[0];
    if (chosen === undefined) {
      fail("no pinned addresses available", "ENOTFOUND");
      return;
    }
    const all =
      typeof options === "object" && options !== null && (options as { all?: unknown }).all === true;
    if (all) {
      done(null, list.map((ip) => ({ address: ip, family: octets(ip) !== null ? 4 : 6 })));
      return;
    }
    done(null, chosen, octets(chosen) !== null ? 4 : 6);
  };
};
