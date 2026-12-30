import { Module, type DynamicModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import type { AccessTokenVerifier } from "@scalevia/auth";
import type { Database } from "@scalevia/database";
import type { ApiConfig } from "./config/api-config";
import { ApiExceptionFilter } from "./http/api-exception.filter";
import { APP_CONFIG, AUTH_VERIFIER, DATABASE_HANDLE, READINESS_PROBES, STARTED_AT } from "./http/tokens";
import { AuthController } from "./auth/auth.controller";
import { SessionGuard } from "./auth/session.guard";
import { WorkspaceGuard } from "./auth/workspace";
import { LeadsController } from "./leads/leads.controller";
import { CampaignsController } from "./campaigns/campaigns.controller";
import { HealthController } from "./health/health.controller";
import type { ReadinessProbe } from "./health/readiness";

export type AppModuleOptions = {
  readonly config: ApiConfig;
  readonly probes: readonly ReadinessProbe[];
  readonly startedAt: number;
  readonly verifier: AccessTokenVerifier;
  readonly database: Database;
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
      controllers: [HealthController, AuthController, LeadsController, CampaignsController],
      providers: [
        { provide: APP_CONFIG, useValue: options.config },
        { provide: READINESS_PROBES, useValue: options.probes },
        { provide: STARTED_AT, useValue: options.startedAt },
        { provide: AUTH_VERIFIER, useValue: options.verifier },
        { provide: DATABASE_HANDLE, useValue: options.database },
        { provide: APP_FILTER, useValue: new ApiExceptionFilter() },
        // Bound here rather than on each controller, because a guard nobody remembered to write is the
        // common way an endpoint ends up public. `useClass` rather than `useValue` so its injected
        // verifier and database come from this module's own providers.
        { provide: APP_GUARD, useClass: SessionGuard },
        // Order is load-bearing: Nest runs `APP_GUARD` providers in registration order, and this one reads
        // the principal the session guard attached. Swapping them makes every tenant route answer 401 for a
        // request that has no session to scope — correct-looking, and it would hide the real refusal.
        { provide: APP_GUARD, useClass: WorkspaceGuard },
      ],
    };
  }
}
