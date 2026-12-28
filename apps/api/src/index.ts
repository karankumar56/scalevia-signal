export {
  createApiApp,
  createShutdown,
  startApi,
  type ApiDependencies,
  type Shutdown,
  type ShutdownTarget,
} from "./bootstrap";
export { AppModule, type AppModuleOptions } from "./app.module";
export {
  ApiConfigError,
  loadApiConfig,
  nestLogLevels,
  type ApiConfig,
  type LogLevel,
  type NodeEnv,
} from "./config/api-config";
export { HealthController, type LiveStatus, type ReadyStatus } from "./health/health.controller";
export {
  failureCode,
  PROBE_TIMEOUT_MS,
  runProbes,
  type ProbeCheck,
  type ReadinessProbe,
  type ReadinessResult,
} from "./health/readiness";
export { ApiExceptionFilter } from "./http/api-exception.filter";
export {
  describeForLog,
  INTERNAL_MESSAGE,
  redact,
  toErrorEnvelope,
  type ErrorBody,
  type ErrorCode,
  type ErrorEnvelope,
  type FieldProblem,
} from "./http/error-envelope";
export {
  requestIdMiddleware,
  resolveRequestId,
  type RequestIdentity,
  type RequestWithId,
} from "./http/request-context";
export { APP_CONFIG, AUTH_VERIFIER, DATABASE_HANDLE, READINESS_PROBES, STARTED_AT } from "./http/tokens";
export {
  AuthController,
  type MeResponse,
  type WorkspaceEntry,
  type WorkspaceListResponse,
} from "./auth/auth.controller";
export {
  CurrentPrincipal,
  isPublicHandler,
  Public,
  type Principal,
  type RequestWithPrincipal,
} from "./auth/principal";
export { SessionGuard } from "./auth/session.guard";
export {
  actionFor,
  CurrentWorkspace,
  toGrantedWorkspace,
  WorkspaceGuard,
  workspaceFrom,
  type GrantedWorkspace,
  type RequestWithWorkspace,
  type WorkspaceAction,
} from "./auth/workspace";
export {
  LeadsController,
  type LeadListResponse,
  type LeadResponse,
} from "./leads/leads.controller";
export { addManualLead, listGrantedLeads, type LeadFilter } from "./leads/leads.service";
