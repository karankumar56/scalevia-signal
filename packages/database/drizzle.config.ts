import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit does not load `.env`, so this config reads it itself. Secrets stay in `.env` and
 * never enter a committed migration file.
 *
 * Paths are relative to the working directory rather than `import.meta.dirname`, because
 * drizzle-kit bundles this file before evaluating it and the bundling loses the original
 * module location. Run the scripts from `packages/database`, which is what the package.json
 * entries do.
 */
const here = process.cwd();

const readEnvFile = (): Record<string, string> => {
  const candidates = [path.join(here, ".env"), path.resolve(here, "../../.env")];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (file === undefined) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match) out[match[1]] = match[2];
  }
  return out;
};

const env = { ...readEnvFile(), ...process.env } as Record<string, string | undefined>;

const url = env.DATABASE_URL?.trim();
if (url === undefined || url.length === 0) {
  throw new Error(
    "DATABASE_URL is required to generate or apply migrations. Copy .env.example to .env and " +
      "paste the Supabase Session pooler URI.",
  );
}

const caPath =
  env.DATABASE_CA_PATH ??
  path.resolve(here, "../../config/certificates/supabase-root-2021-ca.pem");
const ca = fs.existsSync(caPath)
  ? [fs.readFileSync(caPath, "utf8"), ...tls.rootCertificates]
  : [...tls.rootCertificates];

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
  // Refuses a destructive diff (dropped column or table) without an interactive answer, so an
  // accidental schema rename cannot be applied silently to a shared database.
  strict: true,
  dbCredentials: {
    url,
    // Same trust decision as the runtime client: Supabase's root CA is self-signed and in no
    // system store, so migrations fail with SELF_SIGNED_CERT_IN_CHAIN without it.
    ssl: ca,
  },
});
