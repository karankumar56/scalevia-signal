import { describe, expect, it } from "vitest";
import type { Result } from "@scalevia/shared";
import { isProbablyAsset, normalizeUrl, parseHttpUrl, type UrlRejection } from "./url";

const reasonOf = <T, E extends { reason: string }>(result: Result<T, E>): string => {
  if (result.ok) throw new Error("expected a rejection");
  return result.error.reason;
};

const value = (result: Result<string, UrlRejection>): string => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.value;
};

describe("parseHttpUrl", () => {
  it("rejects non-http schemes before anything fetches them", () => {
    expect(reasonOf(parseHttpUrl("javascript:alert(1)"))).toBe("non_http_scheme");
    expect(reasonOf(parseHttpUrl("ftp://files.example.com/report.pdf"))).toBe("non_http_scheme");
    expect(reasonOf(parseHttpUrl("data:text/html,<script>alert(1)</script>"))).toBe("non_http_scheme");
    expect(reasonOf(parseHttpUrl("file:///etc/passwd"))).toBe("non_http_scheme");
    expect(reasonOf(parseHttpUrl("http://"))).toBe("unparseable");
  });

  it("returns the parsed identity with the query untouched", () => {
    const parsed = parseHttpUrl("https://Example.com:443/Path?b=2&a=1#fragment");
    if (!parsed.ok) throw new Error("expected a parsed url");
    expect(parsed.value.hostname).toBe("example.com");
    expect(parsed.value.host).toBe("example.com");
    expect(parsed.value.port).toBeNull();
    expect(parsed.value.path).toBe("/Path?b=2&a=1");
    expect(parsed.value.href.includes("fragment")).toBe(false);
  });

  it("keeps a non-default port", () => {
    const parsed = parseHttpUrl("http://acme.example:8080/deep/page");
    if (!parsed.ok) throw new Error("expected a parsed url");
    expect(parsed.value.port).toBe("8080");
    expect(parsed.value.host).toBe("acme.example:8080");
  });

  it("refuses embedded credentials, dotless hosts and scheme-less text", () => {
    expect(reasonOf(parseHttpUrl("http://user:pass@acme.com/x"))).toBe("userinfo_present");
    expect(reasonOf(parseHttpUrl("http:///x"))).toBe("single_label_host");
    expect(reasonOf(parseHttpUrl("http://intranet/contact"))).toBe("single_label_host");
    expect(reasonOf(parseHttpUrl("acme.com/contact"))).toBe("unparseable");
    expect(reasonOf(parseHttpUrl(""))).toBe("empty");
  });

  it("refuses control characters rather than letting a URL parser delete them", () => {
    expect(reasonOf(parseHttpUrl("http://acme.com\n.evil.example/x"))).toBe("control_character");
    expect(reasonOf(parseHttpUrl("http://acme.com /redirect"))).toBe("whitespace");
  });
});

describe("normalizeUrl", () => {
  it("lowercases scheme and host, drops the fragment and the default port", () => {
    expect(value(normalizeUrl("HTTP://www.Example.com:80/Team/About/?utm=1#top"))).toBe(
      "http://www.example.com/Team/About/?utm=1",
    );
  });

  it("removes a trailing slash only for a bare root path", () => {
    expect(value(normalizeUrl("https://example.com/"))).toBe("https://example.com");
    expect(value(normalizeUrl("https://example.com/services/"))).toBe("https://example.com/services/");
    expect(value(normalizeUrl("https://example.com/?q=1"))).toBe("https://example.com/?q=1");
  });

  it("keeps a non-default port and the case-sensitive path", () => {
    expect(value(normalizeUrl("https://acme.example:8443/CaseMatters"))).toBe(
      "https://acme.example:8443/CaseMatters",
    );
  });

  it("punycodes IDN hosts and leaves valid escapes alone", () => {
    expect(value(normalizeUrl("https://münchen.de/über"))).toBe("https://xn--mnchen-3ya.de/%C3%BCber");
    expect(value(normalizeUrl("https://acme.com/a%20b/c%2Fd"))).toBe("https://acme.com/a%20b/c%2Fd");
  });

  it("is idempotent", () => {
    const once = value(normalizeUrl("HTTPS://ACME.com:443/Contact/?g=1#x"));
    expect(value(normalizeUrl(once))).toBe(once);
  });

  it("inherits the http(s) allowlist", () => {
    expect(reasonOf(normalizeUrl("javascript:void(0)"))).toBe("non_http_scheme");
    expect(reasonOf(normalizeUrl("   "))).toBe("empty");
  });
});

describe("isProbablyAsset", () => {
  it("recognises document, archive, script and image extensions", () => {
    expect(isProbablyAsset("/files/annual-report.pdf")).toBe(true);
    expect(isProbablyAsset("/deck.PDF")).toBe(true);
    expect(isProbablyAsset("/a/b/pricing.xlsx")).toBe(true);
    expect(isProbablyAsset("/doc/quote.doc")).toBe(true);
    expect(isProbablyAsset("/wp-content/uploads/2024/site.zip")).toBe(true);
    expect(isProbablyAsset("/assets/app.js")).toBe(true);
    expect(isProbablyAsset("/assets/main.css")).toBe(true);
    expect(isProbablyAsset("/images/hero.webp")).toBe(true);
    expect(isProbablyAsset("/download/setup.exe")).toBe(true);
  });

  it("does not read a query string or a version number as an extension", () => {
    expect(isProbablyAsset("/pricing")).toBe(false);
    expect(isProbablyAsset("/report?v=2.pdf")).toBe(false);
    expect(isProbablyAsset("/page.html")).toBe(false);
    expect(isProbablyAsset("/v1.2.3")).toBe(false);
    expect(isProbablyAsset("/")).toBe(false);
    expect(isProbablyAsset("")).toBe(false);
    expect(isProbablyAsset(".hidden")).toBe(false);
  });
});
