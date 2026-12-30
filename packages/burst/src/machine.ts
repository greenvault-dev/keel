// withMachine: rents one machine, hands it over and deletes it on every way out this process can see. What a
// killed process leaves behind carries its expiry in its name; once that has passed, the next run or sweep on any
// computer deletes it.
import { readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { type Clock, type Random, sleep } from "@keel-kit/base";
import { type Exec, exitCodeOf, killGroup, type SpawnGroup, spawnGroup } from "@keel-kit/proc";
import { err, ok, type Result } from "@keel-kit/result";
import { type BurstFailure, BurstFailures, type BurstStep } from "./failures.ts";
import { machineExpiry, machineName } from "./names.ts";
import type { Machine, MachineProvider } from "./provider.ts";
import { type Remote, sshRemote } from "./remote.ts";

export interface BurstDeps {
  readonly provider: MachineProvider;
  readonly clock: Clock;
  readonly random: Random;
  /** An empty private folder for the key and the files on their way; the caller removes it. */
  readonly dir: string;
  readonly exec: Exec;
  /** The environment of the local commands (ssh, git). It never holds the provider's token. */
  readonly env: Readonly<Record<string, string>>;
  /** Ends the run; the machine is still deleted. */
  readonly signal: AbortSignal;
  /** burst's own lines. */
  readonly say: (line: string) => void;
  /** Default: proc's spawnGroup. */
  readonly spawn?: SpawnGroup;
  /** Default: ssh with this run's own key. */
  readonly remote?: Remote;
}

export interface MachineOptions {
  readonly size: string;
  readonly image: string;
  readonly diskGib?: number;
  /** How long the machine may live. */
  readonly lifeMs: number;
}

export interface RemoteRun {
  /** A local file for the script's stdin. */
  readonly input?: string;
  /**
   * Where the script's output goes. `caller` (the default) is the caller's stdout and stderr, `stderr`
   * keeps stdout for the command alone, `none` drops it.
   */
  readonly output?: "caller" | "stderr" | "none";
}

/** Runs a script on the machine with the caller's stdout and stderr; the value is its exit code. */
export type RunRemote = (script: string, o?: RemoteRun) => Promise<Result<number, BurstFailure>>;

const POLL_MS = 3000;
/** How long a machine may take to run and answer ssh; a wait for capacity counts. */
export const START_TIMEOUT_MS = 900_000;
/** Status answers in a row that may fail before a wait gives up. */
const POLL_FAILURES = 5;
const DELETE_ATTEMPTS = 5;
const GRACE_MS = 2000;

const failed = (step: BurstStep, message: string): Result<never, BurstFailure> =>
  err(BurstFailures.make("step_failed", message, { step }));

/** Asks until check gives a value. A few failed answers in a row are waited out. */
export async function until<T>(
  check: () => Promise<Result<T | undefined, BurstFailure>>,
  o: {
    readonly clock: Clock;
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
    readonly late: () => Result<never, BurstFailure>;
  },
): Promise<Result<T, BurstFailure>> {
  const deadline = o.clock.now() + o.timeoutMs;
  let misses = 0;
  for (;;) {
    const r = await check();
    if (r.ok) {
      misses = 0;
      if (r.value !== undefined) return ok(r.value);
    } else {
      misses += 1;
      if (r.error.kind !== "provider" || misses >= POLL_FAILURES) return r;
    }
    if (o.clock.now() >= deadline) return o.late();
    const slept = await sleep(POLL_MS, { clock: o.clock, signal: o.signal });
    if (!slept.ok)
      return err(BurstFailures.make("aborted", "stopped before the machine was ready"));
  }
}

/** Deletes every burst machine whose expiry has passed; the value names them. */
export async function sweep(
  provider: MachineProvider,
  clock: Pick<Clock, "now">,
): Promise<Result<readonly string[], BurstFailure>> {
  const all = await provider.list();
  if (!all.ok) return all;
  const swept: string[] = [];
  for (const m of all.value) {
    const expiry = machineExpiry(m.name);
    if (expiry === undefined || expiry > clock.now() || m.state === "leaving") continue;
    const r = await provider.destroy(m.name);
    if (!r.ok) return r;
    swept.push(m.name);
  }
  return ok(swept);
}

export async function withMachine<T>(
  o: MachineOptions,
  deps: BurstDeps,
  use: (machine: Machine, run: RunRemote, signal: AbortSignal) => Promise<Result<T, BurstFailure>>,
): Promise<Result<T, BurstFailure>> {
  const { provider, clock, say } = deps;
  const swept = await sweep(provider, clock);
  if (!swept.ok) return swept;
  for (const name of swept.value) say(`deleted ${name}, which had expired`);

  const key = join(deps.dir, "key");
  const made = await deps.exec("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-C",
    "",
    "-f",
    key,
  ]);
  if (made.code !== 0) return failed("machine", `ssh-keygen: ${made.stderr.trim()}`);
  const remote = deps.remote ?? sshRemote({ key, knownHosts: join(deps.dir, "known_hosts") });
  if (deps.signal.aborted) return err(BurstFailures.make("aborted", "stopped before it began"));

  const started = clock.now();
  const name = machineName(started + o.lifeMs, deps.random);
  const expiry = new AbortController();
  const cancel = clock.setTimeout(() => expiry.abort(), o.lifeMs);
  const signal = AbortSignal.any([deps.signal, expiry.signal]);
  const run = remoteRunner(deps, remote, signal);
  try {
    say(`starting ${name} (${o.size}, ${o.image})`);
    const created = await provider.create({
      name,
      size: o.size,
      image: o.image,
      publicKey: readFileSync(`${key}.pub`, "utf8").trim(),
      ...(o.diskGib === undefined ? {} : { diskGib: o.diskGib }),
    });
    if (!created.ok) return created;
    const machine = await reachable(name, run, { provider, clock, signal, say });
    if (!machine.ok) return expiry.signal.aborted ? expired(o.lifeMs) : machine;
    say(`machine ready after ${seconds(clock.now() - started)}`);
    const r = await use(machine.value, (script, how) => run(machine.value, script, how), signal);
    return !r.ok && expiry.signal.aborted ? expired(o.lifeMs) : r;
  } finally {
    cancel();
    if (await remove(name, deps)) say(`machine deleted after ${seconds(clock.now() - started)}`);
  }
}

const expired = (lifeMs: number): Result<never, BurstFailure> =>
  err(BurstFailures.make("expired", `stopped: the machine's ${seconds(lifeMs)} were over`));

export function seconds(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 120 ? `${String(s)} s` : `${String(Math.round(s / 60))} min`;
}

const OUTPUT = {
  caller: ["inherit", "inherit"],
  stderr: [2, "inherit"],
  none: ["ignore", "ignore"],
} as const;

type RunOn = (
  machine: Machine,
  script: string,
  o?: RemoteRun,
) => Promise<Result<number, BurstFailure>>;

/** Waits until the machine runs and answers a login. */
async function reachable(
  name: string,
  run: RunOn,
  o: {
    readonly provider: MachineProvider;
    readonly clock: Clock;
    readonly signal: AbortSignal;
    readonly say: (line: string) => void;
  },
): Promise<Result<Machine, BurstFailure>> {
  let detail = "";
  const wait = { clock: o.clock, signal: o.signal, timeoutMs: START_TIMEOUT_MS };
  const running = await until(
    async () => {
      const r = await o.provider.get(name);
      if (!r.ok) return r;
      const m = r.value;
      if (m !== undefined && m.detail !== detail) {
        detail = m.detail;
        o.say(`machine is ${detail}`);
      }
      return ok(m?.state === "running" && m.address !== undefined ? m : undefined);
    },
    {
      ...wait,
      late: () => failed("machine", `the machine did not start (${detail || "unknown"})`),
    },
  );
  if (!running.ok) return running;
  return until(
    async () => {
      // cloud-init may still be creating the user or its keys, so a refused login is asked again.
      const r = await run(running.value, "true", { output: "none" });
      if (!r.ok) return r;
      return ok(r.value === 0 ? running.value : undefined);
    },
    { ...wait, late: () => failed("connect", "the machine runs but accepts no ssh login") },
  );
}

function remoteRunner(deps: BurstDeps, remote: Remote, signal: AbortSignal): RunOn {
  const spawn = deps.spawn ?? spawnGroup;
  return async (machine, script, o) => {
    const aborted = err(BurstFailures.make("aborted", "stopped"));
    if (signal.aborted) return aborted;
    const { cmd, args } = remote(machine, script);
    const input = o?.input === undefined ? undefined : await open(o.input, "r");
    try {
      const child = spawn(cmd, args, {
        env: { ...deps.env },
        stdio: [input?.fd ?? "ignore", ...OUTPUT[o?.output ?? "caller"]],
      });
      if (!child.ok) return failed("connect", child.error.message);
      const { pgid, exited } = child.value;
      let stopping: Promise<unknown> | undefined;
      const stop = (): void => {
        stopping = killGroup(pgid, { graceMs: GRACE_MS, clock: deps.clock });
      };
      signal.addEventListener("abort", stop, { once: true });
      const exit = await exited;
      signal.removeEventListener("abort", stop);
      await stopping;
      return stopping === undefined ? ok(exitCodeOf(exit)) : aborted;
    } finally {
      await input?.close();
    }
  };
}

/** Deletes the machine, also after an abort. A machine that stays costs money, so failing is said loudly. */
async function remove(name: string, deps: BurstDeps): Promise<boolean> {
  let why = "";
  for (let i = 0; i < DELETE_ATTEMPTS; i += 1) {
    if (i > 0) await sleep(POLL_MS, { clock: deps.clock });
    const r = await deps.provider.destroy(name);
    if (r.ok) return true;
    why = r.error.message;
  }
  deps.say(
    `WARNING: ${name} is NOT deleted and still costs money (${why}); run --sweep once it has expired, or delete it at the provider`,
  );
  return false;
}
