import { describe, expect, it, vi } from "vitest";
import { resolveRequestId, requestIdMiddleware, type MutableRequest } from "./request-context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("request identity", () => {
  it("keeps a caller-supplied id", () => {
    expect(resolveRequestId("web-campaign-42")).toEqual({
      requestId: "web-campaign-42",
      source: "client",
    });
  });

  it("mints a UUID when there is nothing to keep", () => {
    for (const incoming of [undefined, "", "   "]) {
      const identity = resolveRequestId(incoming);
      expect(identity.source).toBe("generated");
      expect(identity.requestId).toMatch(UUID);
    }
  });

  it("refuses a value that could split a response or forge a log line", () => {
    // A client cannot put CRLF in a header value — the parser reads it as the next line, which
    // app.http.test.ts checks over a socket. This rule is the backstop for whatever a proxy hands through.
    for (const incoming of [
      "abc\r\nSet-Cookie: session=stolen",
      "abc def",
      "aébc",
      "abc<x>",
      "x".repeat(65),
    ]) {
      expect(resolveRequestId(incoming).source).toBe("generated");
    }
  });

  it("treats a repeated header as no header, because two ids cannot both be right", () => {
    expect(resolveRequestId(["a-first", "b-second"]).source).toBe("generated");
  });
});

describe("request id middleware", () => {
  it("attaches the id to the request and the response before routing", () => {
    const req: MutableRequest = { headers: { "x-request-id": "trace-1" } };
    const setHeader = vi.fn<(name: string, value: string) => unknown>();
    const next = vi.fn<() => void>();

    requestIdMiddleware("x-request-id")(req, { setHeader }, next);

    expect(req.requestId).toBe("trace-1");
    expect(setHeader).toHaveBeenCalledWith("x-request-id", "trace-1");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("reads the lower-cased header Express reports but writes the configured spelling back", () => {
    const req: MutableRequest = { headers: { "x-trace-id": "trace-2" } };
    const setHeader = vi.fn<(name: string, value: string) => unknown>();

    requestIdMiddleware("X-Trace-Id")(req, { setHeader }, () => {});

    expect(setHeader).toHaveBeenCalledWith("X-Trace-Id", "trace-2");
  });

  it("still answers when the request has no headers at all", () => {
    const req: MutableRequest = {};
    const setHeader = vi.fn<(name: string, value: string) => unknown>();

    requestIdMiddleware("x-request-id")(req, { setHeader }, () => {});

    expect(String(req.requestId)).toMatch(UUID);
  });
});
