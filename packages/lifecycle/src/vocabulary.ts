// The shutdown vocabulary: phases, failures, signals, the process seam and the periodic task.

import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/** The phases, in the order shutdown runs them, after the readiness drain delay. */
export const SHUTDOWN_PHASES = [
  "unready",
  "stop-accepting",
  "close-connections",
  "flush",
  "close-resources",
] as const;
export type ShutdownPhase = (typeof SHUTDOWN_PHASES)[number];
export const ShutdownPhaseSchema: z.ZodType<ShutdownPhase> = z.enum(SHUTDOWN_PHASES);

export const ShutdownFailures: Failures<{
  hooks_failed: { failed: string[] };
  deadline_exceeded: { phase: ShutdownPhase };
}> = defineFailures({
  hooks_failed: z.object({ failed: z.array(z.string()) }),
  deadline_exceeded: z.object({ phase: ShutdownPhaseSchema }),
});
export type ShutdownFailure = FailureOf<typeof ShutdownFailures>;

/** The signals a server shuts down on. */
export const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;
export type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

/**
 * The process seam (`process`): signals in, the exit code out. `once` registers a handler that runs on the
 * next delivery of sig and is then removed; a later delivery with no handler gets the platform's default,
 * which ends the process. `exit` ends the process with code.
 */
export interface ProcessSurface {
  once(sig: ShutdownSignal, fn: () => void): void;
  exit(code: number): void;
}

/**
 * Work that runs every intervalMs (first after one interval, or at once with immediate). Runs never
 * overlap. signal is aborted when the task is cancelled or shutdown stops it. Shutdown awaits a run in
 * flight in "unready", before any hook: a run that ignores the signal holds the shutdown until the deadline,
 * and then no later phase runs. Pass the signal on, or bound the run yourself.
 */
export interface PeriodicTask {
  name: string;
  intervalMs: number;
  immediate?: boolean;
  run(signal: AbortSignal): Promise<void>;
}
