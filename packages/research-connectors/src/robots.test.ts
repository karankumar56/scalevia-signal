import { describe, expect, it } from "vitest";
import { fixedClock, type Clock } from "@scalevia/shared";
import { isPathAllowed, parseRobots, RobotsCache } from "./robots";

const UA = "ScaleViaSignalBot/0.1";

const allowed = (text: string, path: string, userAgent = UA): boolean =>
  isPathAllowed(parseRobots(text, userAgent), path);

describe("parseRobots", () => {
  it("blocks a disallowed directory and everything under it", () => {
    const directives = parseRobots("User-agent: *\nDisallow: /admin", UA);
    expect(directives.rules).toEqual([{ path: "/admin", allowed: false }]);
    expect(allowed("User-agent: *\nDisallow: /admin", "/admin/secret")).toBe(false);
    // Matching is prefix-based, so /administration is inside the blocked subtree.
    expect(allowed("User-agent: *\nDisallow: /admin", "/administration")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /admin", "/about")).toBe(true);
    // `$` is how a publisher says "exactly this".
    expect(allowed("User-agent: *\nDisallow: /admin$", "/administration")).toBe(true);
    expect(allowed("User-agent: *\nDisallow: /admin$", "/admin")).toBe(false);
  });

  it("applies the longest matching path", () => {
    const text = [
      "User-agent: *",
      "Disallow: /admin",
      "Allow: /admin/public-report",
      "Disallow: /admin/public-report/internal",
    ].join("\n");
    expect(allowed(text, "/admin/x")).toBe(false);
    expect(allowed(text, "/admin/public-report")).toBe(true);
    expect(allowed(text, "/admin/public-report/internal")).toBe(false);
  });

  it("treats an empty Disallow as allow-all", () => {
    expect(allowed("User-agent: *\nDisallow:", "/anything/at/all")).toBe(true);
    expect(parseRobots("User-agent: *\nDisallow:", UA).rules[0]?.allowed).toBe(true);
  });

  it("supports wildcards and an anchored $", () => {
    expect(allowed("User-agent: *\nDisallow: /*.php$", "/page.php")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /*.php$", "/page.php?v=1")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /*.php$", "/page.html")).toBe(true);
    expect(allowed("User-agent: *\nDisallow: /a/*/c", "/a/b/c")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /a/*/c", "/a/b/d")).toBe(true);
  });

  it("parses Crawl-delay, including decimals and multiple groups", () => {
    expect(parseRobots("User-agent: *\nCrawl-delay: 10", UA).crawlDelay).toBe(10);
    expect(parseRobots("User-agent: *\nCrawl-delay: 2.5", UA).crawlDelay).toBe(2.5);
    expect(parseRobots("User-agent: *\nCrawl-delay: soon", UA).crawlDelay).toBeNull();
    expect(
      parseRobots("User-agent: *\nCrawl-delay: 1\n\nUser-agent: scaleviasignalbot\nCrawl-delay: 7", UA)
        .crawlDelay,
    ).toBe(7);
  });

  it("collects sitemap lines", () => {
    const directives = parseRobots(
      "User-agent: *\nDisallow: /x\nSitemap: https://example.com/sitemap.xml\nSitemap: /sitemaps/news.xml",
      UA,
    );
    expect(directives.sitemaps).toEqual([
      "https://example.com/sitemap.xml",
      "/sitemaps/news.xml",
    ]);
  });

  it("prefers a specific user-agent group over the wildcard group", () => {
    const text = [
      "User-agent: *",
      "Disallow: /public-only",
      "",
      "User-agent: ScaleViaSignalBot/0.1",
      "Disallow: /bot-blocked",
    ].join("\n");
    expect(allowed(text, "/bot-blocked")).toBe(false);
    expect(allowed(text, "/public-only")).toBe(true);
    // A different crawler sees the opposite pair of rules.
    expect(allowed(text, "/bot-blocked", "OtherBot/1.0")).toBe(true);
    expect(allowed(text, "/public-only", "OtherBot/1.0")).toBe(false);
  });

  it("ignores comments, blank lines and unknown fields", () => {
    const text = "# tell no one\n\nUser-agent: * # every crawler\nDisallow: /x # hidden\nFoo: bar\n";
    expect(parseRobots(text, UA).rules).toEqual([{ path: "/x", allowed: false }]);
  });

  it("tolerates CRLF and a leading BOM", () => {
    expect(allowed("﻿User-agent: *\r\nDisallow: /private\r\n", "/private")).toBe(false);
  });

  it("blocks a percent-encoded bypass of a disallowed path", () => {
    expect(allowed("User-agent: *\nDisallow: /admin", "/ad%6din/secret")).toBe(false);
  });

  it("resolves a contradictory equal-length pair towards not fetching", () => {
    expect(allowed("User-agent: *\nAllow: /x\nDisallow: /x", "/x")).toBe(false);
  });
});

describe("RobotsCache", () => {
  const fetchCounting = (status: number, text: string | null) => {
    let calls = 0;
    return {
      calls: () => calls,
      fetch: async () => {
        calls += 1;
        return { ok: true as const, value: { status, text } };
      },
    };
  };

  const clockAt = (iso: string): Clock & { advance(ms: number): void } => {
    let at = new Date(iso).getTime();
    const clock: Clock & { advance(ms: number): void } = {
      now: () => new Date(at),
      nowIso: () => new Date(at).toISOString(),
      advance: (ms: number) => {
        at += ms;
      },
    };
    return clock;
  };

  it("caches per host for the TTL and refetches after it", async () => {
    const counter = fetchCounting(200, "User-agent: *\nDisallow: /admin");
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    const cache = new RobotsCache({
      userAgent: UA,
      ttlMs: 60_000,
      fetchRobots: counter.fetch,
      clock,
    });
    const first = await cache.lookup("https://example.com", new AbortController().signal);
    expect(first.ok).toBe(true);
    clock.advance(30_000);
    await cache.lookup("https://example.com", new AbortController().signal);
    expect(counter.calls()).toBe(1);

    // A second host is a separate cache entry.
    await cache.lookup("https://other.example", new AbortController().signal);
    expect(counter.calls()).toBe(2);

    clock.advance(45_000);
    await cache.lookup("https://example.com", new AbortController().signal);
    expect(counter.calls()).toBe(3);
  });

  it("treats a missing file as no directives", async () => {
    const counter = fetchCounting(404, null);
    const cache = new RobotsCache({
      userAgent: UA,
      ttlMs: 60_000,
      fetchRobots: counter.fetch,
      clock: fixedClock("2026-12-25T10:00:00.000Z"),
    });
    const lookup = await cache.lookup("https://example.com", new AbortController().signal);
    expect(lookup.ok).toBe(true);
    if (!lookup.ok) return;
    expect(lookup.value.availability).toBe("absent");
    expect(isPathAllowed(lookup.value.directives, "/anything")).toBe(true);
  });

  it("treats an unreadable file as no directives but records the gap", async () => {
    const cache = new RobotsCache({
      userAgent: UA,
      ttlMs: 60_000,
      fetchRobots: async () => ({ ok: true, value: { status: 0, text: null } }),
      clock: fixedClock("2026-12-25T10:00:00.000Z"),
    });
    const lookup = await cache.lookup("https://example.com", new AbortController().signal);
    expect(lookup.ok).toBe(true);
    if (!lookup.ok) return;
    expect(lookup.value.availability).toBe("unreadable");
    expect(lookup.value.note).toContain("could not be read");
  });

  it("refuses a host whose robots.txt is itself access controlled", async () => {
    const cache = new RobotsCache({
      userAgent: UA,
      ttlMs: 60_000,
      fetchRobots: async () => ({ ok: true, value: { status: 403, text: null } }),
      clock: fixedClock("2026-12-25T10:00:00.000Z"),
    });
    const lookup = await cache.lookup("https://gated.example", new AbortController().signal);
    expect(lookup.ok).toBe(true);
    if (!lookup.ok) return;
    expect(lookup.value.availability).toBe("access_denied");
    expect(isPathAllowed(lookup.value.directives, "/public")).toBe(false);
  });
});
