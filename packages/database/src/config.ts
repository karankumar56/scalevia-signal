import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";

export type DatabaseConfig = {
  readonly url: string;
  readonly directUrl: string | null;
  readonly ssl: tls.ConnectionOptions | false;
  readonly poolMax: number;
  readonly applicationName: string;
  /** How TLS was decided, so logs can state it instead of implying it. */
  readonly tlsMode: "verified" | "disabled";
};

type Env = Readonly<Record<string, string | undefined>>;

const BUNDLED_CA = path.resolve(
  import.meta.dirname,
  "../../../config/certificates/supabase-root-2021-ca.pem",
);

const read = (env: Env, name: string): string | undefined => {
  const value = env[name]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
};

/**
 * Trusts the OS store *and* Supabase's own root CA.
 *
 * Supabase signs the database with `Supabase Root 2021 CA`, which is self-signed and in no
 * system store, so verification fails with `SELF_SIGNED_CERT_IN_CHAIN` unless it is supplied.
 * The bundled copy was compared against the fingerprint the server presents during the
 * handshake. Keeping `tls.rootCertificates` alongside it means a self-hosted Postgres using
 * Let's Encrypt still verifies, so open-source installs are never pushed toward disabling TLS.
 */
const buildCa = (env: Env): string | string[] => {
  const override = read(env, "DATABASE_CA_PATH");
  if (override !== undefined) {
    if (!fs.existsSync(override)) {
      throw new Error(`DATABASE_CA_PATH points at a missing file: ${override}`);
    }
    return [fs.readFileSync(override, "utf8"), ...tls.rootCertificates];
  }
  if (fs.existsSync(BUNDLED_CA)) {
    return [fs.readFileSync(BUNDLED_CA, "utf8"), ...tls.rootCertificates];
  }
  return [...tls.rootCertificates];
};

/**
 * TLS is on unless someone says otherwise, and `disable` is refused outright in production.
 * There is deliberately no "encrypt but do not verify" setting: a connection that cannot
 * detect a man-in-the-middle is not protecting prospect data, whatever it is called.
 */
const resolveSsl = (env: Env): Pick<DatabaseConfig, "ssl" | "tlsMode"> => {
  const requested = read(env, "DATABASE_SSL") ?? "verify";
  if (requested === "disable") {
    if (read(env, "NODE_ENV") === "production") {
      throw new Error("DATABASE_SSL=disable is refused when NODE_ENV=production.");
    }
    return { ssl: false, tlsMode: "disabled" };
  }
  if (requested !== "verify") {
    throw new Error(`DATABASE_SSL must be "verify" or "disable", received "${requested}".`);
  }
  return { ssl: { ca: buildCa(env), rejectUnauthorized: true }, tlsMode: "verified" };
};

const resolvePoolMax = (env: Env): number => {
  const raw = read(env, "DATABASE_POOL_MAX");
  if (raw === undefined) return 5;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
    throw new Error(`DATABASE_POOL_MAX must be an integer between 1 and 20, received "${raw}".`);
  }
  return parsed;
};

const assertUsableUrl = (url: string): void => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("DATABASE_URL is not a parseable postgres:// URI.");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`DATABASE_URL must use postgres:// or postgresql://, received "${parsed.protocol}".`);
  }
  // A literal placeholder surviving into the config is the most common setup mistake.
  if (/[<>\[\]]/.test(decodeURIComponent(parsed.password))) {
    throw new Error(
      "DATABASE_URL still contains a password placeholder. Put the real value in .env, percent-encoded.",
    );
  }
  if (parsed.pathname !== "/postgres") {
    throw new Error(
      `DATABASE_URL points at database "${parsed.pathname.slice(1) || "(none)"}"; ScaleVia Signal expects the Supabase "postgres" database.`,
    );
  }
};

export const loadDatabaseConfig = (env: Env = process.env): DatabaseConfig => {
  const url = read(env, "DATABASE_URL");
  if (url === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Use the Supabase Session pooler URI (Settings -> Database -> " +
        "Connection strings), copied into .env. See .env.example.",
    );
  }
  assertUsableUrl(url);
  const directUrl = read(env, "DIRECT_URL") ?? null;
  if (directUrl !== null) assertUsableUrl(directUrl);
  return {
    url,
    directUrl,
    ...resolveSsl(env),
    poolMax: resolvePoolMax(env),
    applicationName: read(env, "DATABASE_APPLICATION_NAME") ?? "scalevia-signal",
  };
};
