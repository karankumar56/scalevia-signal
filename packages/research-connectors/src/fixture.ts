import { err, ok, systemClock, type Clock, type Result } from "@scalevia/shared";
import { type SourceKind } from "@scalevia/schemas";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import type {
  CandidateCompany,
  ConnectorDescriptor,
  HealthReport,
  NormalizedQuery,
  NormalizedResult,
} from "./connector";
import { failure, type ConnectorFailure, type SourceConnector } from "./interface";

/**
 * Canned connector for tests. `kind: "fixture"` is not a real source: it serves
 * HTML files from a local directory and never contacts a provider, so it can
 * prove the pipeline end to end without inventing companies.
 *
 * PRODUCTION RULE: a process that runs real campaigns must call
 * `ConnectorRegistry.assertProductionReady()` on startup. That check lists every
 * fixture connector as a violation, which is the mechanism that keeps canned data
 * out of a customer's lead list.
 *
 * Layout of the fixture directory:
 *   acme.html          the canned page a crawler would have fetched
 *   acme.json          optional sidecar: what the "provider" actually returned
 * A page with no sidecar is readable through `readPage` for extraction tests and
 * is deliberately absent from search results - a name is never invented from a
 * filename.
 */

export const FIXTURE_ORIGIN = "https://fixture.invalid";

/** `.invalid` never resolves, so a fixture URL cannot be fetched by accident. */
export const fixtureUrl = (file: string): string => `${FIXTURE_ORIGIN}/${encodeURIComponent(basename(file))}`;

interface CandidateSidecar {
  name?: unknown;
  websiteUrl?: unknown;
  country?: unknown;
  region?: unknown;
  city?: unknown;
  phone?: unknown;
  email?: unknown;
  description?: unknown;
  keywords?: unknown;
  publishedAt?: unknown;
  confidence?: unknown;
}

export interface FixtureConnectorOptions {
  directory: string;
  id?: string;
  provider?: string;
  operations?: string[];
  availableFields?: string[];
  /** Declared only when the test wants a rate-limited source. */
  rateLimitPerMinute?: number | null;
  clock?: Clock;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const twoLetter = (value: unknown): string | null =>
  typeof value === "string" && /^[A-Z]{2}$/.test(value) ? value : null;

export class FixtureConnector implements SourceConnector {
  readonly #directory: string;
  readonly #clock: Clock;
  readonly descriptor: ConnectorDescriptor;
  /** Files read during the last `execute`, for usage accounting in tests. */
  #lastFilesRead = 0;

  constructor(options: FixtureConnectorOptions) {
    if (!isAbsolute(options.directory)) {
      throw new Error("FixtureConnector requires an absolute directory");
    }
    this.#directory = resolve(options.directory);
    this.#clock = options.clock ?? systemClock;
    const descriptor: ConnectorDescriptor = {
      id: options.id ?? "local-fixtures",
      provider: options.provider ?? "scalevia-test-fixtures",
      kind: "fixture",
      operations: options.operations ?? ["web_search", "fetch_page"],
      countries: ["*"],
      // Honest limits: a local file read has no provider rate limit.
      rateLimitPerMinute: options.rateLimitPerMinute ?? null,
      dailyQuota: null,
      maxConcurrency: 1,
      costEstimate: { web_search: 0, fetch_page: 0 },
      availableFields: options.availableFields ?? [
        "name",
        "website-url",
        "country",
        "region",
        "city",
        "phone",
        "email",
        "description",
      ],
      policyId: "fixture-no-retention",
      // Never "connected": only a probe through the registry earns that.
      state: "available",
      lastProbedAt: null,
      lastError: null,
    };
    this.descriptor = descriptor;
  }

  /** Rejects anything outside the fixture directory, including `..` traversal. */
  #safePath(name: string): Result<string, ConnectorFailure> {
    const candidate = resolve(join(this.#directory, name));
    if (candidate !== this.#directory && !candidate.startsWith(this.#directory + sep)) {
      return err(
        failure("rejected_by_policy", `fixture path ${name} escapes ${this.#directory}`, {
          retryable: false,
        }),
      );
    }
    return ok(candidate);
  }

  async #pageNames(): Promise<string[]> {
    const entries = await readdir(this.#directory);
    return entries
      .filter((entry) => extname(entry).toLowerCase() === ".html")
      .sort();
  }

  /** A real check against the filesystem: reachability here is measured, not assumed. */
  async probe(): Promise<HealthReport> {
    const started = this.#clock.now().getTime();
    const probedAt = this.#clock.nowIso();
    try {
      const info = await stat(this.#directory);
      if (!info.isDirectory()) throw new Error("fixture path is not a directory");
      const files = await this.#pageNames();
      const served = await this.#loadablePages();
      return {
        connectorId: this.descriptor.id,
        reachable: true,
        authenticated: served.length > 0,
        latencyMs: Math.max(0, this.#clock.now().getTime() - started),
        operationsVerified: this.descriptor.operations.filter((operation) =>
          ["web_search", "fetch_page"].includes(operation),
        ),
        message:
          served.length > 0
            ? `${files.length} fixture pages present, ${served.length} with a candidate sidecar`
            : "fixture directory is readable but holds no candidate sidecars",
        probedAt,
      };
    } catch (cause) {
      return {
        connectorId: this.descriptor.id,
        reachable: false,
        authenticated: false,
        latencyMs: Math.max(0, this.#clock.now().getTime() - started),
        operationsVerified: [],
        message: `fixture directory ${this.#directory} unreadable: ${String(cause)}`,
        probedAt,
      };
    }
  }

  /** Raw page body for extraction tests; not part of the connector contract. */
  async readPage(name: string): Promise<Result<{ html: string; file: string }, ConnectorFailure>> {
    const path = this.#safePath(name);
    if (!path.ok) return path;
    try {
      return ok({ html: await readFile(path.value, "utf8"), file: basename(path.value) });
    } catch (cause) {
      return err(
        failure("unreachable", `fixture page ${name} could not be read: ${String(cause)}`, {
          retryable: false,
          operation: "fetch_page",
        }),
      );
    }
  }

  async #sidecar(htmlFile: string): Promise<CandidateSidecar | null> {
    try {
      const raw = await readFile(
        join(this.#directory, `${basename(htmlFile, extname(htmlFile))}.json`),
        "utf8",
      );
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null ? (parsed as CandidateSidecar) : null;
    } catch {
      return null;
    }
  }

  async #loadablePages(): Promise<{ file: string; sidecar: CandidateSidecar }[]> {
    const out: { file: string; sidecar: CandidateSidecar }[] = [];
    for (const file of await this.#pageNames()) {
      const sidecar = await this.#sidecar(file);
      if (sidecar !== null && text(sidecar["name"]) !== null) out.push({ file, sidecar });
    }
    return out;
  }

  async execute(
    operation: string,
    query: NormalizedQuery,
    signal: AbortSignal,
  ): Promise<Result<NormalizedResult, ConnectorFailure>> {
    if (!this.descriptor.operations.includes(operation)) {
      return err(
        failure("unsupported_operation", `fixture connector does not implement "${operation}"`, {
          operation,
          connectorId: this.descriptor.id,
        }),
      );
    }
    if (signal.aborted) {
      return err(failure("cancelled", "cancelled before the fixture was read", { operation }));
    }

    const pages = await this.#loadablePages();
    this.#lastFilesRead = pages.length;
    const needle = query.text.trim().toLowerCase();
    const matched =
      needle.length === 0
        ? pages
        : pages.filter(
            ({ file, sidecar }) =>
              file.toLowerCase().includes(needle) ||
              (text(sidecar["name"]) ?? "").toLowerCase().includes(needle) ||
              (Array.isArray(sidecar["keywords"])
                ? sidecar["keywords"].some((keyword) => text(keyword) === null ? false : text(keyword)!.toLowerCase().includes(needle))
                : false) ||
              (text(sidecar["description"]) ?? "").toLowerCase().includes(needle),
          );

    const limit = Math.min(query.limit, matched.length);
    const candidates = matched.slice(0, limit).map(({ file, sidecar }) => this.#candidate(file, sidecar));

    return ok({
      connectorId: this.descriptor.id,
      operation,
      query,
      candidates,
      // Measured: one unit per page actually served, and nothing is claimed for
      // pages that were skipped.
      unitsConsumed: candidates.length,
      truncated: matched.length > limit,
      completedAt: this.#clock.nowIso(),
    });
  }

  /** Fields the sidecar did not carry stay null; nothing is inferred to fill them. */
  #candidate(file: string, sidecar: CandidateSidecar): CandidateCompany {
    const observedAt = this.#clock.nowIso();
    const confidence = typeof sidecar["confidence"] === "number" ? sidecar["confidence"] : 0.9;
    const website = text(sidecar["websiteUrl"]);
    return {
      name: text(sidecar["name"]) ?? "unknown",
      websiteUrl: website,
      country: twoLetter(sidecar["country"]),
      region: text(sidecar["region"]),
      city: text(sidecar["city"]),
      phone: text(sidecar["phone"]),
      email: text(sidecar["email"]),
      description: text(sidecar["description"])?.slice(0, 2000) ?? null,
      // Provenance points at the fixture page that was read, never at a real site.
      sourceUrl: fixtureUrl(file),
      sourceKind: "fixture" satisfies SourceKind,
      observedAt,
      confidence: Math.min(1, Math.max(0, confidence)),
    };
  }

  /** How many fixture files the last call touched, for usage assertions. */
  lastFilesRead(): number {
    return this.#lastFilesRead;
  }
}
