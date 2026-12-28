/**
 * Injection tokens for the API's providers.
 *
 * Explicit tokens rather than class-based injection because the test runner transforms TypeScript with
 * esbuild, which does not emit the `design:paramtypes` metadata Nest needs to resolve constructor
 * parameters by type. Everything in this app therefore names what it wants.
 */
export const APP_CONFIG = Symbol("api.config");
export const READINESS_PROBES = Symbol("api.readinessProbes");
export const STARTED_AT = Symbol("api.startedAt");

/**
 * The token verifier and the database handle are dependencies of the guard, not of a controller, so they
 * are injected at the two places that need them rather than wrapped in a service. A symbol per thing keeps
 * `SessionGuard` resolvable without `design:paramtypes`, and it means a module that forgot to supply one
 * fails at startup with the token's name in the error instead of silently holding `undefined`.
 */
export const AUTH_VERIFIER = Symbol("api.authVerifier");
export const DATABASE_HANDLE = Symbol("api.database");
