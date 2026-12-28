import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { AccessTokenVerifier } from "@scalevia/auth";
import type { Database } from "@scalevia/database";
import { AppModule } from "./app.module";
import { nestLogLevels, type ApiConfig } from "./config/api-config";
import type { ReadinessProbe } from "./health/readiness";
import { requestIdMiddleware } from "./http/request-context";

/** Minimal view of the Express application, so `@types/express` is not needed as a dependency. */
type ExpressLike = {
  disable?: (setting: string) => unknown;
  set?: (setting: string, value: unknown) => unknown;
};

/**
 * Everything the app needs that it does not create.
 *
 * `verifier` and `database` are required rather than optional on purpose. The alternative — booting without
 * them and having the guard fail every request — reads like an outage, and a third option, booting without
 * them and skipping the guard, is the vulnerability. Making the caller supply them is the only version where
 * an unwired API cannot start at all.
 */
export type ApiDependencies = {
  readonly config: ApiConfig;
  readonly probes: readonly ReadinessProbe[];
  readonly verifier: AccessTokenVerifier;
  readonly database: Database;
};

/**
 * Builds the application without listening, so a test can talk to it over real HTTP on port 0.
 *
 * CORS, the body limit and `x-powered-by` are set here rather than per route: a later controller that
 * forgets them would otherwise be a finding rather than an impossibility.
 */
export const createApiApp = async (deps: ApiDependencies): Promise<NestExpressApplication> => {
  const { config } = deps;
  const app = (await NestFactory.create(
    AppModule.forRoot({
      config,
      probes: deps.probes,
      startedAt: performance.now(),
      verifier: deps.verifier,
      database: deps.database,
    }),
    // `cors: false` because Nest's default mirrors the request origin, and the allowlist below is the one
    // that should decide. Options accepted here are narrower than the exported logger type, hence the cast.
    { logger: nestLogLevels(config.logLevel), cors: false },
  )) as unknown as NestExpressApplication;

  // Before routing, so a 404 and a body the JSON parser rejected still carry an id the user can quote.
  app.use(requestIdMiddleware(config.requestIdHeader));

  app.enableCors({
    origin: config.allowedOrigins.length > 0 ? [...config.allowedOrigins] : false,
    // A wildcard origin and credentialed requests cannot both be true; the browser would reject the
    // response either way, so the combination is refused instead of configured.
    credentials: !config.allowedOrigins.includes("*"),
    allowedHeaders: ["content-type", "authorization", config.requestIdHeader],
    exposedHeaders: [config.requestIdHeader],
    maxAge: 600,
  });

  app.useBodyParser("json", { limit: config.bodyLimitBytes });
  app.useBodyParser("urlencoded", { extended: true, limit: config.bodyLimitBytes });

  const server = app.getHttpAdapter().getInstance() as ExpressLike;
  server.disable?.("x-powered-by");
  if (config.trustProxy) server.set?.("trust proxy", true);

  app.enableShutdownHooks();
  return app;
};

export const startApi = async (deps: ApiDependencies): Promise<NestExpressApplication> => {
  const app = await createApiApp(deps);
  await app.listen(deps.config.port, deps.config.host);
  return app;
};

export type ShutdownTarget = {
  readonly stop: () => Promise<unknown>;
  readonly release: () => Promise<unknown>;
};

export type Shutdown = {
  readonly run: (reason: string) => Promise<"ran" | "skipped">;
};

/**
 * Stops the listener before releasing the pool, and ignores every signal after the first.
 *
 * The order is the point: if the pool went first, an in-flight request would fail on its next query instead
 * of being drained. Running once is the other half — a user pressing Ctrl-C twice must not close the same
 * pool twice, and a second signal arriving mid-drain is not a fresh shutdown.
 */
export const createShutdown = (
  target: ShutdownTarget,
  notify: (message: string) => void = () => {},
): Shutdown => {
  let phase: "open" | "stopping" = "open";
  return {
    run: async (reason: string) => {
      if (phase !== "open") return "skipped";
      phase = "stopping";
      notify(`${reason}: stopping`);
      try {
        await target.stop();
      } finally {
        await target.release();
      }
      return "ran";
    },
  };
};
