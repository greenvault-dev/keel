// lifecycle (neutral): the health and readiness contract, the ordered shutdown under a deadline, and the
// one definition of PeriodicTask, registered through Lifecycle.every.

export {
  COMPONENT_STATUSES,
  type Component,
  type ComponentReport,
  type ComponentStatus,
  ComponentStatusSchema,
  HEALTH_STATUSES,
  type HealthReport,
  type HealthStatus,
  HealthStatusSchema,
  healthReportSchema,
  healthResponse,
  isReady,
} from "./health.ts";
export {
  createLifecycle,
  DEFAULT_DEADLINE_MS,
  DEFAULT_DRAIN_DELAY_MS,
  DEFAULT_STATUS_TIMEOUT_MS,
  type Lifecycle,
  type LifecycleOptions,
} from "./lifecycle.ts";
export {
  type PeriodicTask,
  type ProcessSurface,
  SHUTDOWN_PHASES,
  SHUTDOWN_SIGNALS,
  type ShutdownFailure,
  ShutdownFailures,
  type ShutdownPhase,
  ShutdownPhaseSchema,
  type ShutdownSignal,
} from "./vocabulary.ts";
