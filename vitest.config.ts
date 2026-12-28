import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"],
    // Migrations run here rather than at the start of each live-database suite; see the file.
    globalSetup: ["./tooling/vitest-database-setup.ts"],
    environment: "node",
    globals: false,
    restoreMocks: true,
    // Measured 2026-12-28, not guessed: the first connection to the Mumbai pooler from this machine takes
    // ~8s with a warm resolver and ~15s behind a cold DNS lookup, and a live suite's `beforeAll` has to
    // connect *and* apply migrations *and* create its tenants inside that budget. Vitest's 10s default
    // therefore fails on the network and reports it as "tenant isolation broke" — a red run that means
    // nothing. This raises the hook budget only: a test still answers inside its own declared timeout, and
    // the pool's 15s acquisition limit is untouched, so a genuinely unreachable database still fails, with
    // the connection error rather than a timeout.
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["**/*.test.ts", "**/index.ts"],
    },
  },
});
