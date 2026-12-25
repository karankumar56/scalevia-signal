import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SafeFetcher } from "./fetcher";
import { scriptedResolver, startTestServer, type TestServer } from "./testing";

let server: TestServer;
const huge = { writes: 0, completed: false, closed: false };

const waitFor = async (predicate: () => boolean, limitMs = 2000): Promise<boolean> => {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return predicate();
};

const send = (res: ServerResponse, status: number, type: string, body: string | Buffer): void => {
  res.writeHead(status, { "content-type": type, "content-length": String(Buffer.byteLength(body)) });
  res.end(body);
};

beforeAll(async () => {
  server = await startTestServer((req: IncomingMessage, res: ServerResponse) => {
    const path = req.url ?? "";
    if (path === "/robots.txt") {
      send(res, 404, "text/plain", "nope");
      return;
    }
    if (path === "/ok") {
      send(res, 200, "text/html; charset=utf-8", "<html><body><h1>Acme</h1></body></html>");
      return;
    }
    if (path === "/echo-agent") {
      send(res, 200, "text/html", `<html><body>${String(req.headers["user-agent"] ?? "")}</body></html>`);
      return;
    }
    if (path === "/huge") {
      res.writeHead(200, { "content-type": "text/html", "transfer-encoding": "chunked" });
      let chunks = 0;
      const timer = setInterval(() => {
        if (res.destroyed || res.writableEnded) {
          clearInterval(timer);
          return;
        }
        chunks += 1;
        huge.writes = chunks;
        res.write("<p>".padEnd(2048, "x") + "</p>");
        if (chunks >= 40) {
          clearInterval(timer);
          huge.completed = true;
          res.end();
        }
      }, 2);
      res.on("close", () => {
        clearInterval(timer);
        huge.closed = true;
      });
      return;
    }
    if (path === "/slow") {
      const timer = setTimeout(() => send(res, 200, "text/html", "<html>late</html>"), 900);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    if (path === "/reset") {
      res.writeHead(200, { "content-type": "text/html", "content-length": "5000" });
      res.write("<html><body>partial");
      res.socket?.destroy();
      return;
    }
    if (path === "/to-metadata") {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
      return;
    }
    if (path === "/to-tenant") {
      res.writeHead(302, { location: "http://10.0.0.8/admin" });
      res.end();
      return;
    }
    if (path === "/gated") {
      send(res, 401, "text/html", "<html>login required</html>");
      return;
    }
    if (path === "/paywalled") {
      send(res, 402, "text/html", "<html>subscribe</html>");
      return;
    }
    if (path === "/rate-limited") {
      res.writeHead(429, { "content-type": "text/plain", "retry-after": "3" });
      res.end("slow down");
      return;
    }
    if (path === "/pdf") {
      send(res, 200, "application/pdf", "%PDF-1.4");
      return;
    }
    if (path === "/exe") {
      send(res, 200, "application/octet-stream", "MZ\u0090\u0000");
      return;
    }
    if (path === "/self-redirect") {
      res.writeHead(302, { location: "/ok" });
      res.end();
      return;
    }
    if (path === "/strip-credentials") {
      res.writeHead(302, { location: `http://localhost:${server.port}/echo-auth` });
      res.end();
      return;
    }
    if (path === "/echo-auth") {
      send(res, 200, "text/html", `<html>${String(req.headers.authorization ?? "none")}</html>`);
      return;
    }
    if (path === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
      return;
    }
    if (path === "/gzip") {
      const body = gzipSync(Buffer.from("<html><body>compressed page</body></html>"));
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.end(body);
      return;
    }
    send(res, 404, "text/plain", "not found");
  });
});

afterAll(async () => {
  await server?.close();
});

/** Every test uses the documented test-only escape so a local server is reachable. */
const testFetcher = (options = {}) =>
  new SafeFetcher({ allowPrivateNetworks: true, minDelayMs: 0, ...options });

describe("SafeFetcher defaults", () => {
  it("refuses loopback unless the test-only flag is set", async () => {
    const strict = new SafeFetcher({ minDelayMs: 0 });
    const result = await strict.get(server.url("/ok"), new AbortController().signal);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("rejected_by_policy");
      expect(result.error.retryable).toBe(false);
    }
  });

  it("throws if the test-only flag is used with NODE_ENV=production", () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(() => new SafeFetcher({ allowPrivateNetworks: true })).toThrow(/test-only/);
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });

  it("refuses non-http schemes and credential-bearing urls", async () => {
    const fetcher = testFetcher();
    const signal = new AbortController().signal;
    await expect(fetcher.get("javascript:alert(1)", signal)).resolves.toMatchObject({
      ok: false,
      error: { kind: "rejected_by_policy" },
    });
    await expect(fetcher.get(`http://user:pass@127.0.0.1:${server.port}/ok`, signal)).resolves.toMatchObject({
      error: { kind: "rejected_by_policy", message: expect.stringContaining("credentials") },
    });
  });

  it("sends an honest user agent that identifies the product", async () => {
    const result = await testFetcher().get(server.url("/echo-agent"), new AbortController().signal);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.body.toString()).toContain("ScaleViaSignalBot");
  });
});

describe("SafeFetcher bodies", () => {
  it("fetches a page and reports bytes, timing and the robots finding", async () => {
    const result = await testFetcher().get(server.url("/ok"), new AbortController().signal);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe(200);
    expect(result.value.contentType).toBe("text/html");
    expect(result.value.body.toString()).toContain("Acme");
    expect(result.value.bytes).toBe(result.value.body.length);
    expect(result.value.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(result.value.finalUrl).toBe(server.url("/ok"));
    expect(result.value.robots?.availability).toBe("absent");
  });

  it("decompresses a gzip body", async () => {
    const result = await testFetcher().get(server.url("/gzip"), new AbortController().signal);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.body.toString()).toContain("compressed page");
  });

  it("aborts an oversized response instead of buffering it", async () => {
    huge.writes = 0;
    huge.completed = false;
    huge.closed = false;
    const result = await testFetcher({ maxBytes: 4096 }).get(
      server.url("/huge"),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("oversized_response");
      expect(result.error.retryable).toBe(false);
      expect(result.error.message).toMatch(/4096/);
    }
    // The hangup reaches the server, which stops far short of the 40 chunks: the
    // body was cut off while streaming rather than read into memory.
    expect(await waitFor(() => huge.closed)).toBe(true);
    expect(huge.completed).toBe(false);
    expect(huge.writes).toBeLessThan(40);
  });

  it("maps a timeout to a retryable failure", async () => {
    const result = await testFetcher({ timeoutMs: 150 }).get(
      server.url("/slow"),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("timeout");
      expect(result.error.retryable).toBe(true);
    }
  });

  it("maps a mid-body connection reset to a retryable failure", async () => {
    const result = await testFetcher().get(server.url("/reset"), new AbortController().signal);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.retryable).toBe(true);
      expect(["unreachable", "provider_error"]).toContain(result.error.kind);
    }
  });

  it("reports cancellation without contacting the host", async () => {
    const controller = new AbortController();
    controller.abort();
    const before = server.paths().length;
    const result = await testFetcher().get(server.url("/ok"), controller.signal);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("cancelled");
    expect(server.paths().length).toBe(before);
  });
});

describe("SafeFetcher access control responses", () => {
  it.each([
    ["/gated", 401],
    ["/paywalled", 402],
  ])("turns HTTP %s into rejected_by_policy and never retries without credentials", async (path) => {
    const before = server.paths().filter((entry) => entry === path).length;
    const result = await testFetcher().get(server.url(path), new AbortController().signal);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("rejected_by_policy");
      expect(result.error.retryable).toBe(false);
    }
    expect(server.paths().filter((entry) => entry === path).length).toBe(before + 1);
  });

  it("honours Retry-After on a 429", async () => {
    const result = await testFetcher().get(
      server.url("/rate-limited"),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("rate_limited");
      expect(result.error.retryable).toBe(true);
      expect(result.error.retryAfterMs).toBe(3000);
    }
  });

  it("refuses a content type outside the allowlist", async () => {
    const result = await testFetcher().get(server.url("/pdf"), new AbortController().signal);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("rejected_by_policy");
  });
});

describe("SafeFetcher redirect handling", () => {
  it("follows a same-host redirect and counts the hop", async () => {
    const result = await testFetcher().get(
      server.url("/self-redirect"),
      new AbortController().signal,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe(200);
      expect(result.value.hops).toBe(1);
      expect(result.value.finalUrl).toBe(server.url("/ok"));
    }
  });

  it("blocks a hop that turns out to be a link-local metadata address", async () => {
    const result = await testFetcher().get(
      server.url("/to-metadata"),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("rejected_by_policy");
      expect(result.error.message).toContain("169.254.169.254");
    }
    // The first hop was fine; only the private target is refused.
    expect(server.paths()).toContain("/to-metadata");
  });

  it("blocks a hop into a private RFC1918 range even in test mode", async () => {
    const result = await testFetcher().get(server.url("/to-tenant"), new AbortController().signal);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("10.0.0.8");
  });

  it("drops authorization when a redirect crosses to another host", async () => {
    const result = await testFetcher().get(
      server.url("/strip-credentials"),
      new AbortController().signal,
      { headers: { authorization: "Bearer secret-token" } },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.body.toString()).toContain("none");
    const echo = server.requests().find((entry) => entry.path === "/echo-auth");
    expect(echo?.headers.authorization).toBeUndefined();
  });

  it("stops on a redirect loop", async () => {
    const result = await testFetcher({ maxRedirects: 2 }).get(
      server.url("/loop"),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(["provider_error", "rejected_by_policy"]).toContain(result.error.kind);
  });
});

describe("SafeFetcher dns pinning", () => {
  it("pins the vetted address so a record that flips mid-request cannot move the socket", async () => {
    // Answer 1 vets the robots.txt origin, answer 2 vets the page origin. Answer 3
    // is what a short-TTL record would yield if the connection re-resolved.
    const resolver = scriptedResolver([["127.0.0.1"], ["127.0.0.1"], ["169.254.169.254"]]);
    const fetcher = testFetcher({ resolver });
    const result = await fetcher.get(
      `http://rebind.example:${server.port}/ok`,
      new AbortController().signal,
    );
    expect(result.ok ? "ok" : `${result.error.kind}: ${result.error.message}`).toBe("ok");
    // The body came from the loopback server, i.e. from the address that was checked.
    if (result.ok) expect(result.value.body.toString()).toContain("Acme");
    expect(resolver.calls()).toBe(2);
    const hosted = server
      .requests()
      .filter((entry) => String(entry.headers.host ?? "").startsWith("rebind.example:"));
    expect(hosted.map((entry) => entry.path)).toEqual(["/robots.txt", "/ok"]);
  });

  it("refuses the request outright when the record is private from the start", async () => {
    const resolver = scriptedResolver([["169.254.169.254"]]);
    const seenBefore = server.requests().length;
    const result = await testFetcher({ resolver }).get(
      `http://rebind.example:${server.port}/ok`,
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("not a public destination");
    // Nothing reached the server under that hostname, not even the robots probe.
    expect(
      server
        .requests()
        .slice(seenBefore)
        .some((entry) => entry.headers.host?.includes("rebind.example")),
    ).toBe(false);
    expect(resolver.calls()).toBe(1);
  });
});

describe("SafeFetcher robots enforcement", () => {
  it("never issues a request that robots.txt disallows", async () => {
    const gated = await startTestServer((req, res) => {
      if (req.url === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("User-agent: *\nDisallow: /admin\nCrawl-delay: 0\n");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>public</html>");
    });
    try {
      const fetcher = new SafeFetcher({ allowPrivateNetworks: true, minDelayMs: 0 });
      const blocked = await fetcher.get(gated.url("/admin/secret"), new AbortController().signal);
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.error.kind).toBe("rejected_by_policy");
        expect(blocked.error.message).toContain("disallows /admin/secret");
      }
      expect(gated.paths()).toEqual(["/robots.txt"]);

      const permitted = await fetcher.get(gated.url("/about"), new AbortController().signal);
      expect(permitted.ok).toBe(true);
      if (permitted.ok) expect(permitted.value.robots?.availability).toBe("declared");
      // The directives were read once and cached for the second call.
      expect(gated.paths().filter((path) => path === "/robots.txt")).toHaveLength(1);
    } finally {
      await gated.close();
    }
  });

  it("does not treat a 401 on the page as a licence to fetch it another way", async () => {
    const gated = await startTestServer((req, res) => {
      if (req.url === "/robots.txt") {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("forbidden");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>should not be reached</html>");
    });
    try {
      const result = await testFetcher().get(gated.url("/public/page"), new AbortController().signal);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("rejected_by_policy");
      // The gated robots file stopped the host; the page was never requested.
      expect(gated.paths()).toEqual(["/robots.txt"]);
    } finally {
      await gated.close();
    }
  });
});
