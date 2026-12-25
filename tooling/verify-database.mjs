// Database connectivity check for ScaleVia Signal.
//
//   node tooling/verify-database.mjs                 # verify the chain with the OS trust store
//   node tooling/verify-database.mjs --ca <path.pem> # verify against a downloaded Supabase root CA
//   node tooling/verify-database.mjs --allow-unverified
//       Encrypts without verifying the certificate. Diagnostic only: proves whether the
//       credentials are accepted when trust is the sole obstacle. Never used by the app.
//
// Reads DATABASE_URL (session pooler) and DIRECT_URL from the environment or .env.
// Connection strings are never printed; hosts and usernames are shown with the password masked.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

const PROBE = `
  select
    current_database() as database,
    current_user as login,
    current_setting('server_version') as version,
    pg_is_in_recovery() as is_replica,
    (select count(*) from pg_available_extensions where name = 'vector') > 0 as pgvector_available,
    (select count(*) from pg_extension where extname = 'vector') > 0 as pgvector_loaded,
    (select count(*) from information_schema.tables where table_schema = 'public') as public_tables
`;

const loadEnvFile = () => {
  for (const dir of [process.cwd(), path.resolve(import.meta.dirname, "..")]) {
    const file = path.join(dir, ".env");
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
      if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2];
    }
    return file;
  }
  return null;
};

const parseArgs = (argv) => {
  const caIndex = argv.indexOf("--ca");
  return {
    caPath: caIndex === -1 ? undefined : argv[caIndex + 1],
    allowUnverified: argv.includes("--allow-unverified"),
  };
};

const describe = (url) => {
  try {
    const parsed = new URL(url);
    const masked = parsed.password ? `${parsed.username}:••••••` : parsed.username;
    return `${masked}@${parsed.hostname}:${parsed.port || "5432"}`;
  } catch {
    return "unparseable connection string";
  }
};

const sslOptions = ({ caPath, allowUnverified }) => {
  if (caPath) {
    if (!fs.existsSync(caPath)) fail(`CA file not found: ${caPath}`);
    return { ssl: { ca: fs.readFileSync(caPath, "utf8"), rejectUnauthorized: true }, mode: "verified" };
  }
  if (allowUnverified) {
    return { ssl: { rejectUnauthorized: false }, mode: "ENCRYPTED BUT UNVERIFIED (diagnostic)" };
  }
  return { ssl: { rejectUnauthorized: true }, mode: "verified via OS trust store" };
};

function fail(message) {
  console.error(`\n${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

const main = async () => {
  const { caPath, allowUnverified } = parseArgs(process.argv.slice(2));
  const envFile = loadEnvFile();
  console.log(`env source: ${envFile ?? "process environment only"}`);
  console.log(`tls mode:   ${sslOptions({ caPath, allowUnverified }).mode}\n`);

  if (!caPath && !allowUnverified) {
    console.log("Supabase serves a private CA, so OS-store verification is expected to fail with");
    console.log("SELF_SIGNED_CERT_IN_CHAIN until --ca points at the downloaded certificate.\n");
  }

  const targets = ["DATABASE_URL", "DIRECT_URL"];
  let anyOk = false;

  for (const name of targets) {
    const connectionString = process.env[name];
    if (!connectionString) {
      console.log(`${name}: not set — skipped`);
      continue;
    }
    const { ssl } = sslOptions({ caPath, allowUnverified });
    const client = new pg.Client({ connectionString, ssl, connectionTimeoutMillis: 20_000 });
    console.log(`${name}  ${describe(connectionString)}`);
    const started = Date.now();
    try {
      await client.connect();
      const elapsed = Date.now() - started;
      const { rows } = await client.query(PROBE);
      const row = rows[0] ?? {};
      console.log(`  ok in ${elapsed} ms`);
      console.log(`  database=${row.database} login=${row.login} postgres=${row.version} replica=${row.isReplica ?? row.is_replica}`);
      console.log(`  pgvector: available=${row.pgvectorAvailable ?? row.pgvector_available} loaded=${row.pgvectorLoaded ?? row.pgvector_loaded}`);
      console.log(`  public tables: ${row.publicTables ?? row.public_tables}`);
      await client.end();
      anyOk = true;
    } catch (error) {
      console.log(`  failed in ${Date.now() - started} ms -> ${error.code ?? "no code"} ${String(error.message).split("\n")[0]}`);
      if (error.code === "SELF_SIGNED_CERT_IN_CHAIN" || error.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE") {
        console.log("  cause: certificate trust, not credentials. Pass --ca <supabase-root-ca.pem>.");
      } else if (error.code === "28P01") {
        console.log("  cause: password rejected by the server. Reset it in Dashboard -> Settings -> Database.");
      } else if (error.code === "ETIMEDOUT" || error.code === "ENOTFOUND") {
        console.log("  cause: network path. The direct host is IPv6-only on the free plan.");
      }
      await client.end().catch(() => {});
    }
    console.log("");
  }

  if (!anyOk) fail("No connection succeeded.");
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
