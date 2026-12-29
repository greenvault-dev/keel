// runGated: the bin's body. Takes the pool's lock (or none inside a gated run), starts the command as the
// leader of its own process group, forwards the terminal's signals to that group and gives the lock back
// on every way out it can see. Under SIGKILL the recorded child keeps the lock until it exits.

import { dirname } from "node:path";
import { type Cancel, type Clock, systemClock } from "@keel-kit/base";
import { ensurePrivateDir, ignoredPathVariables } from "@keel-kit/base/paths";
import { acquire, describeHolder, type LockErrno, type LockHandle } from "@keel-kit/file-lock";
import { type Logger, noopLogger } from "@keel-kit/log";
import {
  type Child,
  type Exec,
  exitCodeOf,
  type KillGroupOptions,
  type KillGroupOutcome,
  killGroup,
  type SpawnGroup,
  spawnGroup,
} from "@keel-kit/proc";
import { parseGateArgs, USAGE } from "./args.ts";
import { GATE_ENV } from "./env.ts";
import { gateLabel } from "./label.ts";
import { gateLockPath, poolKey } from "./pool.ts";

/**
 * The signals a gate forwards to its command's group. The command leads its own session, so the terminal's
 * Ctrl-C, Ctrl-\ and hang-up reach only the gate. Job-control stops (Ctrl-Z) are not forwarded: they stop
 * the gate alone, while the command runs on and keeps the lock.
 */
export const GATE_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
export type GateSignal = (typeof GATE_SIGNALS)[number];

/**
 * How long the command's group has after a forwarded signal, and after its leader exits, before the gate
 * sends TERM; KILL follows after one more GATE_GRACE_MS. An estimate with headroom: a Vitest 5 run of 24
 * files left its group within 0.1 s of a forwarded SIGINT or SIGTERM.
 */
export const GATE_GRACE_MS = 5000;

/** Stops a process group: TERM, graceMs, then KILL. proc's killGroup has this shape. */
export type KillGroup = (pgid: number, o: KillGroupOptions) => Promise<KillGroupOutcome>;

export interface RunGatedDeps {
  /** keel's machine roots; the lock goes under `<state>/test-gate/`. */
  readonly paths: { readonly state: string; readonly cache: string };
  /** Default: proc's spawnGroup. */
  readonly spawn?: SpawnGroup;
  /** Stops the command's group (after a forwarded signal's grace, and after the leader exits). Default:
   * proc's killGroup. A fake spawn needs a fake killGroup too, or real signals reach its pgid. */
  readonly killGroup?: KillGroup;
  /** Runs git for poolKey. Default: poolKey's own (proc's boundedExec). */
  readonly exec?: Exec;
  readonly logger?: Logger;
  /** The environment the command inherits and the gate reads GATE_ENV from. Default: process.env. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Where the command runs and whose repository picks the pool. Default: process.cwd(). */
  readonly cwd?: string;
  /** Default: the system clock. */
  readonly clock?: Clock;
  /** Default GATE_GRACE_MS. */
  readonly graceMs?: number;
  /** How often a waiting gate tries the lock again. Default: file-lock's. */
  readonly pollMs?: number;
  /** Subscribes to one of the gate's own signals. Default: process.on, undone with process.off. */
  readonly onSignal?: (sig: GateSignal, cb: () => void) => Cancel;
  /** Where the gate's own lines go: usage, waiting, warnings. Default: process.stderr. */
  readonly stderr?: (line: string) => void;
}

function processSignal(sig: GateSignal, cb: () => void): Cancel {
  process.on(sig, cb);
  return () => {
    process.off(sig, cb);
  };
}

function definedEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  return out;
}

/** 128 + n for the gate's own signal n, as proc reports a child ended by it. */
function signalCode(sig: GateSignal): number {
  return exitCodeOf({ code: null, signal: sig });
}

/**
 * Watches the gate's signals for the whole run. Before the command starts a signal ends the wait for the
 * lock; afterwards it is forwarded to the command's group. After graceMs the group is stopped with TERM,
 * then KILL after one more graceMs; a second signal sends KILL at once.
 */
class Signals {
  readonly abort = new AbortController();
  received: GateSignal | undefined;
  private child: Child | undefined;
  private count = 0;
  private stopping: Promise<unknown> | undefined;
  private readonly cancels: Cancel[];
  private timer: Cancel | undefined;
  private readonly clock: Clock;
  private readonly graceMs: number;
  private readonly logger: Logger;
  private readonly kill: KillGroup;

  constructor(
    on: (sig: GateSignal, cb: () => void) => Cancel,
    o: { clock: Clock; graceMs: number; logger: Logger; kill: KillGroup },
  ) {
    this.clock = o.clock;
    this.graceMs = o.graceMs;
    this.logger = o.logger;
    this.kill = o.kill;
    this.cancels = GATE_SIGNALS.map((sig) => on(sig, () => this.onSignal(sig)));
  }

  private onSignal(sig: GateSignal): void {
    this.received ??= sig;
    this.count += 1;
    this.logger.info("gate_signal", { signal: sig });
    this.abort.abort();
    if (this.child !== undefined) this.forward(sig);
  }

  private forward(sig: GateSignal): void {
    const child = this.child;
    if (child === undefined) return;
    if (this.count > 1) {
      child.signal("SIGKILL");
      return;
    }
    child.signal(sig);
    this.timer ??= this.clock.setTimeout(() => {
      this.logger.warn("gate_escalated", { pgid: child.pgid });
      this.stopping ??= this.kill(child.pgid, { graceMs: this.graceMs, clock: this.clock });
    }, this.graceMs);
  }

  attach(child: Child): void {
    this.child = child;
    if (this.received !== undefined) this.forward(this.received);
  }

  /** Waits for a stop that a signal started, so the gate does not return while it still runs. */
  async settle(): Promise<void> {
    this.timer?.();
    await this.stopping;
  }

  dispose(): void {
    this.timer?.();
    for (const cancel of this.cancels) cancel();
  }
}

/**
 * Runs the bin's command line: `[--pool <name> | --pool global] [--keep-dashes] [--] <command> [args...]`. Takes the pool's
 * lock (by default the repository's, from poolKey), records the command's pid in it, and runs the command
 * with GATE_ENV=1 as the leader of a new process group. Inside a gated run (GATE_ENV is "1") it runs the
 * command without the lock, so a nested gate never waits on its parent. A lock that cannot be used, or a
 * pool that cannot be worked out, is reported and the command runs without the lock. Returns the command's
 * exit code, 128 + n when it ended by signal n or the gate received signal n, 127 when it cannot start, 2
 * for a usage error.
 */
export async function runGated(argv: readonly string[], deps: RunGatedDeps): Promise<number> {
  const say = deps.stderr ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const parsed = parseGateArgs(argv);
  if (parsed.kind === "help") {
    say(USAGE);
    return 0;
  }
  if (parsed.kind === "usage") {
    say(`keel-test-gate: ${parsed.message}`);
    say(USAGE);
    return 2;
  }
  const { command, args } = parsed;
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const logger = deps.logger ?? noopLogger;
  const clock = deps.clock ?? systemClock();
  const graceMs = deps.graceMs ?? GATE_GRACE_MS;
  const spawn = deps.spawn ?? spawnGroup;
  const kill = deps.killGroup ?? killGroup;
  const signals = new Signals(deps.onSignal ?? processSignal, { clock, graceMs, logger, kill });
  let handle: LockHandle | undefined;
  try {
    const nested = env[GATE_ENV] === "1";
    let gated = nested;
    if (nested) {
      logger.info("gate_nested", {});
    } else {
      // keelPaths skips a relative or empty-looking root; say so, or the lock moves without a word.
      for (const { name, value } of ignoredPathVariables(env, ["state"])) {
        logger.warn("gate_path_ignored", { name });
        say(
          `keel-test-gate: ignoring ${name}=${value}, which is not an absolute path; the lock goes under ${deps.paths.state}`,
        );
      }
      const pool = await choosePool(parsed.pool, cwd, deps.exec, logger, say);
      if (pool !== undefined) {
        const path = gateLockPath(deps.paths, pool);
        const taken = await take(path, gateLabel(command, args, cwd), {
          clock,
          logger,
          signals,
          say,
          deps,
        });
        if (taken.kind === "aborted") return signalCode(signals.received ?? "SIGINT");
        if (taken.kind === "unusable") {
          logger.warn("gate_unusable", { path, reason: taken.reason, errno: taken.errno });
          say(
            `keel-test-gate: the lock at ${path} cannot be used (${taken.errno ?? taken.reason}); running without it`,
          );
        } else {
          handle = taken.handle;
          gated = true;
        }
      }
    }
    if (signals.received !== undefined) return signalCode(signals.received);
    const started = spawn(command, args, {
      cwd,
      env: gated ? { ...definedEnv(env), [GATE_ENV]: "1" } : definedEnv(env),
      stdio: "inherit",
    });
    if (!started.ok) {
      logger.warn("gate_spawn_failed", { command });
      say(`keel-test-gate: ${started.error.message}`);
      return 127;
    }
    const child = started.value;
    handle?.setChild(child.pid);
    signals.attach(child);
    const exit = await child.exited;
    await signals.settle();
    // The leader is gone; whatever it left running in its group is stopped before the lock goes back.
    await kill(child.pgid, { graceMs, clock });
    const received = signals.received;
    const code = received === undefined ? exitCodeOf(exit) : signalCode(received);
    if (received !== undefined && exit.code !== null && exit.code !== code)
      // The command handled the signal and chose its own code; the gate reports the signal, so name both.
      say(
        `keel-test-gate: the command exited with ${exit.code} after ${String(received)}; exiting with ${code}`,
      );
    logger.info("gate_exit", { code });
    return code;
  } finally {
    signals.dispose();
    handle?.release();
  }
}

/** The named pool, else the repository's; undefined (reported) when poolKey fails, so the run goes ungated. */
async function choosePool(
  named: string | undefined,
  cwd: string,
  exec: Exec | undefined,
  logger: Logger,
  say: (line: string) => void,
): Promise<string | undefined> {
  if (named !== undefined) return named;
  try {
    return await poolKey(cwd, exec === undefined ? undefined : { exec });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    logger.warn("gate_pool_unknown", { cwd, message });
    say(
      `keel-test-gate: cannot tell which repository ${cwd} is (${message}); running without a lock`,
    );
    return undefined;
  }
}

type Taken =
  | { readonly kind: "held"; readonly handle: LockHandle }
  /** reason is the owner's failure kind (base's PathFailure, file-lock's LockFailure); errno when it has one. */
  | { readonly kind: "unusable"; readonly reason: string; readonly errno?: LockErrno }
  | { readonly kind: "aborted" };

async function take(
  path: string,
  what: string,
  o: {
    clock: Clock;
    logger: Logger;
    signals: Signals;
    say: (line: string) => void;
    deps: RunGatedDeps;
  },
): Promise<Taken> {
  const dir = ensurePrivateDir(dirname(path));
  if (!dir.ok) {
    const e = dir.error;
    return e.kind === "unusable"
      ? { kind: "unusable", reason: e.kind, errno: e.errno }
      : { kind: "unusable", reason: e.kind };
  }
  const started = o.clock.now();
  let waited = false;
  const r = await acquire({
    path,
    liveness: { mode: "pid" },
    order: "arrival",
    label: what,
    clock: o.clock,
    logger: o.logger,
    signal: o.signals.abort.signal,
    ...(o.deps.pollMs === undefined ? {} : { pollMs: o.deps.pollMs }),
    onWait: (holder) => {
      waited = true;
      o.logger.info("gate_waiting", { holder });
      o.say(
        `keel-test-gate: waiting for ${holder === undefined ? "a gate that is starting" : describeHolder(holder)} (lock ${path})`,
      );
    },
  });
  if (r.ok) {
    const waitedMs = o.clock.now() - started;
    o.logger.info("gate_acquired", { path, waitedMs });
    if (waited) o.say(`keel-test-gate: took the lock after ${(waitedMs / 1000).toFixed(1)} s`);
    return { kind: "held", handle: r.value };
  }
  if (r.error.kind === "aborted") return { kind: "aborted" };
  if (r.error.kind === "unusable")
    return { kind: "unusable", reason: "unusable", errno: r.error.errno };
  // acquire waits through contention and documents that it never returns it: reaching here is a bug.
  throw new Error(
    `file-lock's acquire returned ${r.error.kind}, which a waiting acquire never returns`,
  );
}
