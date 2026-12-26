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
