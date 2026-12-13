// Group spawn: every child proc starts leads its own process group, so the child and everything it starts
// can be stopped as one. Secrets travel on extra file descriptors, written once and closed, never in argv or
// env. POSIX only.
import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve as resolvePath } from "node:path";
import { type Readable, Writable } from "node:stream";
import { type Cancel, errorCode } from "@keel-kit/base";
import { err, InvariantError, invariant, ok, type Result } from "@keel-kit/result";
import { type ProcFailure, ProcFailures } from "./failures.ts";

/**
 * This process's environment without unset values: the default whole environment of a child a caller
 * starts on this process's behalf (a supervisor, a service). Internal; not exported from the package root.
 */
export function definedProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  return env;
}

/**
 * The variables of the caller a program needs to find its tools, its home and temporary files, its locale
 * and terminal, besides every `LC_*`. Nothing else of the calling shell, so none of its credentials.
 */
export const BASE_ENV_NAMES: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LANGUAGE",
  "TERM",
  "TZ",
];

/** The set BASE_ENV_NAMES and `LC_*` variables of this process: the default base of a service's environment. */
export function baseProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && (BASE_ENV_NAMES.includes(k) || k.startsWith("LC_"))) env[k] = v;
  }
  return env;
}

/** One of the three standard streams: a pipe to this process, this process's own stream, none, or an open fd. */
export type StdioMode = "pipe" | "inherit" | "ignore" | number;
/** One mode for stdin, stdout and stderr, or one each. */
export type StdioSpec =
  | StdioMode
  | readonly [stdin: StdioMode, stdout: StdioMode, stderr: StdioMode];

/** Data handed to the child on an extra descriptor: written, then the descriptor is closed. */
export interface ExtraFd {
  /** 3 or higher. */
  fd: number;
  data: string;
}

export interface SpawnGroupOptions {
  cwd?: string;
  /** The child's whole environment; nothing is inherited. */
  env: Record<string, string>;
  /** Default "pipe". */
  stdio?: StdioSpec;
  extraFds?: readonly ExtraFd[];
}

/** How the group leader ended: an exit code, or the signal that ended it. */
export interface ChildExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** The signals proc sends to a group. */
export type GroupSignal = "SIGTERM" | "SIGKILL" | "SIGINT" | "SIGHUP" | "SIGQUIT" | "SIGCONT";

/** A started group leader. Its pgid equals its pid. */
export interface Child {
  readonly pid: number;
  readonly pgid: number;
  /** Present when the matching stdio mode is "pipe". */
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  /** Settles when the leader exits; never rejects. Other members of the group may still run. */
  readonly exited: Promise<ChildExit>;
  /** The leader's exit once it has happened, else undefined. */
  exit(): ChildExit | undefined;
  /** Sends sig to the whole group. False when the group is gone or may not be signalled. */
  signal(sig: GroupSignal): boolean;
  /** Errors reported after the start, such as a failed signal; a closed extra fd is not one. */
  onError(cb: (e: Error) => void): Cancel;
}

/**
 * Starts cmd as the leader of a new process group (and session), with exactly env. Each extra fd must be a
 * whole number of 3 or more and appear once, or it throws an InvariantError; its data is written and the fd
 * closed, so the child reads the data, then EOF. `spawn_failed` when the program cannot start.
 */
export function spawnGroup(
  cmd: string,
  args: string[],
  o: SpawnGroupOptions,
): Result<Child, ProcFailure> {
  const extra = o.extraFds ?? [];
  const seen = new Set<number>();
  for (const { fd } of extra) {
    invariant(Number.isSafeInteger(fd) && fd >= 3, `an extra fd must be 3 or higher, got ${fd}`);
    invariant(!seen.has(fd), `the extra fd ${fd} is given twice`);
    seen.add(fd);
  }
  const std = o.stdio ?? "pipe";
  const [inMode, outMode, errMode] = typeof std === "object" ? std : [std, std, std];
  const stdio: (StdioMode | "pipe")[] = [inMode, outMode, errMode];
  const top = Math.max(2, ...seen);
  for (let fd = 3; fd <= top; fd++) stdio.push(seen.has(fd) ? "pipe" : "ignore");

  let cp: ChildProcess;
  try {
    cp = spawn(cmd, args, {
      env: o.env,
      stdio,
      detached: true,
      ...(o.cwd === undefined ? {} : { cwd: o.cwd }),
    });
  } catch (e) {
    const code = errorCode(e);
    if (code?.startsWith("ERR_INVALID_ARG") === true) {
      throw new InvariantError(`spawnGroup got an invalid argument (${code})`, { cause: e });
    }
    return err(failed(cmd, e, o.cwd));
  }
  const listeners = new Set<(e: Error) => void>();
  let startError: unknown;
  cp.on("error", (e) => {
    startError ??= e;
    for (const cb of listeners) cb(e);
  });
  const pid = cp.pid;
  if (pid === undefined) {
    // Node reports why only on a later tick; the file system tells the two common reasons now.
    const code = errorCode(startError) ?? launchProblem(cmd, o.env["PATH"], o.cwd);
    return err(failed(cmd, startError, o.cwd, code));
  }

  for (const { fd, data } of extra) {
    const pipe = cp.stdio[fd];
    if (!(pipe instanceof Writable)) continue;
    // A child that exits without reading closes its end; that is its choice, not an error.
    pipe.on("error", () => {});
    pipe.end(data);
  }

  let exit: ChildExit | undefined;
  const exited = new Promise<ChildExit>((resolve) => {
    cp.once("exit", (code, sig) => {
      exit = { code, signal: sig };
      resolve(exit);
    });
  });
  return ok({
    pid,
    pgid: pid,
    stdin: cp.stdin,
    stdout: cp.stdout,
    stderr: cp.stderr,
    exited,
    exit: () => exit,
    signal(sig) {
      try {
        process.kill(-pid, sig);
        return true;
      } catch (e) {
        const code = errorCode(e);
        if (code !== "ESRCH" && code !== "EPERM") throw e;
        return false;
      }
    },
    onError(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  });
}

function failed(
  cmd: string,
  cause: unknown,
  cwd: string | undefined,
  code = errorCode(cause),
): ProcFailure {
  return ProcFailures.make("spawn_failed", couldNotStart(cmd, code, cwd), { cmd }, cause);
}

/** The search path a child without PATH in its environment gets (libuv's default, as execvp's). */
const DEFAULT_SEARCH_PATH = "/usr/bin:/bin";

/**
 * Why the system would refuse to run cmd, read from the file system as execvp searches: `ENOENT` when no
 * such file is found (on the child's PATH when cmd has no '/'), `EACCES` when what is found is not an
 * executable file; undefined when an executable file is there and the reason lies elsewhere.
 */
function launchProblem(
  cmd: string,
  path: string | undefined,
  cwd: string | undefined,
): "ENOENT" | "EACCES" | undefined {
  const base = cwd ?? process.cwd();
  const candidates = cmd.includes("/")
    ? [resolvePath(base, cmd)]
    : (path ?? DEFAULT_SEARCH_PATH).split(delimiter).map((dir) => resolvePath(base, dir, cmd));
  let found = false;
  for (const file of candidates) {
    try {
      if (!statSync(file).isFile()) {
        found = true;
        continue;
      }
    } catch {
      continue;
    }
    found = true;
    try {
      accessSync(file, constants.X_OK);
      return undefined;
    } catch {
      // Not executable by this user; execvp goes on searching and reports EACCES at the end.
    }
  }
  return found ? "EACCES" : "ENOENT";
}

/**
 * The message for a command that could not start. Node reports a missing working directory as ENOENT, the
 * code of a missing program, so a cwd that is not a directory is named instead.
 */
export function couldNotStart(cmd: string, code: string | undefined, cwd?: string): string {
  if (cwd !== undefined && !isDirectory(cwd)) {
    return `${cmd} could not start: its working directory ${cwd} does not exist or is not a directory`;
  }
  return `${cmd} could not start${code === undefined ? "" : ` (${code})`}`;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The type of spawnGroup, for callers that take it as a seam. */
export type SpawnGroup = typeof spawnGroup;
