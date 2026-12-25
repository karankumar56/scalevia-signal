import { describe, expect, it } from "vitest";
import { assertUrlAllowed, classifyAddress, makePinnedLookup } from "./ssrf";
import { scriptedResolver } from "./testing";

describe("classifyAddress", () => {
  it.each([
    ["10.0.0.1", "private"],
    ["172.16.5.5", "private"],
    ["192.168.1.1", "private"],
    ["127.0.0.1", "loopback"],
    ["169.254.169.254", "link_local"],
    ["100.64.0.0", "carrier_grade_nat"],
    ["100.127.255.255", "carrier_grade_nat"],
    ["224.0.0.1", "multicast"],
    ["0.0.0.0", "unspecified"],
    ["8.8.8.8", "public"],
    ["93.184.216.34", "public"],
    ["::1", "loopback"],
    ["fe80::1", "link_local"],
    ["fc00::1", "private"],
    ["fd12:3456::78", "private"],
    ["ff02::1", "multicast"],
    ["2001:4860:4860::8888", "public"],
    ["2606:4700::6810:84aa", "public"],
    // IPv4 written inside IPv6 forms, including the metadata address.
    ["::ffff:127.0.0.1", "loopback"],
    ["::ffff:169.254.169.254", "link_local"],
    ["::ffff:8.8.8.8", "public"],
    ["64:ff9b::10.0.0.1", "private"],
    // Smuggling forms that a naive string filter would wave through.
    ["10.0.0.01", "invalid"],
    ["010.0.0.1", "invalid"],
    ["256.1.1.1", "invalid"],
    ["not-an-ip", "invalid"],
    ["", "invalid"],
    ["gg::1", "invalid"],
    ["1.2.3.4.5", "invalid"],
    ["fe80::1%eth0", "link_local"],
  ])("classifies %s as %s", (input, expected) => {
    expect(classifyAddress(input)).toBe(expected);
  });
});

describe("assertUrlAllowed", () => {
  const publicResolver = scriptedResolver([["93.184.216.34"]]);

  it("accepts a public https host and reports the addresses to pin", async () => {
    const result = await assertUrlAllowed("https://example.com/about", {
      resolver: publicResolver,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.hostname).toBe("example.com");
      expect(result.value.ips).toEqual(["93.184.216.34"]);
      expect(result.value.scheme).toBe("https");
    }
  });

  it.each([
    "javascript:alert(1)",
    "ftp://example.com/file",
    "file:///etc/passwd",
    "data:text/html,<script>1</script>",
    "gopher://example.com:70/",
  ])("refuses the non-http(s) scheme in %s", async (url) => {
    const result = await assertUrlAllowed(url, { resolver: publicResolver });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("scheme_not_allowed");
  });

  it("refuses credentials embedded in the url", async () => {
    const result = await assertUrlAllowed("http://admin:hunter2@example.com/x", {
      resolver: publicResolver,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("credentials_in_url");
  });

  it.each([
    ["10.0.0.1", "private"],
    ["127.0.0.1", "loopback"],
    ["169.254.169.254", "link_local"],
    ["100.64.0.0", "carrier_grade_nat"],
    ["192.168.1.1", "private"],
    ["::1", "loopback"],
    ["fe80::1", "link_local"],
    ["fc00::1", "private"],
  ])("refuses a host that resolves to %s", async (address, cls) => {
    const result = await assertUrlAllowed("https://partner.example/q", {
      resolver: scriptedResolver([[address]]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("restricted_address");
      expect(result.error.addressClass).toBe(cls);
    }
  });

  it("refuses when any address in a multi-answer record is private", async () => {
    const result = await assertUrlAllowed("https://example.com/", {
      resolver: scriptedResolver([["93.184.216.34", "10.1.2.3"]]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.address).toBe("10.1.2.3");
  });

  it("refuses an IP-literal host unless explicitly allowed", async () => {
    const blocked = await assertUrlAllowed("http://93.184.216.34/x", { resolver: publicResolver });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe("ip_literal_host");

    const allowed = await assertUrlAllowed("http://93.184.216.34/x", {
      resolver: publicResolver,
      allowIpLiteralHost: true,
    });
    expect(allowed.ok).toBe(true);

    // Allowing the literal form never allows a non-public address.
    const loopbackLiteral = await assertUrlAllowed("http://127.0.0.1/x", {
      resolver: publicResolver,
      allowIpLiteralHost: true,
    });
    expect(loopbackLiteral.ok).toBe(false);
    if (!loopbackLiteral.ok) expect(loopbackLiteral.error.kind).toBe("restricted_address");
  });

  it("refuses single-label internal service names", async () => {
    const result = await assertUrlAllowed("http://metadata/latest/meta-data", {
      resolver: publicResolver,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("internal_host_name");
  });

  it("refuses ports outside the default policy", async () => {
    const result = await assertUrlAllowed("http://redis.example:6379/", {
      resolver: publicResolver,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("port_not_allowed");
  });

  it("refuses when dns yields nothing", async () => {
    const result = await assertUrlAllowed("https://gone.example/", {
      resolver: scriptedResolver([[]]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("no_addresses");
  });

  it("throws when the test-only escape is used under NODE_ENV=production", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(
        assertUrlAllowed("http://127.0.0.1:8787/", { allowPrivateNetworks: true }),
      ).rejects.toThrow(/test-only/);
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });

  it("permits loopback in test mode but still blocks the metadata address", async () => {
    const okLoopback = await assertUrlAllowed("http://localhost/x", {
      resolver: scriptedResolver([["127.0.0.1"]]),
      allowPrivateNetworks: true,
    });
    expect(okLoopback.ok).toBe(true);

    const metadata = await assertUrlAllowed("http://169.254.169.254/latest/meta-data/", {
      resolver: scriptedResolver([["169.254.169.254"]]),
      allowPrivateNetworks: true,
    });
    expect(metadata.ok).toBe(false);
  });
});

describe("makePinnedLookup", () => {
  type Answers = {
    address?: string;
    family?: number;
    list?: { address: string; family: number }[];
  };

  const ask = (
    lookup: ReturnType<typeof makePinnedLookup>,
    hostname: string,
    options: unknown,
  ): Promise<Answers> =>
    new Promise((resolve, reject) => {
      lookup(hostname, options, (error: unknown, address: unknown, family?: number) => {
        if (error !== null && error !== undefined) reject(error);
        else if (typeof address === "string") {
          resolve(family === undefined ? { address } : { address, family });
        } else if (Array.isArray(address)) {
          resolve({ list: address as NonNullable<Answers["list"]> });
        } else {
          resolve({ list: [] });
        }
      });
    });

  it("answers from the vetted address and never consults DNS again", async () => {
    const resolver = scriptedResolver([["93.184.216.34", "169.254.169.254"]]);
    const checked = await assertUrlAllowed("https://example.com/", { resolver });
    // The second answer is private, so the check itself must fail.
    expect(checked.ok).toBe(false);

    const single = scriptedResolver([["93.184.216.34", "8.8.8.8"]]);
    const allowed = await assertUrlAllowed("https://example.com/", { resolver: single });
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) return;

    const lookup = makePinnedLookup(allowed.value.hostname, allowed.value.ips);
    const first = await ask(lookup, "example.com", { family: 0 });
    const second = await ask(lookup, "example.com", { family: 0 });
    expect(first.address).toBe("93.184.216.34");
    expect(second.address).toBe("93.184.216.34");
    // One resolution total: the rebinding window between check and connect is gone.
    expect(single.calls()).toBe(1);
  });

  it("refuses a hostname it did not vet", async () => {
    const lookup = makePinnedLookup("example.com", ["93.184.216.34"]);
    await expect(ask(lookup, "evil.example.com", { family: 0 })).rejects.toThrow(/refused/);
  });

  it("honours the requested family and all=true", async () => {
    const lookup = makePinnedLookup("example.com", ["93.184.216.34", "2606:4700::1"]);
    const v6 = await ask(lookup, "example.com", { family: 6 });
    expect(v6.address).toBe("2606:4700::1");
    const all = await ask(lookup, "example.com", { all: true });
    expect(all.list?.map((entry) => entry.family)).toEqual([4, 6]);
  });
});
