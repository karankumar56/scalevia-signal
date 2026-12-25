import { err, ok, type Err, type Result } from "@scalevia/shared";

/**
 * URL handling for discovered company pages. This is the *first* SSRF line of
 * defence: scheme and shape only. The fetcher owns address validation at
 * connection time, which is the line that actually matters against DNS
 * rebinding, and that code lives in another package.
 */

export type UrlRejectionReason =
  | "empty"
  | "whitespace"
  | "control_character"
  | "unparseable"
  | "non_http_scheme"
  | "missing_host"
  | "single_label_host"
  | "userinfo_present";

export type UrlRejection = {
  readonly reason: UrlRejectionReason;
  readonly detail: string;
};

const reject = (reason: UrlRejectionReason, detail: string): Err<UrlRejection> =>
  err({ reason, detail });

export type ParsedHttpUrl = {
  readonly href: string;
  /** host:port as the URL parser normalised it, punycoded and lowercased. */
  readonly host: string;
  readonly hostname: string;
  readonly port: string | null;
  /** pathname plus query; the fragment is never part of the identity of a page. */
  readonly path: string;
};

const parse = (raw: string): Result<URL, UrlRejection> => {
  if (typeof raw !== "string") return reject("empty", "expected a string");
  const value = raw.trim();
  if (value.length === 0) return reject("empty", "no url after trimming");
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      // The WHATWG parser silently deletes tab/CR/LF, which is exactly how a
      // "http://exa\nmple.com" style bypass is smuggled through.
      return reject("control_character", "control characters are removed by URL parsers, so they are refused here");
    }
  }
  if (/\s/.test(value)) return reject("whitespace", "internal whitespace is not valid in a url");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return reject("unparseable", "not an absolute url; scheme guessing would invent a destination");
  }
  const scheme = url.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") {
    return reject("non_http_scheme", `${url.protocol} is outside the http(s) allowlist`);
  }
  if (url.hostname.length === 0) return reject("missing_host", "url has no host");
  // A dotless host is an internal name (or the tail of a mistyped url); "http:///x"
  // parses to host "x", so this cannot be left to the parser.
  if (!url.hostname.startsWith("[") && !url.hostname.includes(".")) {
    return reject("single_label_host", `${url.hostname} is not a publicly resolvable host`);
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return reject("userinfo_present", "embedded credentials are refused: they leak the caller's secrets to a third-party host");
  }
  return ok(url);
};

export const parseHttpUrl = (raw: string): Result<ParsedHttpUrl, UrlRejection> => {
  const parsed = parse(raw);
  if (!parsed.ok) return parsed;
  const url = parsed.value;
  url.hash = "";
  return ok({
    href: url.href,
    host: url.host,
    hostname: url.hostname,
    port: url.port.length > 0 ? url.port : null,
    path: `${url.pathname}${url.search}`,
  });
};

/**
 * Lowercased scheme+host, no fragment, no default port, query untouched (sorting
 * it would change what the server sees), trailing slash removed only on a bare root.
 */
export const normalizeUrl = (raw: string): Result<string, UrlRejection> => {
  const parsed = parse(raw);
  if (!parsed.ok) return parsed;
  const url = parsed.value;
  const rootPath = url.pathname === "/" && url.search.length === 0;
  const pathname = rootPath ? "" : url.pathname;
  const scheme = url.protocol.toLowerCase().replace(/:$/, "");
  return ok(`${scheme}://${url.host}${pathname}${url.search}`);
};

const ASSET_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "xlsm",
  "csv",
  "tsv",
  "ppt",
  "pptx",
  "zip",
  "gz",
  "tgz",
  "bz2",
  "7z",
  "rar",
  "exe",
  "msi",
  "dmg",
  "apk",
  "js",
  "mjs",
  "css",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "tif",
  "tiff",
  "ico",
  "avif",
  "heic",
]);

const assetExtension = (path: string): string | null => {
  const withoutQuery = path.split("?")[0] ?? "";
  const withoutFragment = withoutQuery.split("#")[0] ?? "";
  const name = withoutFragment.slice(withoutFragment.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
};

export const isProbablyAsset = (path: string): boolean => {
  const extension = assetExtension(typeof path === "string" ? path : "");
  return extension !== null && ASSET_EXTENSIONS.has(extension);
};
