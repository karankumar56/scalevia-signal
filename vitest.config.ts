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
    // The twin of that decision, at the other end: every live suite declares `{ timeout: 20_000 }` on its
    // top `describe`. The pool is configured to wait 15s for a connection (`client.ts`), which is longer than
    // Vitest's 5s default per-test budget, so a live test that is merely queueing behind the suites running
    // beside it fails as "Test timed out in 5000ms" — and `session.test.ts` deliberately opens `poolMax + 2`
    // connections while eight live files each hold their own pool. 20s outruns the acquisition wait without
    // hiding anything: a statement that truly hangs still ends on the pool's own 30s `statement_timeout`, and
    // a database that is down fails in the hook with the connection error, not here.
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["**/*.test.ts", "**/index.ts"],
    },
  },
});
