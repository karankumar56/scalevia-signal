import { ok, type Result } from "@scalevia/shared";
import { systemClock, type Clock } from "@scalevia/shared";
import type { ConnectorFailure } from "./interface";

/**
 * `robots.txt` reading, good enough to honour the directives that matter.
 *
 * Semantics follow RFC 9309 where it is explicit:
 * - longest matching path wins;
 * - an empty `Disallow:` value means "everything allowed";
 * - `*` is a wildcard and a trailing `$` anchors the end.
 *
 * Three deliberate deviations, all towards not fetching:
 * - equal-length allow/disallow resolves to *disallow* (the RFC says allow). A
 *   contradictory file is not a licence to guess;
 * - a path is checked both raw and percent-decoded and either match blocks, so
 *   `/ad%6din` cannot slip past `Disallow: /admin`;
 * - a `$`-anchored pattern is also matched against the path without its query.
 *
 * A missing or unreadable file means the host declares no restrictions, which is
 * the robots convention. A 401/403 on robots.txt is an access control, so it is
 * refused rather than treated as "no file".
 */

export interface RobotsRule {
  path: string;
  allowed: boolean;
}

export interface RobotsDirectives {
  rules: RobotsRule[];
  crawlDelay: number | null;
  sitemaps: string[];
}

export type RobotsAvailability =
  /** the file was read and parsed */
  | "declared"
  /** 404/410: no file, so no directives */
  | "absent"
  /** network error or 5xx: convention is to allow, but the gap is recorded */
  | "unreadable"
  /** 401/403: the directives are unreadable and the gate is honoured */
  | "access_denied";

export interface RobotsLookup {
  directives: RobotsDirectives;
  availability: RobotsAvailability;
  /** Why the host is being allowed/blocked without usable directives. */
  note?: string;
}

const EMPTY: RobotsDirectives = { rules: [], crawlDelay: null, sitemaps: [] };
const BLOCK_ALL: RobotsDirectives = {
  rules: [{ path: "/", allowed: false }],
  crawlDelay: null,
  sitemaps: [],
};

const stripComment = (line: string): string => {
  const hash = line.indexOf("#");
  return (hash === -1 ? line : line.slice(0, hash)).trim();
};

interface Group {
  agents: string[];
  rules: RobotsRule[];
  crawlDelay: number | null;
}

const toDelay = (raw: string): number | null => {
  const value = Number(raw.trim());
  return raw.trim().length > 0 && Number.isFinite(value) && value >= 0 ? value : null;
};

/** Percent-decodes where legal; a malformed escape is left as written. */
const decodePath = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const parseLine = (line: string, groups: Group[], sitemaps: string[], current: Group): Group => {
  const content = stripComment(line);
  if (content.length === 0) return current;
  const separator = content.indexOf(":");
  if (separator === -1) return current;
  const field = content.slice(0, separator).trim().toLowerCase();
  const value = content.slice(separator + 1).trim();

  if (field === "user-agent") {
    const agent = value.toLowerCase();
    // A new group starts only once the current one has rules; the
    // `User-agent: *\nUser-agent: googlebot\nDisallow: /x` form is one group.
    if (current.rules.length > 0 || current.crawlDelay !== null) {
      groups.push(current);
      return { agents: [agent], rules: [], crawlDelay: null };
    }
    return { ...current, agents: [...current.agents, agent] };
  }
  if (field === "allow" || field === "disallow") {
    if (value.length === 0) {
      // `Disallow:` with no path is the documented "allow everything".
      return field === "disallow"
        ? { ...current, rules: [{ path: "", allowed: true }, ...current.rules] }
        : current;
    }
    return { ...current, rules: [...current.rules, { path: value, allowed: field === "allow" }] };
  }
  if (field === "crawl-delay") {
    const delay = toDelay(value);
    // An unparsable value is no directive at all; treating "soon" as 0 would
    // erase a delay another group declared.
    if (delay === null) return current;
    return { ...current, crawlDelay: Math.max(delay, current.crawlDelay ?? 0) };
  }
  if (field === "sitemap") sitemaps.push(value);
  return current;
};

export const parseRobots = (text: string, userAgent: string): RobotsDirectives => {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group = { agents: [], rules: [], crawlDelay: null };
  for (const line of text.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "").split("\n")) {
    current = parseLine(line, groups, sitemaps, current);
  }
  if (current.agents.length > 0) groups.push(current);

  const wanted = userAgent.trim().toLowerCase();
  const exact = groups.filter((group) =>
    group.agents.some((agent) => (wanted.length > 0 ? agent === wanted : agent === "*")),
  );
  // Substring matching is how the wildcards in the wild behave: a group naming
  // "bot" applies to a client calling itself "scaleviasignal/0.1".
  const partial = exact.length > 0
    ? exact
    : groups.filter((group) =>
        group.agents.some(
          (agent) => agent !== "*" && wanted.length > 0 && wanted.includes(agent),
        ),
      );
  const applicable =
    partial.length > 0 ? partial : groups.filter((group) => group.agents.includes("*"));

  const delays = applicable
    .map((group) => group.crawlDelay)
    .filter((delay): delay is number => delay !== null);
  return {
    rules: applicable.flatMap((group) => group.rules),
    crawlDelay: delays.length > 0 ? Math.max(...delays) : null,
    sitemaps,
  };
};

const patternToRegExp = (pattern: string): RegExp | null => {
  let source = "^";
  for (const [index, char] of [...pattern].entries()) {
    if (char === "*") source += ".*";
    else if (char === "$" && index === pattern.length - 1) source += "$";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
};

const matches = (rule: RobotsRule, path: string): boolean => {
  if (rule.path.length === 0) return true;
  const regex = patternToRegExp(rule.path);
  if (regex === null) return path.startsWith(rule.path);
  if (!rule.path.endsWith("$")) return regex.test(path);
  // RFC 9309 anchors `$` against the whole path including the query, so
  // `Disallow: /*.php$` would permit `/page.php?v=1`. The publisher writing that
  // line means the script, so the path alone is tested too.
  return regex.test(path) || regex.test(path.split("?")[0] ?? path);
};

/** True when the directives permit fetching `path`. */
export const isPathAllowed = (directives: RobotsDirectives, path: string): boolean => {
  for (const candidate of [path, decodePath(path)]) {
    const applicable = directives.rules.filter((rule) => matches(rule, candidate));
    if (applicable.length === 0) continue;
    const longest = Math.max(...applicable.map((rule) => rule.path.length));
    const decisive = applicable.filter((rule) => rule.path.length === longest);
    if (decisive.some((rule) => !rule.allowed)) return false;
  }
  return true;
};

export type FetchRobotsText = (
  origin: string,
  signal: AbortSignal,
) => Promise<Result<{ status: number; text: string | null }, ConnectorFailure>>;

export interface RobotsCacheOptions {
  userAgent: string;
  ttlMs: number;
  fetchRobots: FetchRobotsText;
  clock?: Clock;
}

/** Per-origin cache with a TTL, so a crawl does not re-request robots.txt. */
export class RobotsCache {
  readonly #userAgent: string;
  readonly #ttlMs: number;
  readonly #fetchRobots: FetchRobotsText;
  readonly #clock: Clock;
  readonly #entries = new Map<string, { at: number; lookup: RobotsLookup }>();

  constructor(opts: RobotsCacheOptions) {
    this.#userAgent = opts.userAgent;
    this.#ttlMs = opts.ttlMs;
    this.#fetchRobots = opts.fetchRobots;
    this.#clock = opts.clock ?? systemClock;
  }

  invalidate(origin?: string): void {
    if (origin === undefined) this.#entries.clear();
    else this.#entries.delete(origin);
  }

  /** Directives for an origin, or the failure that stopped the host entirely. */
  async lookup(origin: string, signal: AbortSignal): Promise<Result<RobotsLookup, ConnectorFailure>> {
    const cached = this.#entries.get(origin);
    if (cached !== undefined && this.#clock.now().getTime() - cached.at < this.#ttlMs) {
      return ok(cached.lookup);
    }
    const fetched = await this.#fetchRobots(origin, signal);
    if (!fetched.ok) return fetched;

    const lookup = this.#classify(fetched.value.status, fetched.value.text);
    this.#entries.set(origin, { at: this.#clock.now().getTime(), lookup });
    return ok(lookup);
  }

  #classify(status: number, text: string | null): RobotsLookup {
    if (status === 401 || status === 403) {
      return {
        directives: BLOCK_ALL,
        availability: "access_denied",
        note: `robots.txt returned HTTP ${status}; the file is gated, so nothing on this host is fetched`,
      };
    }
    if (status === 404 || status === 410) {
      return { directives: EMPTY, availability: "absent", note: "no robots.txt on this host" };
    }
    if (text === null) {
      return {
        directives: EMPTY,
        availability: "unreadable",
        note: "robots.txt could not be read; the host is treated as declaring no directives",
      };
    }
    if (status < 200 || status >= 300) {
      return {
        directives: EMPTY,
        availability: "unreadable",
        note: `robots.txt returned HTTP ${status}`,
      };
    }
    return { directives: parseRobots(text, this.#userAgent), availability: "declared" };
  }
}
