import { err, ok, systemClock, type Clock, type Result } from "@scalevia/shared";
import { Buffer } from "node:buffer";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { failure, type ConnectorFailure, type ConnectorFailureKind } from "./interface";
import { RobotsCache, isPathAllowed, type RobotsLookup } from "./robots";
import { assertUrlAllowed, makePinnedLookup, type DnsResolver, type SsrfCheckOk, type SsrfOptions, type SsrfRejection } from "./ssrf";

/**
 * The only place in this package that touches the network, and therefore the only
 * place where the SSRF and robots rules can be trusted to have run. Global
 * `fetch` is deliberately not used: it resolves DNS itself, so it cannot be
 * pinned, and it buffers responses before you can cap them.
 *
 * Per request: URL/scheme/port → DNS + address class → robots → per-host
 * politeness delay → connect to the *pinned* address → content-type from headers →
 * streamed body with a byte cap. A redirect restarts that whole sequence at the
 * new hop, and drops credentials when the hop changes host.
 */

/** Identifies the product honestly. Operators override with their own info page. */
export const DEFAULT_USER_AGENT =
  "ScaleViaSignalBot/0.1 (+https://scalevia.ai/bot; contact: data@scalevia.ai)";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 3 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_MIN_DELAY_MS = 1_000;
const DEFAULT_ROBOTS_TTL_MS = 30 * 60 * 1_000;
const ROBOTS_MAX_BYTES = 256 * 1024;
const DEFAULT_ALLOWED_CONTENT_TYPES: readonly string[] = [
  "text/html",
  "application/xhtml+xml",
  "text/plain",
];

/**
 * Refused before the allowlist is consulted, so widening `allowedContentTypes`
 * cannot accidentally turn the crawler into a binary downloader
 * (docs/security.md, "Malicious documents").
 */
const REFUSED_CONTENT_TYPES: readonly string[] = [
  "application/zip",
  "application/x-7z-compressed",
  "application/x-rar-compressed",
  "application/x-tar",
  "application/gzip",
  "application/x-executable",
  "application/x-msdownload",
  "application/x-sharedlib",
  "application/vnd.microsoft.portable-executable",
  "application/x-debian-package",
  "application/java-archive",
  "application/x-shockwave-flash",
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
];

/** Headers that must never travel to a host the caller did not authorise. */
const CREDENTIAL_HEADERS: readonly string[] = ["authorization", "cookie", "proxy-authorization"];

const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];

export interface SafeFetcherOptions {
  timeoutMs?: number;
  maxBytes?: number;
  allowedContentTypes?: readonly string[];
  maxRedirects?: number;
  userAgent?: string;
  /** Minimum interval between requests to the same host. */
  minDelayMs?: number;
  /** Per-host override of `minDelayMs`. */
  minDelayByHost?: Readonly<Record<string, number>>;
  robotsTtlMs?: number;
  /** Injectable DNS, so the guard is testable without a network. */
  resolver?: DnsResolver;
  allowedPorts?: readonly number[];
  clock?: Clock;
  /** Headers attached to every request, e.g. one origin's API key. */
  headers?: Readonly<Record<string, string>>;
  /**
   * TEST ONLY: permits loopback so a vitest `node:http` server on 127.0.0.1 can
   * be reached, plus IP-literal hosts and ephemeral ports. Private, link-local
   * (169.254.169.254) and carrier-NAT addresses stay blocked, so tests exercise
   * the same guard production uses. Throws at construction when
   * `NODE_ENV === "production"`.
   */
  allowPrivateNetworks?: true;
}

export interface FetchOutcome {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  finalUrl: string;
  /** Body bytes actually kept; never more than `maxBytes`. */
  bytes: number;
  elapsedMs: number;
  contentType: string | null;
  /** Redirect hops followed to get here. */
  hops: number;
  /** The directives that permitted this URL, so the crawl log can prove robots ran. */
  robots: RobotsLookup | null;
}

export interface GetOptions {
  /** Extra headers. Credential headers are dropped on a cross-host redirect. */
  headers?: Readonly<Record<string, string>>;
  method?: "GET" | "HEAD";
}

interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  bytes: number;
}

const mediaType = (value: string | null): string | null =>
  value === null ? null : (value.split(";", 1)[0] ?? "").trim().toLowerCase();

const contentTypeAllowed = (allowed: readonly string[], type: string | null): boolean => {
  if (type === null) return false;
  return allowed.some((entry) => {
    const needle = entry.toLowerCase();
    return needle.endsWith("/*") ? type.startsWith(needle.slice(0, -1)) : type === needle;
  });
};

/** `Retry-After` measured in seconds, or as an HTTP date. */
const parseRetryAfter = (header: string | undefined, nowMs: number): number | undefined => {
  if (header === undefined) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - nowMs);
};

const decoderFor = (encoding: string | null): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null => {
  if (encoding === null || encoding === "identity") return null;
  if (encoding === "gzip" || encoding === "x-gzip") return zlib.createGunzip();
  if (encoding === "deflate") return zlib.createInflate();
  if (encoding === "br") return zlib.createBrotliDecompress();
  return null;
};

const sleep = (ms: number, signal: AbortSignal): Promise<Result<void, ConnectorFailure>> => {
  if (signal.aborted) {
    return Promise.resolve(err(failure("cancelled", "politeness delay interrupted before it started")));
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(ok(undefined));
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(err(failure("cancelled", `politeness delay interrupted after ${ms}ms`)));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
};

export class SafeFetcher {
  readonly #userAgent: string;
  readonly #timeoutMs: number;
  readonly #maxBytes: number;
  readonly #maxRedirects: number;
  readonly #allowedContentTypes: readonly string[];
  readonly #minDelayMs: number;
  readonly #minDelayByHost: Readonly<Record<string, number>>;
  readonly #resolver: DnsResolver | undefined;
  readonly #allowedPorts: readonly number[] | undefined;
  readonly #testMode: boolean;
  readonly #defaultHeaders: Record<string, string>;
  readonly #clock: Clock;
  readonly #robots: RobotsCache;
  readonly #lastRequestAt = new Map<string, number>();

  constructor(options: SafeFetcherOptions = {}) {
    if (options.allowPrivateNetworks === true && process.env.NODE_ENV === "production") {
      throw new Error("allowPrivateNetworks is test-only and is refused when NODE_ENV=production");
    }
    this.#clock = options.clock ?? systemClock;
    this.#userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.#maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    this.#allowedContentTypes = options.allowedContentTypes ?? DEFAULT_ALLOWED_CONTENT_TYPES;
    this.#minDelayMs = options.minDelayMs ?? DEFAULT_MIN_DELAY_MS;
    this.#minDelayByHost = options.minDelayByHost ?? {};
    this.#resolver = options.resolver;
    this.#allowedPorts = options.allowedPorts;
    this.#testMode = options.allowPrivateNetworks === true;
    this.#defaultHeaders = { ...(options.headers ?? {}) };
    this.#robots = new RobotsCache({
      userAgent: this.#userAgent,
      ttlMs: options.robotsTtlMs ?? DEFAULT_ROBOTS_TTL_MS,
      clock: this.#clock,
      fetchRobots: (origin, signal) => this.#readRobots(origin, signal),
    });
  }

  /** Directives actually read for an origin; `null` url means "not fetched yet". */
  robotsFor(origin: string, signal: AbortSignal): Promise<Result<RobotsLookup, ConnectorFailure>> {
    return this.#robots.lookup(origin, signal);
  }

  invalidateRobots(origin?: string): void {
    this.#robots.invalidate(origin);
  }

  async get(
    url: string,
    signal: AbortSignal,
    options: GetOptions = {},
  ): Promise<Result<FetchOutcome, ConnectorFailure>> {
    const started = this.#clock.now().getTime();
    const method = options.method ?? "GET";
    const deadline = started + this.#timeoutMs;
    let next = url;
    let firstHost: string | null = null;
    let forwardHeaders: Record<string, string> = { ...this.#defaultHeaders, ...(options.headers ?? {}) };
    const visited = new Set<string>();

    for (let hop = 0; hop <= this.#maxRedirects; hop += 1) {
      if (signal.aborted) {
        return err(failure("cancelled", "cancelled before the request was issued", { operation: "fetch_page" }));
      }
      if (visited.has(next)) {
        return err(failure("provider_error", `redirect loop returns to ${next}`, { retryable: false, operation: "fetch_page" }));
      }
      visited.add(next);

      const checked = await assertUrlAllowed(next, this.#ssrfOptions());
      if (!checked.ok) {
        return err(this.#ssrfFailure(checked.error, next));
      }
      const hostname = checked.value.hostname;
      if (firstHost === null) firstHost = hostname;
      else if (hostname !== firstHost) {
        // A redirect to a third party must not carry the caller's credentials.
        forwardHeaders = Object.fromEntries(
          Object.entries(forwardHeaders).filter(([key]) => !CREDENTIAL_HEADERS.includes(key.toLowerCase())),
        );
      }

      const target = new URL(checked.value.url);
      // The port belongs in the origin: two local servers, or a host on :8443,
      // must not share one robots.txt cache entry.
      const defaultPort = checked.value.scheme === "https" ? 443 : 80;
      const origin = `${checked.value.scheme}://${hostname}${
        checked.value.port === defaultPort ? "" : `:${checked.value.port}`
      }`;
      const isRobotsFile = target.pathname === "/robots.txt";
      let directives: RobotsLookup | null = null;
      if (!isRobotsFile) {
        const gate = await this.robotsFor(origin, signal);
        if (!gate.ok) return err(gate.error);
        directives = gate.value;
        if (directives.availability === "access_denied") {
          return err(
            failure("rejected_by_policy", directives.note ?? "robots.txt is access controlled", {
              operation: "fetch_page",
            }),
          );
        }
        if (!isPathAllowed(directives.directives, `${target.pathname}${target.search}`)) {
          return err(
            failure("rejected_by_policy", `robots.txt for ${origin} disallows ${target.pathname}`, {
              operation: "fetch_page",
            }),
          );
        }
      }

      const waited = await this.#waitForHost(
        hostname,
        directives?.directives.crawlDelay ?? null,
        signal,
      );
      if (!waited.ok) return err(waited.error);

      const remaining = deadline - this.#clock.now().getTime();
      if (remaining <= 0) {
        return err(failure("timeout", `no budget left within ${this.#timeoutMs}ms`, { retryable: true, operation: "fetch_page" }));
      }

      const raw = await this.#raw(checked.value, method, signal, remaining, this.#maxBytes, forwardHeaders);
      if (!raw.ok) return err(raw.error);
      const response = raw.value;

      if (REDIRECT_STATUSES.includes(response.status)) {
        const location = response.headers.location;
        if (location === undefined) {
          return ok(this.#outcome(response, checked.value, hop, directives, started));
        }
        next = new URL(location, checked.value.url).toString();
        continue;
      }

      const refusal = this.#statusFailure(response.status, hostname, response.headers);
      if (refusal !== null) return err(refusal);

      const type = mediaType(response.headers["content-type"] ?? null);
      if (REFUSED_CONTENT_TYPES.includes(type ?? "")) {
        return err(
          failure("rejected_by_policy", `refusing ${type} payload from ${hostname}`, {
            retryable: false,
            operation: "fetch_page",
          }),
        );
      }
      // Error bodies are reported as-is; the allowlist guards content we would
      // extract facts from, and refusing a 404 page for its media type would
      // mislabel a missing page as a policy problem.
      if (response.status < 400 && !contentTypeAllowed(this.#allowedContentTypes, type)) {
        return err(
          failure(
            "rejected_by_policy",
            `content-type ${type ?? "missing"} from ${hostname} is outside the allowlist`,
            { retryable: false, operation: "fetch_page" },
          ),
        );
      }
      return ok(this.#outcome(response, checked.value, hop, directives, started));
    }

    return err(
      failure("provider_error", `redirect chain exceeded ${this.#maxRedirects} hops`, {
        retryable: false,
        operation: "fetch_page",
      }),
    );
  }

  #outcome(
    response: RawResponse,
    checked: SsrfCheckOk,
    hops: number,
    robots: RobotsLookup | null,
    started: number,
  ): FetchOutcome {
    return {
      status: response.status,
      headers: response.headers,
      body: response.body,
      finalUrl: checked.url,
      bytes: response.bytes,
      elapsedMs: this.#clock.now().getTime() - started,
      contentType: mediaType(response.headers["content-type"] ?? null),
      hops,
      robots,
    };
  }

  /**
   * 401/402/403 stay refused. There is deliberately no path here that retries a
   * gated resource without its credentials, because that is the bypass this
   * product is not allowed to implement.
   */
  #statusFailure(
    status: number,
    hostname: string,
    headers: Record<string, string>,
  ): ConnectorFailure | null {
    if (status === 401 || status === 402 || status === 403) {
      return failure(
        "rejected_by_policy",
        `${hostname} returned HTTP ${status}; the resource is access controlled and will not be retried without credentials`,
        { operation: "fetch_page" },
      );
    }
    if (status === 429) {
      const wait = parseRetryAfter(headers["retry-after"], this.#clock.now().getTime());
      return failure("rate_limited", `${hostname} returned HTTP 429`, {
        retryable: true,
        ...(wait === undefined ? {} : { retryAfterMs: wait }),
        operation: "fetch_page",
      });
    }
    if (status >= 500) {
      return failure("provider_error", `${hostname} returned HTTP ${status}`, {
        retryable: true,
        operation: "fetch_page",
      });
    }
    return null;
  }

  #ssrfOptions(): SsrfOptions {
    return {
      ...(this.#resolver === undefined ? {} : { resolver: this.#resolver }),
      ...(this.#allowedPorts === undefined ? {} : { allowedPorts: this.#allowedPorts }),
      ...(this.#testMode ? { allowPrivateNetworks: true as const, allowIpLiteralHost: true } : {}),
    };
  }

  /** Our policy refusals are not provider faults; a DNS miss is retryable. */
  #ssrfFailure(error: SsrfRejection, url: string): ConnectorFailure {
    const miss = error.kind === "no_addresses";
    return failure(miss ? "unreachable" : "rejected_by_policy", `${url}: ${error.message}`, {
      retryable: miss,
      operation: "fetch_page",
    });
  }

  async #waitForHost(
    hostname: string,
    crawlDelaySeconds: number | null,
    signal: AbortSignal,
  ): Promise<Result<void, ConnectorFailure>> {
    const delay = Math.max(
      this.#minDelayByHost[hostname] ?? this.#minDelayMs,
      crawlDelaySeconds === null ? 0 : Math.ceil(crawlDelaySeconds * 1000),
    );
    const now = this.#clock.now().getTime();
    const previous = this.#lastRequestAt.get(hostname);
    if (previous !== undefined) {
      const wait = previous + delay - now;
      if (wait > 0) {
        const slept = await sleep(wait, signal);
        if (!slept.ok) return err(slept.error);
      }
    }
    this.#lastRequestAt.set(hostname, this.#clock.now().getTime());
    return ok(undefined);
  }

  /** robots.txt travels the same pinned connection, minus the robots gate itself. */
  async #readRobots(
    origin: string,
    signal: AbortSignal,
  ): Promise<Result<{ status: number; text: string | null }, ConnectorFailure>> {
    const checked = await assertUrlAllowed(`${origin}/robots.txt`, this.#ssrfOptions());
    if (!checked.ok) return err(this.#ssrfFailure(checked.error, `${origin}/robots.txt`));
    const raw = await this.#raw(checked.value, "GET", signal, this.#timeoutMs, ROBOTS_MAX_BYTES, {});
    if (!raw.ok) {
      // Unreadable is not permission to ignore the file, but the robots
      // convention is to allow public pages; the failure is recorded in the
      // lookup's `note` and surfaces in crawl logs instead of blocking the host.
      return ok({ status: 0, text: null });
    }
    const { status, body } = raw.value;
    return ok({ status, text: status >= 200 && status < 300 ? body.toString("utf8") : null });
  }

  /** One pinned connection. No robots, no allowlist, no redirects: the caller decides. */
  #raw(
    checked: SsrfCheckOk,
    method: "GET" | "HEAD",
    signal: AbortSignal,
    budgetMs: number,
    maxBytes: number,
    extraHeaders: Record<string, string>,
  ): Promise<Result<RawResponse, ConnectorFailure>> {
    return new Promise((resolve) => {
      const url = new URL(checked.url);
      const started = this.#clock.now().getTime();
      const defaultPort = checked.scheme === "https" ? 443 : 80;
      // Host must carry a non-default port, or a vhost (and any local test
      // server) cannot route the request.
      const hostHeader =
        checked.port === defaultPort
          ? checked.hostname
          : `${checked.hostname}:${checked.port}`;
      const headers: Record<string, string> = {
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
        "accept-encoding": "gzip, deflate, br",
        "user-agent": this.#userAgent,
        connection: "close",
        ...extraHeaders,
        host: hostHeader,
      };

      let settled = false;
      let timedOut = false;
      let oversized = false;
      let rawBytes = 0;
      let decodedBytes = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunks: Buffer[] = [];
      let req: http.ClientRequest | undefined;

      const finish = (result: Result<RawResponse, ConnectorFailure>): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        req?.destroy();
        resolve(result);
      };
      const fail = (kind: ConnectorFailureKind, message: string, retryable: boolean): void => {
        finish(err(failure(kind, message, { retryable, operation: "fetch_page" })));
      };
      const onAbort = (): void => {
        req?.destroy();
        fail("cancelled", `cancelled while requesting ${checked.hostname}`, false);
      };

      if (signal.aborted) {
        fail("cancelled", `cancelled before connecting to ${checked.hostname}`, false);
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        timedOut = true;
        req?.destroy();
        fail("timeout", `no complete response from ${checked.hostname} within ${budgetMs}ms`, true);
      }, Math.max(1, budgetMs));

      const pin = makePinnedLookup(checked.hostname, checked.ips);
      const requestOptions = {
        host: checked.hostname,
        port: checked.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        agent: false as const,
        setHost: true,
        lookup: pin,
      };

      try {
        req =
          checked.scheme === "https"
            ? https.request({ ...requestOptions, servername: url.hostname.replace(/^\[|\]$/g, "") })
            : http.request(requestOptions);
      } catch (cause) {
        finish(
          err(
            failure("provider_error", `request could not be built: ${String(cause)}`, {
              retryable: false,
              operation: "fetch_page",
            }),
          ),
        );
        return;
      }

      req.on("error", (error) => {
        const code = (error as NodeJS.ErrnoException).code ?? "";
        if (settled) return;
        if (timedOut) {
          fail("timeout", `no complete response from ${checked.hostname} within ${budgetMs}ms`, true);
          return;
        }
        if (oversized) {
          fail("oversized_response", `${checked.hostname} exceeded the ${maxBytes} byte limit`, false);
          return;
        }
        // A refused pinned lookup means something asked to resolve a name we did
        // not vet; that is a policy breach, not a transient fault.
        if (code === "EREFUSED") {
          fail("rejected_by_policy", `pinned lookup refused a second hostname for ${checked.hostname}`, false);
          return;
        }
        if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
          fail("unreachable", `${checked.hostname} did not resolve for the pinned connection`, true);
          return;
        }
        fail("unreachable", `${checked.hostname}: ${error.message}`, true);
      });

      req.on("response", (res) => {
        const responseHeaders: Record<string, string> = {};
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) responseHeaders[key] = value.join(", ");
          else if (value !== undefined) responseHeaders[key] = String(value);
        }
        const encoding = (responseHeaders["content-encoding"] ?? "identity").toLowerCase();
        const decoder = decoderFor(encoding);
        if (encoding !== "identity" && decoder === null) {
          fail("provider_error", `unsupported content-encoding "${encoding}" from ${checked.hostname}`, false);
          return;
        }

        // Cap check runs on arrival, so an oversized body is cut off mid-stream
        // rather than buffered and measured afterwards.
        const countRaw = (chunk: Buffer): void => {
          rawBytes += chunk.length;
          if (rawBytes > maxBytes) abortOversized();
        };
        const collect = (chunk: Buffer): void => {
          decodedBytes += chunk.length;
          if (decodedBytes > maxBytes) {
            abortOversized();
            return;
          }
          chunks.push(chunk);
        };
        const abortOversized = (): void => {
          if (oversized || settled) return;
          oversized = true;
          res.destroy();
          decoder?.destroy();
          fail(
            "oversized_response",
            `${checked.hostname} sent more than the ${maxBytes} byte limit; cut off at ${rawBytes} raw / ${decodedBytes} decoded bytes`,
            false,
          );
        };

        res.on("data", countRaw);
        if (decoder !== null) {
          res.pipe(decoder);
          decoder.on("data", collect);
          decoder.on("error", () => {
            fail("provider_error", `body from ${checked.hostname} could not be decompressed`, true);
          });
          decoder.on("end", complete);
        } else {
          res.on("data", collect);
          res.on("end", complete);
        }

        res.on("error", (error) => {
          fail("unreachable", `connection reset mid-body: ${error.message}`, true);
        });

        function complete(): void {
          if (settled || oversized) return;
          finish(
            ok({
              status: res.statusCode ?? 0,
              headers: responseHeaders,
              body: Buffer.concat(chunks),
              bytes: decoder === null ? rawBytes : decodedBytes,
            }),
          );
        }

        res.on("close", () => {
          // A close without `end` is a truncated body, not an empty page.
          if (res.complete !== true) {
            fail("unreachable", `connection to ${checked.hostname} closed before the body finished`, true);
          }
        });
      });

      req.end();
    });
  }
}
