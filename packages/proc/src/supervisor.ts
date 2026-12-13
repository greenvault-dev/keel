// The detached supervisor of a long session, seen from the calls that use it. start spawns it in a
// session of its own and keeps an armed connection: if the starting call dies before disarm, the
// supervisor cleans up at once. Later calls adopt the session by name over its 0600 socket. After
// disarm the session lives until stop, its owner's death or the idle TTL.
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync, readdirSync, readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Cancel,
  type Clock,
  errorCode,
  isPlainName,
  type Json,
  systemClock,
} from "@keel-kit/base";
import { ensurePrivateDir } from "@keel-kit/base/paths";
import { TEARDOWN_OUTCOMES, type TeardownReport } from "@keel-kit/drive";
import { systemProbe } from "@keel-kit/file-lock";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { type Claim, DEFAULT_TTL_MS } from "./claims.ts";
import { boundedExec, DEFAULT_GRACE_MS, type Exec, exitCodeOf } from "./exec.ts";
import { type ProcFailure, ProcFailures } from "./failures.ts";
import { killGroup } from "./kill.ts";
import { LineSplitter } from "./lines.ts";
import { findOwnerPid, readProcs } from "./ps.ts";
import { definedProcessEnv } from "./spawn.ts";
import {
  type LaunchSpec,
  MAX_SOCKET_PATH,
  onLines,
  parseLine,
  type SessionFile,
  type SupervisorConfig,
  type SupervisorRequest,
  sessionFileSchema,
  sessionPaths,
  type WireRequest,
  wireReplySchema,
  writeLine,
} from "./supervisor/protocol.ts";

export type { LaunchSpec, SessionFile, SupervisorRequest };

export interface SupervisorDeps<T extends string> {
  /** The resource types this session may claim; a claim of another type is refused. */
  readonly types: readonly T[];
  /**
   * A module the supervisor process imports (absolute path or file URL). It may export
   * `stoppers(): StopperRegistry<T> | Promise<StopperRegistry<T>>`, `handlers` (functions of Json run by
   * `request({ op: "call" })`) and `logger`. Without it, no resource can be stopped.
   */
  readonly module?: string | URL;
  /** The process whose death ends the session. Default: findOwnerPid over the process table, else the parent. */
  readonly ownerPid?: number;
  /** Runs ps to find the owner. Default boundedExec. */
  readonly exec?: Exec;
  /** The supervisor's environment (its stoppers run in it). Default: this process's, without unset values. */
  readonly env?: Record<string, string>;
  /** How often the supervisor checks the owner and the TTL. Default SUPERVISOR_TICK_MS. */
  readonly tickMs?: number;
  /** TERM-to-KILL grace for each group at teardown. Default DEFAULT_GRACE_MS. */
  readonly graceMs?: number;
  /** How long start waits for the supervisor to answer. Default SUPERVISOR_START_MS. */
  readonly startTimeoutMs?: number;
  readonly clock?: Clock;
}

export interface SupervisorStartOptions<T extends string> {
  session: string;
  stateDir: string;
  ttlMs?: number;
  keep?: boolean;
  deps: SupervisorDeps<T>;
}

/** How often a supervisor checks its owner and TTL. An estimate, as the lineage's watchdog tick. */
export const SUPERVISOR_TICK_MS = 15_000;
/** How long start waits for the supervisor's first answer. Measured start is about 0.15 s; this is slack. */
export const SUPERVISOR_START_MS = 10_000;

/** The signals a CLI hands to onSignals. */
export type ReleaseSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

function entry(): { file: string; execArgs: string[] } {
  const source = import.meta.url.endsWith(".ts");
  return {
    file: fileURLToPath(new URL(`./supervisor/main.${source ? "ts" : "js"}`, import.meta.url)),
    execArgs: source ? ["--conditions=keel-source"] : [],
  };
}

function firstLine(child: ChildProcess, ms: number, clock: Clock): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (line: string | undefined): void => {
      if (settled) return;
      settled = true;
      cancel();
      child.stdout?.removeAllListeners("data");
      resolve(line);
    };
    const lines = new LineSplitter((line) => done(line));
    const cancel = clock.setTimeout(() => done(undefined), ms);
    child.stdout?.on("data", (chunk: Buffer) => {
      lines.push(chunk);
    });
    child.once("exit", () => done(lines.pending === "" ? undefined : lines.pending));
  });
}

function connectTo(path: string): Promise<Socket | undefined> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      socket.on("error", () => {});
      resolve(socket);
    });
    socket.once("error", () => resolve(undefined));
  });
}

/** Reads a session file. undefined when there is none; "unreadable" when it cannot be read or parsed. */
export function readSession(
  stateDir: string,
  session: string,
): SessionFile<string> | undefined | "unreadable" {
  return readSessionFile(sessionPaths(stateDir, session).record);
}

function readSessionFile(path: string): SessionFile<string> | undefined | "unreadable" {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return errorCode(e) === "ENOENT" ? undefined : "unreadable";
  }
  try {
    const parsed = sessionFileSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : "unreadable";
  } catch {
    return "unreadable";
  }
}

/**
 * Every session file under `<stateDir>/sessions`, for findOrphans. A file that cannot be read is listed
 * under `unreadable` (by file name) and must mean "wait", never teardown.
 */
export function readSessions(stateDir: string): {
  sessions: SessionFile<string>[];
  unreadable: string[];
} {
  const dir = sessionPaths(stateDir, "_").dir;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (errorCode(e) === "ENOENT") return { sessions: [], unreadable: [] };
    throw e;
  }
  const sessions: SessionFile<string>[] = [];
  const unreadable: string[] = [];
  for (const name of names.toSorted()) {
    if (!name.endsWith(".json")) continue;
    const read = readSessionFile(`${dir}/${name}`);
    if (read === "unreadable") unreadable.push(name);
    else if (read !== undefined) sessions.push(read);
  }
  return { sessions, unreadable };
}

const launchedSchema = z.object({ pid: z.number(), logFile: z.string(), logOffset: z.number() });
const reportSchema = z.object({
  items: z.array(
    z.object({
      what: z.string(),
      outcome: z.enum(TEARDOWN_OUTCOMES),
      reason: z.string().optional(),
    }),
  ),
  complete: z.boolean(),
});

type Pending = { resolve: (v: Json) => void; reject: (e: Error) => void };

/** A failure the supervisor answered: a ProcFailure kind with its details, or another kind. */
export class SupervisorError extends Error {
  readonly kind: string;
  readonly details: Json | undefined;
  constructor(kind: string, message: string, details?: Json) {
    super(message);
    this.name = "SupervisorError";
    this.kind = kind;
    this.details = details;
  }
}

export class Supervisor<T extends string> {
  readonly session: string;
  readonly stateDir: string;
  /** The supervisor process. */
  readonly pid: number;
  private readonly socket: Socket;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private closed = false;

  private constructor(session: string, stateDir: string, pid: number, socket: Socket) {
    this.session = session;
    this.stateDir = stateDir;
    this.pid = pid;
    this.socket = socket;
    socket.unref();
    onLines(socket, (line) => {
      const reply = parseLine(line, wireReplySchema);
      if (reply === undefined) return;
      const p = this.pending.get(reply.id);
      if (p === undefined) return;
      this.pending.delete(reply.id);
      if (this.pending.size === 0) socket.unref();
      if (reply.ok) p.resolve(reply.value);
      else
        p.reject(new SupervisorError(reply.error.kind, reply.error.message, reply.error.details));
    });
    socket.on("close", () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error("the supervisor is gone"));
      this.pending.clear();
    });
  }

  /**
   * Starts the supervisor of a new session and arms it. The session name is a plain name (base's
   * isPlainName); stateDir is absolute. `session_exists` when a live supervisor has that name,
   * `state_unreadable` when its record cannot be read or the state directory cannot be used (or is too
   * deep for a unix socket path), `spawn_failed` when the supervisor does not come up. A session name that
   * is not plain, a ttlMs, tickMs or startTimeoutMs that is not positive and a negative graceMs are bugs
   * (InvariantError naming the field).
   */
  static async start<T extends string>(
    o: SupervisorStartOptions<T>,
  ): Promise<Result<Supervisor<T>, ProcFailure>> {
    invariant(
      isPlainName(o.session),
      `a session name is a plain name: 1 to 64 letters, digits, '.', '-' and '_', starting with a letter or digit, not ${JSON.stringify(o.session)}`,
    );
    for (const [field, value] of [
      ["ttlMs", o.ttlMs],
      ["deps.tickMs", o.deps.tickMs],
      ["deps.startTimeoutMs", o.deps.startTimeoutMs],
    ] as const) {
      invariant(
        value === undefined || (Number.isFinite(value) && value > 0),
        `${field} must be a positive number of milliseconds, not ${value}`,
      );
    }
    invariant(
      o.deps.graceMs === undefined || (Number.isFinite(o.deps.graceMs) && o.deps.graceMs >= 0),
      `deps.graceMs must be zero or a positive number of milliseconds, not ${o.deps.graceMs}`,
    );
    invariant(isAbsolute(o.stateDir), "the state directory must be absolute");
    invariant(
      o.deps.ownerPid === undefined || systemProbe().isAlive(o.deps.ownerPid),
      `the owner ${o.deps.ownerPid} is not running: a session it owns would end at once`,
    );
    const clock = o.deps.clock ?? systemClock();
    const paths = sessionPaths(o.stateDir, o.session);
    const dir = ensurePrivateDir(paths.dir);
    if (!dir.ok) {
      return err(
        ProcFailures.make(
          "state_unreadable",
          "the session directory cannot be used",
          {},
          dir.error,
        ),
      );
    }
    // The socket's folder may be shortSocketDir() in the shared /tmp, where another user can create the
    // path first: ensurePrivateDir refuses a link or another user's folder there and never changes one.
    if (
      Buffer.byteLength(paths.socket) > MAX_SOCKET_PATH ||
      !ensurePrivateDir(dirname(paths.socket)).ok
    ) {
      return err(
        ProcFailures.make("state_unreadable", "no private directory for the session socket"),
      );
    }
    const ownerPid =
      o.deps.ownerPid ??
      findOwnerPid(
        await readProcs(
          o.deps.exec ?? boundedExec({ clock, env: { PATH: process.env["PATH"] ?? "" } }),
        ),
        process.pid,
      ) ??
      process.ppid;
    const config: SupervisorConfig = {
      session: o.session,
      stateDir: o.stateDir,
      ownerPid,
      ttlMs: o.ttlMs ?? DEFAULT_TTL_MS,
      keep: o.keep ?? false,
      types: [...o.deps.types],
      ...(o.deps.module === undefined ? {} : { module: String(o.deps.module) }),
      tickMs: o.deps.tickMs ?? SUPERVISOR_TICK_MS,
      graceMs: o.deps.graceMs ?? DEFAULT_GRACE_MS,
    };
    const { file, execArgs } = entry();
    const log = openSync(paths.log, "a", 0o600);
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, [...execArgs, file], {
        detached: true,
        env: o.deps.env ?? definedProcessEnv(),
        stdio: ["pipe", "pipe", log],
      });
    } finally {
      closeSync(log);
    }
    child.on("error", () => {});
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(config));
    const line = await firstLine(child, o.deps.startTimeoutMs ?? SUPERVISOR_START_MS, clock);
    child.stdout?.destroy();
    child.unref();
    const pid = child.pid;
    const fail = async (failure: ProcFailure): Promise<Result<Supervisor<T>, ProcFailure>> => {
      if (pid !== undefined && child.exitCode === null) await killGroup(pid, { graceMs: 0, clock });
      return err(failure);
    };
    if (line === "exists") {
      return err(
        ProcFailures.make("session_exists", `the session ${o.session} is running`, {
          session: o.session,
        }),
      );
    }
    if (line === "unreadable") {
      return err(
        ProcFailures.make(
          "state_unreadable",
          `the session ${o.session} has a record that cannot be read`,
        ),
      );
    }
    if (pid === undefined || line === undefined || !line.startsWith("ready ")) {
      const why = line?.startsWith("error ") === true ? line.slice(6) : "no answer";
      return fail(
        ProcFailures.make("spawn_failed", `the supervisor did not start: ${why}`, { cmd: "node" }),
      );
    }
    const socket = await connectTo(paths.socket);
    if (socket === undefined) {
      return fail(
        ProcFailures.make("spawn_failed", "the supervisor does not answer", { cmd: "node" }),
      );
    }
    const sup = new Supervisor<T>(o.session, o.stateDir, pid, socket);
    try {
      await sup.send({ op: "arm" });
    } catch (e) {
      sup.detach();
      return fail(
        ProcFailures.make(
          "spawn_failed",
          `the supervisor went away while it started: ${e instanceof Error ? e.message : String(e)}`,
          { cmd: "node" },
        ),
      );
    }
    return ok(sup);
  }

  /** Connects to a running session by name; undefined when there is none or it does not answer. */
  static async adopt<T extends string>(
    session: string,
    stateDir: string,
  ): Promise<Supervisor<T> | undefined> {
    const file = readSession(stateDir, session);
    if (file === undefined || file === "unreadable") return undefined;
    const socket = await connectTo(file.supervisor.socket);
    if (socket === undefined) return undefined;
    return new Supervisor<T>(session, stateDir, file.supervisor.pid, socket);
  }

  /** Sends one request and resolves with the supervisor's answer; rejects with a SupervisorError or when it is gone. */
  request(r: SupervisorRequest): Promise<Json> {
    return this.send(r);
  }

  private send(r: SupervisorRequest | { op: "arm" }): Promise<Json> {
    if (this.closed) return Promise.reject(new Error("the supervisor is gone"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.ref();
      const wire: WireRequest = { ...r, id };
      writeLine(this.socket, wire);
    });
  }

  /**
   * Starts a command under a persistent group leader, claimed before it runs. Its output is appended to
   * the log file; `logOffset` is the file's size in bytes before this launch, where this launch's output
   * begins. `aborted` when the session is shutting down or its supervisor is gone, `spawn_failed` for every
   * other refusal (the command or its log file cannot be opened, a launch the supervisor rejects).
   */
  async launch(
    l: LaunchSpec,
  ): Promise<Result<{ pid: number; logFile: string; logOffset: number }, ProcFailure>> {
    let answer: Json;
    try {
      answer = await this.request({ op: "launch", launch: l });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const aborted = !(e instanceof SupervisorError) || e.kind === "aborted";
      return err(
        aborted
          ? ProcFailures.make("aborted", message)
          : ProcFailures.make("spawn_failed", message, { cmd: l.cmd }),
      );
    }
    const v = launchedSchema.safeParse(answer);
    if (!v.success) {
      return err(
        ProcFailures.make("spawn_failed", "the supervisor gave no launch record", { cmd: l.cmd }),
      );
    }
    return ok({ pid: v.data.pid, logFile: v.data.logFile, logOffset: v.data.logOffset });
  }

  /** Adds a claim to the session record; a resource claim also records this session as a holder. */
  async claim(c: Claim<T>): Promise<void> {
    await this.request({ op: "claim", claim: c });
  }

  /** Refreshes the idle TTL. */
  async touch(): Promise<void> {
    await this.request({ op: "touch" });
  }

  /**
   * Starts a holder process whose argv names the resource (`hold <type> <id>`), so a tool that reads the
   * process table sees it held. It ends with the session.
   */
  async holdArgv(t: T, id: string): Promise<void> {
    await this.request({ op: "hold", type: t, resource: id });
  }

  /** From now on, losing the starting connection no longer tears the session down. */
  async disarm(): Promise<void> {
    await this.request({ op: "disarm" });
  }

  /** Tears the session down and ends the supervisor. Safe to call from any adopting call. */
  async cleanup(): Promise<TeardownReport> {
    const v = reportSchema.parse(await this.request({ op: "cleanup" }));
    this.detach();
    return {
      items: v.items.map(({ what, outcome, reason }) => ({
        what,
        outcome,
        ...(reason === undefined ? {} : { reason }),
      })),
      complete: v.complete,
    };
  }

  /** Closes this call's connection without waiting; an armed session then cleans up on its own. */
  detach(): void {
    this.closed = true;
    this.socket.destroy();
  }

  /**
   * The CLI's signal handling: the first SIGINT, SIGTERM or SIGHUP runs cleanup and then exits 128 plus
   * the signal number; a second one detaches at once (the supervisor still finishes its cleanup).
   */
  onSignals(o?: { exit?: (code: number) => void; signals?: readonly ReleaseSignal[] }): Cancel {
    const exit = o?.exit ?? ((code: number) => process.exit(code));
    const signals: readonly ReleaseSignal[] = o?.signals ?? ["SIGINT", "SIGTERM", "SIGHUP"];
    let seen = false;
    const on = (sig: NodeJS.Signals): void => {
      const code = exitCodeOf({ code: null, signal: sig });
      if (seen) {
        this.detach();
        exit(code);
        return;
      }
      seen = true;
      void this.cleanup().then(
        () => exit(code),
        () => exit(code),
      );
    };
    for (const s of signals) process.on(s, on);
    return () => {
      for (const s of signals) process.off(s, on);
    };
  }
}
