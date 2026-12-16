// Bounded runs: a command in its own group with a host deadline, an abort signal and a line callback that
// can stop it early. Whatever ends the run, the whole group is stopped, so nothing is left behind.
// boundedExec is the real Exec seam on top of it.
import { constants } from "node:os";
import type { Readable } from "node:stream";
import type { Clock } from "@keel-kit/base";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { type ProcFailure, ProcFailures } from "./failures.ts";
import { killGroup } from "./kill.ts";
import { pipedLeader } from "./launcher.ts";
import { LineSplitter, LineTail } from "./lines.ts";
import { type ChildExit, spawnGroup } from "./spawn.ts";

export interface ExecOptions {
  /** Default EXEC_DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Laid over the Exec's own environment. */
  env?: Record<string, string>;
  cwd?: string;
}

export interface ExecOutput {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs a command to completion and never rejects for an expected outcome: a timeout is code 124, a
 * command that cannot start is code 127, and a child ended by a signal is 128 plus the signal number.
 */
export type Exec = (cmd: string, args: readonly string[], o?: ExecOptions) => Promise<ExecOutput>;

/** The exit codes an Exec reports for outcomes that are not the child's own, as shells and timeout(1) do. */
export const EXEC_EXIT = { timedOut: 124, cannotStart: 127 } as const;
/** An Exec call's deadline when the caller names none. */
export const EXEC_DEFAULT_TIMEOUT_MS = 60_000;
/** How long a bounded run's group has after TERM before KILL, unless the run names its own. An estimate. */
export const DEFAULT_GRACE_MS = 2000;
/** How many output lines a bounded run keeps as its tail, unless the run names its own. */
export const DEFAULT_TAIL_LINES = 50;
/** How long a run waits for its output to close once its group is gone. An estimate, see the notes. */
export const DRAIN_MS = 1000;

export type LineVerdict = "continue" | "abort";

export interface RunBoundedOptions {
  /** The host deadline; the group is stopped when it passes. Infinity means none. */
  timeoutMs: number;
  /** The child's whole environment. */
  env: Record<string, string>;
  clock: Clock;
  cwd?: string;
  /** Stops the run; one already aborted is `aborted` before anything starts. */
  signal?: AbortSignal;
  /** Called with every complete line of stdout and stderr, in arrival order, without its line break. */
  onLine?: (line: string) => LineVerdict;
  /** Default DEFAULT_GRACE_MS. */
  graceMs?: number;
  /** Default DEFAULT_TAIL_LINES. */
  tailLines?: number;
  /** Stream lines without retaining the full output of a long-lived command. */
  streamOnly?: boolean;
  /** Keep a group leader alive to stop the command even if this process dies. */
  guardOwner?: boolean;
}

export interface BoundedRun {
  /** The exit code; 128 plus the signal number when a signal ended the child. */
  code: number;
  stdout: string;
  stderr: string;
  /** The deadline passed and the group was stopped. */
  timedOut: boolean;
  /** The signal or a line callback stopped the run. */
  aborted: boolean;
  /** The last lines of stdout and stderr together, in arrival order. */
  tail: string[];
}

/** 128 plus the signal number, as a shell reports a child ended by a signal. */
export function exitCodeOf(exit: ChildExit): number {
  if (exit.code !== null) return exit.code;
  const n = exit.signal === null ? undefined : constants.signals[exit.signal];
  return 128 + (n ?? 0);
}

function closed(stream: Readable | null): Promise<void> {
  if (stream === null || stream.destroyed || stream.readableEnded) return Promise.resolve();
  return new Promise((resolve) => {
    stream.once("close", () => resolve());
  });
}

function guarded(cmd: string, args: string[], o: RunBoundedOptions) {
  const leader = pipedLeader(cmd);
  if (!leader)
    return err(ProcFailures.make("spawn_failed", "Group leader could not start", { cmd }));
  const exited = leader
    .run({ cmd, args, env: o.env, ...(o.cwd === undefined ? {} : { cwd: o.cwd }), outFds: [4, 5] })
    .then(async (ready) => {
      if ("error" in ready) return { code: EXEC_EXIT.cannotStart, signal: null };
      const end = await leader.exited;
      return end ?? { code: 1, signal: null };
    });
  return ok({ pgid: leader.pid, stdout: leader.stdout, stderr: leader.stderr, exited });
}

/**
 * Runs cmd in its own process group with stdin closed. The run ends when the child exits, the deadline
 * passes (`timedOut`), the signal aborts, or onLine answers "abort" (`aborted`); in every case the rest of
 * the group is stopped (TERM, grace, KILL) before it resolves. Errors: `aborted` when the signal was
 * already aborted, `spawn_failed` when the program cannot start. A line callback that throws is a bug: the
 * group is stopped and the promise rejects with that error.
 */
export function runBounded(
  cmd: string,
  args: string[],
  o: RunBoundedOptions,
): Promise<Result<BoundedRun, ProcFailure>> {
  invariant(o.timeoutMs > 0, `timeoutMs must be positive, got ${o.timeoutMs}`);
  if (o.signal?.aborted === true) {
    return Promise.resolve(
      err(ProcFailures.make("aborted", "the run was aborted before it started")),
    );
  }
  const spawned = o.guardOwner
    ? guarded(cmd, args, o)
    : spawnGroup(cmd, args, {
        env: o.env,
        stdio: ["ignore", "pipe", "pipe"],
        ...(o.cwd === undefined ? {} : { cwd: o.cwd }),
      });
  if (!spawned.ok) return Promise.resolve(spawned);
  const child = spawned.value;
  const graceMs = o.graceMs ?? DEFAULT_GRACE_MS;
  const tailLines = o.tailLines ?? DEFAULT_TAIL_LINES;
  const tail = new LineTail(tailLines);
  let timedOut = false;
  let aborted = false;
  let thrown: { readonly error: unknown } | undefined;
  let stopping: Promise<unknown> | undefined;

  const stop = (): void => {
    stopping ??= killGroup(child.pgid, { graceMs, clock: o.clock });
  };
  const onLine = (line: string): void => {
    tail.push(line);
    if (o.onLine === undefined || stopping !== undefined) return;
    try {
      if (o.onLine(line) === "abort") {
        aborted = true;
        stop();
      }
    } catch (error) {
      thrown ??= { error };
      stop();
    }
  };
  const out = { lines: new LineSplitter(onLine), text: "" };
  const errs = { lines: new LineSplitter(onLine), text: "" };
  for (const [stream, s] of [
    [child.stdout, out],
    [child.stderr, errs],
  ] as const) {
    stream?.on("data", (c: Buffer) => {
      const chunk = s.lines.push(c);
      if (!o.streamOnly) s.text += chunk;
    });
    stream?.on("end", () => {
      const last = s.lines.end();
      if (!o.streamOnly) s.text += last;
    });
  }

  const cancelTimer = o.clock.setTimeout(() => {
    if (stopping !== undefined) return;
    timedOut = true;
    stop();
  }, o.timeoutMs);
  const onAbort = (): void => {
    if (stopping !== undefined) return;
    aborted = true;
    stop();
  };
  o.signal?.addEventListener("abort", onAbort, { once: true });

  return (async () => {
    const exit = await child.exited;
    cancelTimer();
    o.signal?.removeEventListener("abort", onAbort);
    // The leader is gone; whatever it left in its group goes too.
    stop();
    await stopping;
    const drained = Promise.all([closed(child.stdout), closed(child.stderr)]);
    const late = await new Promise<boolean>((resolve) => {
      const cancel = o.clock.setTimeout(() => resolve(true), DRAIN_MS);
      void drained.then(() => {
        cancel();
        resolve(false);
      });
    });
    if (late) {
      // Something outside the group holds the output open; stop reading it.
      child.stdout?.destroy();
      child.stderr?.destroy();
      const finalOut = out.lines.end(),
        finalErr = errs.lines.end();
      if (!o.streamOnly) {
        out.text += finalOut;
        errs.text += finalErr;
      }
    }
    if (thrown !== undefined) throw thrown.error;
    return ok({
      code: exitCodeOf(exit),
      stdout: out.text,
      stderr: errs.text,
      timedOut,
      aborted,
      tail: tail.snapshot(),
    });
  })();
}

/**
 * The real Exec: runBounded with stdin closed. Each call's env is laid over deps.env; its deadline is
 * timeoutMs or EXEC_DEFAULT_TIMEOUT_MS. A timeout reports EXEC_EXIT.timedOut with the output so far, a
 * command that cannot start EXEC_EXIT.cannotStart with the reason on stderr.
 */
export function boundedExec(deps: { clock: Clock; env: Record<string, string> }): Exec {
  return async (cmd, args, o) => {
    const run = await runBounded(cmd, [...args], {
      timeoutMs: o?.timeoutMs ?? EXEC_DEFAULT_TIMEOUT_MS,
      env: { ...deps.env, ...o?.env },
      clock: deps.clock,
      ...(o?.cwd === undefined ? {} : { cwd: o.cwd }),
    });
    if (!run.ok) return { code: EXEC_EXIT.cannotStart, stdout: "", stderr: run.error.message };
    const { code, stdout, stderr, timedOut } = run.value;
    return { code: timedOut ? EXEC_EXIT.timedOut : code, stdout, stderr };
  };
}
