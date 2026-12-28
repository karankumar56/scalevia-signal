import { Controller, Get, Header, Inject, Res } from "@nestjs/common";
import type { ApiConfig } from "../config/api-config";
import { APP_CONFIG, READINESS_PROBES, STARTED_AT } from "../http/tokens";
import { Public } from "../auth/principal";
import { runProbes, type ProbeCheck, type ReadinessProbe } from "./readiness";

export type LiveStatus = {
  readonly status: "ok";
  readonly service: string;
  readonly version: string;
  readonly uptimeMs: number;
};

export type ReadyStatus = {
  readonly status: "ok" | "degraded";
  readonly service: string;
  readonly checks: readonly ProbeCheck[];
};

type ResponseLike = { status: (code: number) => { json: (body: unknown) => unknown } };

/**
 * The only public controller.
 *
 * Liveness and readiness are what a load balancer and an orchestrator poll, and neither can hold a session.
 * Saying so here is safe precisely because the guard is global: everything added later is private until
 * somebody writes this decorator, so a new health-like route cannot inherit openness by being nearby.
 */
@Public()
@Controller()
export class HealthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: ApiConfig,
    @Inject(READINESS_PROBES) private readonly probes: readonly ReadinessProbe[],
    @Inject(STARTED_AT) private readonly startedAt: number,
  ) {}

  /**
   * Liveness only: it answers "is this process running" and consults nothing external, so a database
   * outage cannot make an orchestrator restart every API instance at once.
   */
  @Get("health")
  @Header("cache-control", "no-store")
  live(): LiveStatus {
    return {
      status: "ok",
      service: this.config.service,
      version: this.config.version,
      uptimeMs: Math.max(0, Math.round(performance.now() - this.startedAt)),
    };
  }

  /**
   * Readiness. Degraded answers 503 rather than 200 with bad news inside, because every load balancer and
   * container platform this will run behind decides on the status code.
   *
   * The response names which dependency failed and how, never why: the reason arrives as a driver error
   * that quotes the host, port and sometimes the password.
   */
  @Get("ready")
  @Header("cache-control", "no-store")
  async ready(@Res() response: ResponseLike): Promise<void> {
    const result = await runProbes(this.probes);
    response.status(result.status === "ok" ? 200 : 503).json({
      status: result.status,
      service: this.config.service,
      checks: result.checks,
    } satisfies ReadyStatus);
  }
}
