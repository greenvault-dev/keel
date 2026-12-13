// Dev services from `.claude/launch.json`: read an entry (never through a shell), start it under an owner
// that will stop it, and wait until it answers. With autoPort the service gets a free port as PORT and
// in place of a literal $PORT; the URL it prints wins when it binds another port.
import { readFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { type Clock, errorCode, sleep, systemClock } from "@keel-kit/base";
import { systemProbe } from "@keel-kit/file-lock";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { DEFAULT_TAIL_LINES, DRAIN_MS } from "./exec.ts";
import { type LaunchConfigProblem, type ProcFailure, ProcFailures } from "./failures.ts";
import { spawnLeader } from "./launcher.ts";
import { LineSplitter, LineTail } from "./lines.ts";
import { baseProcessEnv, couldNotStart } from "./spawn.ts";

export { BASE_ENV_NAMES } from "./spawn.ts";

import { Supervisor } from "./supervisor.ts";
import type { InProcessOwner } from "./teardown.ts";

/** One startable launch.json entry, resolved: `${workspaceFolder}` replaced, `program` run by node. */
export interface LaunchConfig {
  name: string;
  cmd: string;
  args: string[];
  /** Absolute. */
  cwd: string;
  /** Laid over the base environment. */
  env: Record<string, string>;
  /** The declared port, when the entry names one. */
  port?: number;
  autoPort: boolean;
}

const entrySchema = z.object({
  name: z.string(),
  runtimeExecutable: z.string().optional(),
  runtimeArgs: z.array(z.string()).optional(),
  program: z.string().optional(),
  args: z.array(z.string()).optional(),
  command: z.string().optional(),
  port: z.number().int().positive().max(65_535).optional(),
  autoPort: z.boolean().optional(),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});
const fileSchema = z.object({ configurations: z.array(z.unknown()) });

const WORKSPACE = "${workspaceFolder}";

function bad(reason: LaunchConfigProblem, message: string): Result<never, ProcFailure> {
  return err(ProcFailures.make("bad_launch_config", message, { reason }));
}

/**
 * Reads `<projectDir>/.claude/launch.json` and resolves the entry called name, or the only entry when no
 * name is given. Invalid entries are skipped and unknown keys ignored. `runtimeExecutable` (with
 * `runtimeArgs`) wins over `program` (run as `node <program> <args>`); the shell `command` form is
 * refused, as is an entry with no start command. `bad_launch_config` names the reason.
 */
export function readLaunchConfig(
  projectDir: string,
  name?: string,
): Result<LaunchConfig, ProcFailure> {
  projectDir = resolve(projectDir);
  let text: string;
  try {
    text = readFileSync(join(projectDir, ".claude", "launch.json"), "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return bad("missing", "the project has no .claude/launch.json");
    return bad("malformed", "the project's .claude/launch.json cannot be read");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return bad("malformed", ".claude/launch.json is not JSON");
  }
  const file = fileSchema.safeParse(parsed);
  if (!file.success) return bad("malformed", ".claude/launch.json has no configurations list");
  const entries = file.data.configurations.flatMap((c) => {
    const e = entrySchema.safeParse(c);
    return e.success ? [e.data] : [];
  });
  const matches = name === undefined ? entries : entries.filter((e) => e.name === name);
  if (matches.length === 0) {
    return bad(
      "no_match",
      name === undefined ? "launch.json has no valid entry" : `no entry "${name}"`,
    );
  }
  if (name === undefined && matches.length > 1) {
    return bad("ambiguous", "launch.json has several entries; name one");
  }
  const e = matches[0];
  invariant(e !== undefined, "a match exists");
  const sub = (s: string): string => s.replaceAll(WORKSPACE, projectDir);
  let cmd: string;
  let args: string[];
  if (e.runtimeExecutable !== undefined) {
    cmd = sub(e.runtimeExecutable);
    args = (e.runtimeArgs ?? []).map(sub);
  } else if (e.program !== undefined) {
    cmd = process.execPath;
    args = [sub(e.program), ...(e.args ?? []).map(sub)];
  } else if (e.command !== undefined) {
    return bad("shell_command", `"${e.name}" has only a shell command, which is never run`);
  } else {
    return bad("no_command", `"${e.name}" names no runtimeExecutable or program`);
  }
  const env = Object.fromEntries(Object.entries(e.env ?? {}).map(([k, v]) => [k, sub(v)]));
  return ok({
    name: e.name,
    cmd,
    args,
    cwd: e.cwd === undefined ? projectDir : resolve(projectDir, sub(e.cwd)),
    env,
    ...(e.port === undefined ? {} : { port: e.port }),
    autoPort: e.autoPort ?? false,
  });
}

/** The loopback and wildcard addresses a local dev server may bind; a port is free only when all can be bound. */
export const LOCAL_BIND_HOSTS: readonly string[] = ["127.0.0.1", "::1", "0.0.0.0", "::"];

/** How many ports freePort tries before it gives up. An estimate: a refused port is rare. */
const FREE_PORT_TRIES = 20;

/**
 * Whether port can be bound on host now. An address family the machine lacks (no IPv6) counts as
 * bindable: nothing can hold the port there.
 */
function bindable(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", (e) => {
      const code = errorCode(e);
      done(code === "EAFNOSUPPORT" || code === "EADDRNOTAVAIL");
    });
    server.listen(port, host, () => server.close(() => done(true)));
  });
}

/** Whether port is free on every local address: a server on any one of them would answer for it. */
export async function portFree(port: number): Promise<boolean> {
  invariant(
    Number.isInteger(port) && port >= 1 && port <= 65_535,
    `portFree takes a TCP port from 1 to 65535, not ${port}`,
  );
  for (const h of LOCAL_BIND_HOSTS) if (!(await bindable(port, h))) return false;
  return true;
}

/**
 * A free TCP port, as the system hands one out on host (default 127.0.0.1), that can also be bound on every
 * other local address (LOCAL_BIND_HOSTS); free when checked.
 */
export async function freePort(host = "127.0.0.1"): Promise<number> {
  for (let i = 0; ; i++) {
    const port = await new Promise<number>((resolvePort, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, host, () => {
        const address = server.address();
        const p = typeof address === "object" && address !== null ? address.port : 0;
        server.close(() => resolvePort(p));
      });
    });
    if (i + 1 >= FREE_PORT_TRIES || (await portFree(port))) return port;
  }
}

function answers(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = createConnection({ port, host });
    const finish = (up: boolean): void => {
      socket.destroy();
      done(up);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** The first of hosts that takes a connection on port, or undefined. */
async function firstAnswering(port: number, hosts: readonly string[]): Promise<string | undefined> {
  for (const h of hosts) if (await answers(port, h)) return h;
  return undefined;
}

/** How a service ended, for its `server_exited` message: `exit code 3`, `signal SIGKILL`, or nothing. */
function endedWith(e: { code: number | null; signal: string | null } | undefined): string {
  if (e === undefined) return "";
  if (e.signal !== null) return ` (signal ${e.signal})`;
  return e.code === null ? "" : ` (exit code ${e.code})`;
}

/** The exit the supervisor recorded for the command it launched as pid. */
async function supervisedExit(
  owner: Supervisor<string>,
  pid: number,
): Promise<{ code: number | null; signal: string | null } | undefined> {
  try {
    const status = await owner.request({ op: "status" });
    const exited =
      typeof status === "object" && status !== null && !Array.isArray(status)
        ? status["exited"]
        : undefined;
    const e =
      typeof exited === "object" && exited !== null && !Array.isArray(exited)
        ? exited[String(pid)]
        : undefined;
    if (typeof e !== "object" || e === null || Array.isArray(e)) return undefined;
    const code = typeof e["code"] === "number" ? e["code"] : null;
    const signal = typeof e["signal"] === "string" ? e["signal"] : null;
    return { code, signal };
  } catch {
    return undefined;
  }
}

/** ANSI colour codes, which dev servers print around their URL. */
const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const LOCAL_URL = /\bhttps?:\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})/;

/** The first local URL a line prints, as a dev server announces where it listens. */
export function scrapeLocalUrl(line: string): { host: string; port: number } | undefined {
  const m = LOCAL_URL.exec(line.replaceAll(ANSI_COLOUR, ""));
  if (m === null) return undefined;
  const port = Number(m[2]);
  return port > 0 && port <= 65_535 ? { host: m[1] ?? "localhost", port } : undefined;
}

/** How often startService looks for the service. An estimate. */
export const SERVICE_POLL_MS = 100;
/** How long startService waits for the service to answer unless told otherwise. An estimate. */
export const SERVICE_TIMEOUT_MS = 30_000;

export interface StartServiceOptions {
  /** When set, the service is up once GET `<url><readyPath>` answers below 500. */
  readyPath?: string;
  /** Default SERVICE_TIMEOUT_MS. */
  timeoutMs?: number;
  /**
   * The environment cfg.env (and PORT) is laid over. Default: only this process's BASE_ENV_NAMES and
   * `LC_*` variables (PATH, HOME, locale and the like), never the rest of its environment. A service that
   * needs more variables gets them here or in cfg.env.
   */
  env?: Record<string, string>;
  /** Default 127.0.0.1. */
  host?: string;
  /** Where the output goes under a Supervisor. Default the supervisor's log for the name. */
  logFile?: string;
  clock?: Clock;
  fetch?: typeof fetch;
}

export interface RunningService {
  url: string;
  exited(): boolean;
  tail(): string[];
}

/** The output of a service: its last lines, and the first local URL it printed. */
class ServiceOutput {
  readonly tail = new LineTail(DEFAULT_TAIL_LINES);
  found: { host: string; port: number } | undefined;
  readonly lines = new LineSplitter((line) => {
    this.found ??= scrapeLocalUrl(line);
    this.tail.push(line);
  });
  snapshot(): string[] {
    return this.tail.snapshot(this.lines.pending);
  }
}

/**
 * Starts a launch configuration under owner, which claims it, so the owner's teardown stops it. A
 * declared port already taken gives `port_in_use`; with autoPort a free port is passed as PORT and in
 * place of `$PORT` in args and env. The service is up when the port it printed in a local URL, else the
 * assigned or declared port, takes a connection (and readyPath answers). `server_exited` when it exits
 * first, `server_not_up` after timeoutMs; both carry the output tail. A service that never came up stays
 * claimed until the owner's teardown.
 */
export async function startService(
  cfg: LaunchConfig,
  owner: Supervisor<string> | InProcessOwner<string>,
  o?: StartServiceOptions,
): Promise<Result<RunningService, ProcFailure>> {
  const clock = o?.clock ?? systemClock();
  const host = o?.host ?? "127.0.0.1";
  const timeoutMs = o?.timeoutMs ?? SERVICE_TIMEOUT_MS;
  let port = cfg.port;
  if (cfg.autoPort) {
    port = await freePort(host);
  } else if (port !== undefined && !(await portFree(port))) {
    return err(ProcFailures.make("port_in_use", `port ${port} is in use`, { port }));
  }
  const withPort = (s: string): string =>
    cfg.autoPort && port !== undefined ? s.replaceAll("$PORT", String(port)) : s;
  const env: Record<string, string> = { ...(o?.env ?? baseProcessEnv()) };
  for (const [k, v] of Object.entries(cfg.env)) env[k] = withPort(v);
  if (cfg.autoPort && port !== undefined) env["PORT"] = String(port);
  const args = cfg.args.map(withPort);

  const out = new ServiceOutput();
  let exited: () => boolean;
  /** How the command ended, once it did; undefined when that is not known. */
  let exitOf: () => Promise<{ code: number | null; signal: string | null } | undefined>;
  let readTail: () => string[];
  /** Resolves once the output an exited service wrote has been read. */
  let drained: () => Promise<void> = settled;
  if (owner instanceof Supervisor) {
    const launched = await owner.launch({
      name: cfg.name,
      cmd: cfg.cmd,
      args,
      cwd: cfg.cwd,
      env,
      ...(o?.logFile === undefined ? {} : { logFile: o.logFile }),
    });
    if (!launched.ok) return launched;
    const { pid, logFile } = launched.value;
    // The log is shared by every launch of this name: only what this launch wrote is its output.
    let offset = launched.value.logOffset;
    readTail = () => {
      try {
        const bytes = readFileSync(logFile);
        if (bytes.length > offset) out.lines.push(bytes.subarray(offset));
        offset = Math.max(offset, bytes.length);
      } catch {
        // Not written yet.
      }
      return out.snapshot();
    };
    const isAlive = systemProbe().isAlive;
    exited = () => !isAlive(pid);
    exitOf = () => supervisedExit(owner, pid);
  } else {
    const leader = spawnLeader(
      cfg.name,
      ["leader", cfg.name],
      ["ignore", "ignore", "ignore", "ipc", "pipe", "pipe"],
    );
    if (leader === undefined) {
      return err(
        ProcFailures.make(
          "spawn_failed",
          `${cfg.cmd} could not start: its group leader did not start`,
          {
            cmd: cfg.cmd,
          },
        ),
      );
    }
    // Claimed before the command runs, on the leader, whose argv never changes: a service that retitles
    // itself, or exits and leaves children behind, is still stopped by the owner's teardown.
    owner.claim(leader.claim);
    const stdio: readonly unknown[] = leader.child.stdio;
    const streams = [stdio[4], stdio[5]].filter((x): x is Readable => x instanceof Readable);
    // Read before any await: Node discards the output of a pipe nobody reads once the child exits.
    for (const stream of streams) stream.on("data", (c: Buffer) => out.lines.push(c));
    // The leader's answer is awaited on its IPC channel, which therefore keeps this process alive until it
    // arrives: unreferenced, a process with nothing else to do exits before a command that cannot start
    // is reported. Afterwards neither the channel nor the leader may keep this process alive; when it
    // ends, the leader stops the group.
    const started = await leader.run({ cmd: cfg.cmd, args, cwd: cfg.cwd, env, outFds: [4, 5] });
    leader.child.unref();
    leader.child.channel?.unref();
    if ("error" in started) {
      return err(
        ProcFailures.make("spawn_failed", couldNotStart(cfg.cmd, started.error, cfg.cwd), {
          cmd: cfg.cmd,
        }),
      );
    }
    exited = () => leader.exit() !== undefined || leader.gone();
    exitOf = () => Promise.resolve(leader.exit());
    readTail = () => out.snapshot();
    const closed = Promise.all(
      streams.map(
        (stream) =>
          new Promise<void>((done) =>
            stream.closed ? done() : stream.once("close", () => done()),
          ),
      ),
    );
    drained = () =>
      new Promise<void>((done) => {
        const cancel = clock.setTimeout(done, DRAIN_MS);
        void closed.then(() => {
          cancel();
          done();
        });
      });
  }

  const doFetch = o?.fetch ?? fetch;
  const deadline = clock.now() + timeoutMs;
  for (;;) {
    readTail();
    // An exited service is never up, whatever now answers on its port.
    if (exited()) {
      await drained();
      const ended = endedWith(await exitOf());
      return err(
        ProcFailures.make("server_exited", `${cfg.name} exited before it answered${ended}`, {
          tail: readTail(),
        }),
      );
    }
    const target = out.found ?? (port === undefined ? undefined : { host: "localhost", port });
    if (target !== undefined) {
      const hosts =
        target.host === "[::1]" ? ["::1"] : host === "127.0.0.1" ? [host, "::1"] : [host];
      const answered = await firstAnswering(target.port, hosts);
      if (answered !== undefined) {
        // A line printed while the port was probed still names the URL; without one, the URL names the
        // address that answered, so a server that prints no URL always gets the same host.
        readTail();
        const at =
          out.found?.port === target.port
            ? out.found
            : { host: answered.includes(":") ? `[${answered}]` : answered, port: target.port };
        const url = `http://${at.host}:${at.port}`;
        const ready =
          o?.readyPath === undefined || (await readyAt(doFetch, `${url}${o.readyPath}`));
        // A URL printed meanwhile on another port is checked on the next poll.
        const moved = out.found !== undefined && out.found.port !== target.port;
        if (ready && !moved && !exited()) return ok({ url, exited, tail: readTail });
      }
    }
    if (clock.now() >= deadline) {
      return err(
        ProcFailures.make("server_not_up", `${cfg.name} did not answer in time`, {
          tail: readTail(),
        }),
      );
    }
    await sleep(SERVICE_POLL_MS, { clock });
  }
}

const settled = (): Promise<void> => Promise.resolve();

async function readyAt(doFetch: typeof fetch, url: string): Promise<boolean> {
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(2000) });
    await res.body?.cancel();
    return res.status < 500;
  } catch {
    return false;
  }
}
