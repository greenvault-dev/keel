// createLifecycle: health and readiness over registered components, periodic tasks on base.every, and
// the ordered shutdown under a deadline.

import { type Cancel, type Clock, every as everyOnClock, sleep, withTimeout } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import type { BuildInfo } from "./build.ts";
import {
  COMPONENT_STATUSES,
  type Component,
  type ComponentReport,
  type ComponentStatus,
  type HealthReport,
  isReady,
  jsonResponse,
} from "./health.ts";
import {
  type PeriodicTask,
  type ProcessSurface,
  SHUTDOWN_PHASES,
  SHUTDOWN_SIGNALS,
  type ShutdownFailure,
  ShutdownFailures,
  type ShutdownPhase,
  type ShutdownSignal,
} from "./vocabulary.ts";

export interface Lifecycle {
  /** Adds a component to every health report. A name registered twice is a bug. */
  register(c: Component): void;
  /**
   * base.every underneath: single-flight, errors logged, stopped in "unready" before anything else. The
   * Cancel stops the timer and aborts the task's signal. Registered once shutdown has stopped the tasks,
   * the task never runs and a no-op Cancel comes back. A run that ignores its signal holds "unready" until
   * the deadline, so no later phase runs: a "flush" hook paired with the task (a final digest, say) is
   * skipped and the signal exits 1.
   */
  every(t: PeriodicTask): Cancel;
  /**
   * Adds a hook to a phase. Hooks of one phase start together and the phase ends when all have settled.
   * A hook added after its phase has begun, or once the deadline has passed, never runs: it is logged and
   * false comes back. A name used twice within a phase is a bug.
   */
  onShutdown(phase: ShutdownPhase, name: string, fn: () => Promise<void> | void): boolean;
  health(): Promise<HealthReport>;
  /** Always 200 while the process runs, draining included. */
  liveness(): Response;
  /** 200 while ready, 503 while draining or while a component that gates readiness has failed. */
  readiness(): Promise<Response>;
  readonly draining: boolean;
  /** The bound on the five phases, as configured; serve sizes its close grace within it. */
  readonly deadlineMs: number;
  /**
   * Turns readiness to 503 at once, waits drainDelayMs, then runs the phases in order under deadlineMs.
   * A failing hook does not stop later phases. Every call returns the one shutdown's outcome.
   */
  shutdown(reason: string): Promise<Result<void, ShutdownFailure>>;
  /**
   * Shuts down on the first SIGTERM or SIGINT and exits 0 on success, 1 on any failure or at the
   * deadline. Later signals of either kind are logged and ignored: each handler registers itself again,
   * so only the exit or the deadline ends the process. A periodic task run that ignores its AbortSignal
   * ends the process at the deadline with exit 1 and every phase after "unready" skipped, flush included.
   * Installing twice is a bug.
   */
  installSignalHandlers(p: ProcessSurface): void;
}

export interface LifecycleOptions {
  build: BuildInfo;
  clock: Clock;
  logger?: Logger;
  /** Time between readiness turning 503 and the first phase, for the router to stop sending requests. */
  drainDelayMs?: number;
  /** The bound on all five phases together. The drain delay is not part of it. */
  deadlineMs?: number;
  /** How long a component's status() may take before it counts as failed. */
  statusTimeoutMs?: number;
}

/** An estimate until the drain timing is measured behind a real load balancer. */
export const DEFAULT_DRAIN_DELAY_MS = 5_000;
/** An estimate; the orchestrator's grace period must exceed drainDelayMs plus deadlineMs. */
export const DEFAULT_DEADLINE_MS = 10_000;
/** An estimate: long enough for a local probe, short enough for a readiness poll. */
export const DEFAULT_STATUS_TIMEOUT_MS = 2_000;

interface Hook {
  readonly name: string;
  readonly fn: () => Promise<void> | void;
}

interface RunningTask {
  readonly name: string;
  readonly controller: AbortController;
  cancelTimer: Cancel;
}

const isComponentStatus = (v: unknown): v is ComponentStatus =>
  COMPONENT_STATUSES.some((s) => s === v);

const isThenable = (v: unknown): boolean =>
  typeof v === "object" && v !== null && typeof Reflect.get(v, "then") === "function";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isNonNegative = (ms: number): boolean => Number.isFinite(ms) && ms >= 0;

export function createLifecycle(o: LifecycleOptions): Lifecycle {
  const { build, clock } = o;
  const logger = o.logger ?? noopLogger;
  const drainDelayMs = o.drainDelayMs ?? DEFAULT_DRAIN_DELAY_MS;
  const deadlineMs = o.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const statusTimeoutMs = o.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;
  invariant(isNonNegative(drainDelayMs), "drainDelayMs must be a finite number of 0 or more");
  invariant(isNonNegative(deadlineMs) && deadlineMs > 0, "deadlineMs must be finite and positive");
  invariant(
    isNonNegative(statusTimeoutMs) && statusTimeoutMs > 0,
    "statusTimeoutMs must be finite and positive",
  );

  const startedAt = new Date(clock.now()).toISOString();
  const components = new Map<string, Component>();
  const hooks = new Map<ShutdownPhase, Hook[]>(SHUTDOWN_PHASES.map((p) => [p, []]));
  const tasks = new Set<RunningTask>();
  /** Every run not yet settled, of registered and of cancelled tasks alike; each removes itself. */
  const inflight = new Map<Promise<void>, string>();
  let draining = false;
  let tasksStopped = false;
  /** Index of the phase running or done; -1 before the first. */
  let phaseIndex = -1;
  let outcome: Promise<Result<void, ShutdownFailure>> | undefined;
  let signalsInstalled = false;

  /**
   * The component's detail as the wire carries it (a JSON round trip), or undefined when detail() is
   * absent, throws, is async, is not a plain object or cannot be written as JSON. Only the detail is lost.
   */
  const detailOf = (c: Component): Record<string, unknown> | undefined => {
    if (c.detail === undefined) return undefined;
    try {
      const raw: unknown = c.detail();
      if (isThenable(raw)) throw new TypeError("detail() must answer synchronously");
      const wire: unknown = JSON.parse(JSON.stringify(raw) ?? "null");
      if (!isRecord(wire)) throw new TypeError("detail() must answer a plain object");
      return wire;
    } catch (e) {
      logger.debug("lifecycle.component_detail_failed", { component: c.name, err: e });
      return undefined;
    }
  };

  /** Whether each component failed at its last probe, so a change is logged once and a repeat quietly. */
  const lastFailed = new Map<string, boolean>();

  /**
   * Logs a failure at warn when the component turns failed and at debug while it stays failed, so a
   * failing check shows in production logs without one line per health poll; a recovery is logged at info.
   */
  const noteStatus = (
    c: Component,
    failure: { event: string; fields?: Record<string, unknown> } | undefined,
  ): void => {
    const was = lastFailed.get(c.name) === true;
    lastFailed.set(c.name, failure !== undefined);
    if (failure === undefined) {
      if (was) logger.info("lifecycle.component_recovered", { component: c.name });
      return;
    }
    const fields = { component: c.name, gatesReadiness: c.gatesReadiness, ...failure.fields };
    if (was) logger.debug(failure.event, fields);
    else logger.warn(failure.event, fields);
  };

  const probe = async (c: Component): Promise<ComponentReport> => {
    let status: ComponentStatus = "failed";
    let failure: { event: string; fields?: Record<string, unknown> } | undefined;
    try {
      const r = await withTimeout(
        Promise.resolve().then(() => c.status()),
        statusTimeoutMs,
        { clock },
      );
      if (!r.ok) failure = { event: "lifecycle.component_timeout", fields: { statusTimeoutMs } };
      else if (isComponentStatus(r.value)) status = r.value;
      else
        failure = {
          event: "lifecycle.component_invalid_status",
          fields: { answered: typeof r.value },
        };
    } catch (e) {
      failure = { event: "lifecycle.component_failed", fields: { err: e } };
    }
    if (failure === undefined && status === "failed") {
      failure = { event: "lifecycle.component_reported_failed" };
    }
    noteStatus(c, failure);
    const report: ComponentReport = { status, gatesReadiness: c.gatesReadiness };
    const detail = detailOf(c);
    if (detail !== undefined) report.detail = detail;
    return report;
  };

  const health = async (): Promise<HealthReport> => {
    const entries = await Promise.all(
      [...components.values()].map(async (c) => [c.name, await probe(c)] as const),
    );
    const failed = entries.some(([, r]) => r.status === "failed");
    return {
      status: draining ? "draining" : failed ? "degraded" : "ok",
      version: build.version,
      commit: build.commit,
      startedAt,
      components: Object.fromEntries(entries),
    };
  };

  const stopTask = (t: RunningTask): void => {
    t.cancelTimer();
    t.controller.abort();
    tasks.delete(t);
  };

  const stopTasks = async (): Promise<void> => {
    tasksStopped = true;
    const count = tasks.size;
    // Deleting the entry being visited is safe while iterating a Set.
    for (const t of tasks) stopTask(t);
    // A task cancelled through its own Cancel may still have a run going: await every run in flight.
    await Promise.all(inflight.keys());
    logger.info("lifecycle.tasks_stopped", { count });
  };

  const runHook = async (phase: ShutdownPhase, h: Hook): Promise<boolean> => {
    try {
      await h.fn();
      return true;
    } catch (e) {
      logger.error("lifecycle.hook_failed", { phase, hook: h.name, err: e });
      return false;
    }
  };

  const run = async (reason: string): Promise<Result<void, ShutdownFailure>> => {
    draining = true;
    logger.info("lifecycle.shutdown_started", { reason, drainDelayMs, deadlineMs });
    if (drainDelayMs > 0) await sleep(drainDelayMs, { clock });
    const failed: string[] = [];
    let current: ShutdownPhase = "unready";
    let expired = false;
    const phases = async (): Promise<void> => {
      for (const [i, phase] of SHUTDOWN_PHASES.entries()) {
        // Past the deadline the outcome is decided; no later phase starts.
        if (expired) return;
        current = phase;
        phaseIndex = i;
        logger.info("lifecycle.phase", { phase });
        if (phase === "unready") await stopTasks();
        const list = [...(hooks.get(phase) ?? [])];
        const results = await Promise.all(list.map((h) => runHook(phase, h)));
        for (const [j, h] of list.entries()) if (results[j] !== true) failed.push(h.name);
      }
    };
    const r = await withTimeout(phases(), deadlineMs, { clock });
    if (!r.ok) {
      expired = true;
      // The outcome is decided: a hook added from now on, for any phase, is too late.
      phaseIndex = SHUTDOWN_PHASES.length - 1;
      // A task that ignores its signal holds unready until here; name the runs still going.
      const tasksRunning = [...new Set(inflight.values())];
      logger.error("lifecycle.deadline_exceeded", { phase: current, deadlineMs, tasksRunning });
      const held =
        tasksRunning.length > 0
          ? `; periodic task runs still going: ${tasksRunning.join(", ")} (a run that ignores its AbortSignal holds unready, so no later phase ran, flush included)`
          : "";
      return err(
        ShutdownFailures.make(
          "deadline_exceeded",
          `shutdown did not finish within ${deadlineMs} ms; it was in phase ${current}${held}`,
          { phase: current },
        ),
      );
    }
    if (failed.length > 0) {
      logger.info("lifecycle.shutdown_finished", { reason, ok: false, failed });
      return err(
        ShutdownFailures.make("hooks_failed", `shutdown hooks failed: ${failed.join(", ")}`, {
          failed,
        }),
      );
    }
    logger.info("lifecycle.shutdown_finished", { reason, ok: true });
    return ok();
  };

  const shutdown = (reason: string): Promise<Result<void, ShutdownFailure>> => {
    outcome ??= run(reason);
    return outcome;
  };

  return {
    register(c) {
      invariant(c.name.trim() !== "", "a component needs a name");
      invariant(!components.has(c.name), `component ${c.name} is registered twice`);
      components.set(c.name, c);
    },

    every(t) {
      invariant(t.name.trim() !== "", "a periodic task needs a name");
      if (tasksStopped) {
        logger.warn("lifecycle.task_refused", { task: t.name });
        return () => {};
      }
      const entry: RunningTask = {
        name: t.name,
        controller: new AbortController(),
        cancelTimer: () => {},
      };
      const tick = (): Promise<void> => {
        const p = (async () => t.run(entry.controller.signal))();
        const settled = p.then(
          () => {},
          () => {},
        );
        inflight.set(settled, t.name);
        void settled.then(() => inflight.delete(settled));
        return p;
      };
      entry.cancelTimer = everyOnClock(clock, t.intervalMs, tick, {
        immediate: t.immediate === true,
        onError: (e) => logger.error("lifecycle.task_failed", { task: t.name, err: e }),
      });
      tasks.add(entry);
      return () => stopTask(entry);
    },

    onShutdown(phase, name, fn) {
      const index = SHUTDOWN_PHASES.indexOf(phase);
      invariant(index >= 0, `unknown shutdown phase ${phase}`);
      invariant(name.trim() !== "", "a shutdown hook needs a name");
      const list = hooks.get(phase) ?? [];
      invariant(
        list.every((h) => h.name !== name),
        `shutdown hook ${name} is registered twice in ${phase}`,
      );
      if (index <= phaseIndex) {
        logger.warn("lifecycle.hook_too_late", { phase, hook: name });
        return false;
      }
      list.push({ name, fn });
      return true;
    },

    health,

    liveness: () => jsonResponse({ alive: true }, 200),

    async readiness() {
      if (draining) return jsonResponse({ status: "draining", ready: false }, 503);
      const report = await health();
      const ready = isReady(report);
      return jsonResponse({ status: report.status, ready }, ready ? 200 : 503);
    },

    get draining() {
      return draining;
    },

    deadlineMs,

    shutdown,

    installSignalHandlers(p) {
      invariant(!signalsInstalled, "installSignalHandlers is called twice");
      signalsInstalled = true;
      let handled = false;
      const onSignal = (signal: ShutdownSignal): void => {
        if (handled) {
          logger.warn("lifecycle.signal_ignored", { signal });
          return;
        }
        handled = true;
        logger.info("lifecycle.signal", { signal });
        shutdown(signal).then(
          (r) => p.exit(r.ok ? 0 : 1),
          (e: unknown) => {
            logger.error("lifecycle.shutdown_crashed", { err: e });
            p.exit(1);
          },
        );
      };
      // ProcessSurface.once removes a handler when it runs; registering again keeps a repeat of the same
      // signal from reaching the platform default, which would end the process mid-shutdown.
      const arm = (signal: ShutdownSignal): void =>
        p.once(signal, () => {
          arm(signal);
          onSignal(signal);
        });
      for (const signal of SHUTDOWN_SIGNALS) arm(signal);
    },
  };
}
