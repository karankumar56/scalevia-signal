import { Module, type DynamicModule } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import type { ApiConfig } from "./config/api-config";
import { ApiExceptionFilter } from "./http/api-exception.filter";
import { APP_CONFIG, READINESS_PROBES, STARTED_AT } from "./http/tokens";
import { HealthController } from "./health/health.controller";
import type { ReadinessProbe } from "./health/readiness";

export type AppModuleOptions = {
  readonly config: ApiConfig;
  readonly probes: readonly ReadinessProbe[];
  readonly startedAt: number;
};

/**
 * `forRoot` rather than reading `process.env` inside a provider factory.
 *
 * The API has to start against a database and a probe set chosen by the caller — tests need to see a
 * degraded readiness response without killing a real connection, and the desktop/worker entry points will
 * need the same. Reading the environment inside the module would make both of those impossible to exercise.
 */
@Module({})
export class AppModule {
  static forRoot(options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [
        { provide: APP_CONFIG, useValue: options.config },
        { provide: READINESS_PROBES, useValue: options.probes },
        { provide: STARTED_AT, useValue: options.startedAt },
        { provide: APP_FILTER, useValue: new ApiExceptionFilter() },
      ],
    };
  }
}
