import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { closeDatabase, createDatabase, probeDatabase } from "@scalevia/database";
import { createShutdown, startApi } from "./bootstrap";
import { loadApiConfig } from "./config/api-config";
import { describeForLog } from "./http/error-envelope";
import type { ReadinessProbe } from "./health/readiness";

const logger = new Logger("api");

/**
 * Process entry point.
 *
 * `process.env` is read here and nowhere else in the app: the configuration modules take an object, so a
 * test can supply one without touching the environment of the whole process.
 */
const main = async (): Promise<void> => {
  const config = loadApiConfig(process.env);
  const database = createDatabase(process.env);
  const probes: readonly ReadinessProbe[] = [
    { name: "database", check: () => probeDatabase(database) },
  ];
  const app = await startApi({ config, probes });

  logger.log(`${config.service} ${config.version} listening on ${await app.getUrl()}`);

  const shutdown = createShutdown(
    { stop: () => app.close(), release: () => closeDatabase(database) },
    (message) => logger.log(message),
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void shutdown
        .run(signal)
        .then(() => process.exit(0))
        .catch((error: unknown) => {
          // A pool that will not close is worth a non-zero exit: a process manager should see the failure.
          logger.error(`shutdown failed: ${describeForLog(error)}`);
          process.exit(1);
        });
    });
  }
};

void main().catch((error: unknown) => {
  // Redacted because a driver or config error can quote the connection string it was handed, and this
  // message is going to a terminal that may be recorded.
  logger.error(describeForLog(error));
  process.exitCode = 1;
});
