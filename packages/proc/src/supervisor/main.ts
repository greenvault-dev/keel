// The detached supervisor of one session. It holds the session lock for its whole life, keeps the
// ownership record, answers on a 0600 unix socket and tears the session down: on request, when the
// starting call's connection closes before disarm (a killed CLI), when the owner dies, after the idle TTL
// and on TERM, INT or HUP. Every command runs under a persistent group leader (leader.ts).
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { errorCode, type Json, systemClock } from "@keel-kit/base";
import { keySegment } from "@keel-kit/base/paths";
import type { TeardownReport } from "@keel-kit/drive";
import { type LockHandle, systemProbe, tryAcquire } from "@keel-kit/file-lock";
import { writeFileAtomic } from "@keel-kit/file-store";
import { type Logger, noopLogger } from "@keel-kit/log";
import { type Claim, claimKey, claimSchema, claimWhat, type OwnedRecord } from "../claims.ts";
import { boundedExec } from "../exec.ts";
import { createHolders } from "../holders.ts";
import { killGroup } from "../kill.ts";
import { type Leader, spawnLeader } from "../launcher.ts";
import { readProcs } from "../ps.ts";
import { couldNotStart } from "../spawn.ts";
import { createStopperRegistry, type StopperRegistry } from "../stopper.ts";
import {
  assertRemovableDir,
  executePlan,
  nodeTeardownDeps,
  teardownPlan,
  watchdogVerdict,
} from "../teardown.ts";
import {
  type LaunchSpec,
  onLines,
  parseLine,
  refusal,
  type SessionFile,
  sessionFileSchema,
  sessionPaths,
  supervisorConfigSchema,
  type WireReply,
  type WireRequest,
  wireRequestSchema,
  writeLine,
} from "./protocol.ts";

/** What the supervisor's module may export. */
interface SupervisorModule {
  stoppers?: () => StopperRegistry<string> | Promise<StopperRegistry<string>>;
  handlers?: Record<string, (args: Json | undefined) => Json | Promise<Json>>;
  logger?: Logger;
}

/** The parts of an imported module that fit SupervisorModule; anything else is ignored. */
function asModule(m: unknown): SupervisorModule {
  const mod: SupervisorModule = {};
  if (typeof m !== "object" || m === null) return mod;
  const stoppers: unknown = Reflect.get(m, "stoppers");
  const handlers: unknown = Reflect.get(m, "handlers");
  const logger: unknown = Reflect.get(m, "logger");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the module's documented export, checked as a function
  if (typeof stoppers === "function") mod.stoppers = stoppers as SupervisorModule["stoppers"] & {};
  if (typeof handlers === "object" && handlers !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the module's documented export, checked as an object
    mod.handlers = handlers as NonNullable<SupervisorModule["handlers"]>;
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the module's documented export, checked as an object
  if (typeof logger === "object" && logger !== null) mod.logger = logger as Logger;
  return mod;
}

class RequestError extends Error {
  readonly kind: string;
  readonly details: Json;
  constructor(kind: string, message: string, details: Json = {}) {
    super(message);
    this.kind = kind;
    this.details = details;
  }
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function readStdin(): Promise<string> {
  let text = "";
  for await (const chunk of process.stdin) text += String(chunk);
  return text;
}

function readPrior(path: string): OwnedRecord<string> | undefined | "unreadable" {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return errorCode(e) === "ENOENT" ? undefined : "unreadable";
  }
  try {
    const parsed = sessionFileSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.record : "unreadable";
  } catch {
    return "unreadable";
  }
}

async function main(): Promise<void> {
  process.umask(0o077);
  const config = parseLine(await readStdin(), supervisorConfigSchema);
  if (config === undefined) {
    say("error the supervisor configuration is malformed");
    return;
  }
  const paths = sessionPaths(config.stateDir, config.session);
  const clock = systemClock();
  const probe = systemProbe();

  const locked = tryAcquire({ path: paths.lock, liveness: { mode: "pid" }, label: "session" });
  if (!locked.ok) {
    say(locked.error.kind === "contended" ? "exists" : "unreadable");
    return;
  }
  const lock: LockHandle = locked.value;
  // A previous supervisor of this name is dead (it held the lock): its claims carry over, so nothing it
  // left behind escapes this session's teardown. A record that cannot be read is left alone.
  const prior = readPrior(paths.record);
  if (prior === "unreadable") {
    lock.release();
    say("unreadable");
    return;
  }

  let mod: SupervisorModule = {};
  if (config.module !== undefined) {
    try {
      mod = asModule(await import(config.module));
    } catch (e) {
      lock.release();
      say(
        `error the supervisor module did not load: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
  }
  const stoppers = (await mod.stoppers?.()) ?? createStopperRegistry<string>(config.types);
  const logger = (mod.logger ?? noopLogger).child({ session: config.session });
  const types = new Set(config.types);
  const holders = createHolders<string>(config.stateDir);
  const exec = boundedExec({ clock, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" } });

  const now = clock.now();
  let record: OwnedRecord<string> = {
    session: config.session,
    ownerPid: config.ownerPid,
    startedAt: now,
    lastTouch: now,
    ttlMs: config.ttlMs,
    keep: config.keep,
    claims: prior?.claims ?? [],
  };
  // The inherited resource claims are held by this supervisor now: without its own holder records, another
  // session would count the dead supervisor's records as gone and stop a resource this session still owns.
  for (const c of record.claims) {
    if (c.kind === "resource") {
      await holders.add(c.type, c.id, { session: config.session, pid: process.pid });
    }
  }
  const leaders = new Map<number, Leader>();
  /** The pid each launch returned (its command's), by its leader's pid: status reports exits under it. */
  const commands = new Map<number, number>();

  let saving: Promise<void> = Promise.resolve();
  const save = (): Promise<void> => {
    const file: SessionFile<string> = {
      record,
      supervisor: { pid: process.pid, socket: paths.socket },
    };
    saving = saving.then(async () => {
      const wrote = await writeFileAtomic(paths.record, JSON.stringify(file));
      if (!wrote.ok) logger.error("proc.supervisor.save_failed", { err: wrote.error });
    });
    return saving;
  };
  const addClaim = async (c: Claim<string>): Promise<void> => {
    const key = claimKey(c);
    record = { ...record, claims: [...record.claims.filter((x) => claimKey(x) !== key), c] };
    if (c.kind === "resource") {
      await holders.add(c.type, c.id, { session: config.session, pid: process.pid });
    }
    await save();
  };
  const dropClaim = async (key: string): Promise<void> => {
    record = { ...record, claims: record.claims.filter((x) => claimKey(x) !== key) };
    await save();
  };

  let cleaning: Promise<TeardownReport> | undefined;
  const cleanup = (why: string): Promise<TeardownReport> => {
    cleaning ??= (async () => {
      logger.info("proc.supervisor.cleanup", { why });
      await saving;
      const procs = await readProcs(exec);
      const others = new Map<string, string[]>();
      for (const c of record.claims) {
        if (c.kind === "resource") {
          others.set(claimKey(c), await holders.others(c.type, c.id, config.session));
        }
      }
      const plan = teardownPlan(record, {
        procs,
        otherHolders: (type, id) =>
          others.get(claimKey({ kind: "resource", type, id, startedByUs: true })) ?? [],
      });
      const deps = nodeTeardownDeps<string>({
        stoppers,
        holders,
        exec,
        clock,
        logger,
        graceMs: config.graceMs,
        saveRecord: async (left) => {
          await saving;
          if (left === undefined) {
            rmSync(paths.record, { force: true });
            return;
          }
          record = left;
          await save();
        },
      });
      return executePlan(plan, deps);
    })();
    return cleaning;
  };

  const server = createServer();
  let exiting = false;
  const exit = (): void => {
    if (exiting) return;
    exiting = true;
    server.close();
    rmSync(paths.socket, { force: true });
    lock.release();
    // The leaders' channels close with this process; a leader still standing then KILLs its group.
    setImmediate(() => process.exit(0));
  };
  const cleanupAndExit = (why: string): void => {
    void cleanup(why).finally(exit);
  };

  const launch = async (spec: LaunchSpec): Promise<Json> => {
    const logFile = spec.logFile ?? join(paths.logs, `${keySegment(spec.name)}.log`);
    let fd: number;
    let logOffset: number;
    try {
      mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
      fd = openSync(logFile, "a", 0o600);
      // Earlier launches of this name wrote before this offset; the caller reads only what this one writes.
      logOffset = fstatSync(fd).size;
    } catch (e) {
      throw new RequestError(
        "spawn_failed",
        `${spec.cmd} could not start: its log file cannot be opened (${errorCode(e) ?? "error"})`,
        { cmd: spec.cmd },
      );
    }
    let leader: Leader | undefined;
    try {
      leader = spawnLeader(spec.name, ["leader", spec.name], ["ignore", fd, fd, "ipc"]);
    } finally {
      closeSync(fd);
    }
    if (leader === undefined) {
      throw new RequestError(
        "spawn_failed",
        `${spec.cmd} could not start: its group leader did not start`,
        { cmd: spec.cmd },
      );
    }
    const { pid, claim } = leader;
    // Claimed before anything else can happen, so no teardown can miss the group.
    leaders.set(pid, leader);
    await addClaim(claim);
    const started = await leader.run({
      cmd: spec.cmd,
      args: spec.args,
      env: spec.env,
      ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
    });
    if ("error" in started) {
      await killGroup(pid, { graceMs: 0, clock });
      leaders.delete(pid);
      await dropClaim(claimKey(claim));
      throw new RequestError("spawn_failed", couldNotStart(spec.cmd, started.error, spec.cwd), {
        cmd: spec.cmd,
      });
    }
    commands.set(pid, started.pid);
    logger.info("proc.supervisor.launched", { what: claimWhat(claim) });
    return { pid: started.pid, logFile, logOffset, leader: pid };
  };

  const hold = async (type: string, id: string): Promise<Json> => {
    if (!types.has(type)) throw new RequestError("invalid", `no resource type "${type}"`);
    const holder = spawnLeader(
      `hold ${type} ${id}`,
      ["hold", type, id],
      ["ignore", "ignore", "ignore", "ipc"],
    );
    if (holder === undefined)
      throw new RequestError("spawn_failed", "the holder could not start", { cmd: "node" });
    leaders.set(holder.pid, holder);
    await addClaim(holder.claim);
    return { pid: holder.pid };
  };

  const handle = async (r: WireRequest, conn: Socket & { armed?: boolean }): Promise<Json> => {
    if (cleaning !== undefined && r.op !== "cleanup" && r.op !== "status") {
      throw new RequestError("aborted", "the session is shutting down");
    }
    if (r.op !== "status" && r.op !== "cleanup" && r.op !== "arm") {
      // Every call of the session refreshes its idle TTL.
      record = { ...record, lastTouch: clock.now() };
      await save();
    }
    switch (r.op) {
      case "arm":
        conn.armed = true;
        return null;
      case "disarm":
        disarmed = true;
        return null;
      case "touch":
        return null;
      case "claim": {
        const parsed = claimSchema.safeParse(r.claim);
        if (!parsed.success) throw new RequestError("invalid", "not a claim");
        const c = parsed.data;
        if (c.kind === "resource" && !types.has(c.type)) {
          throw new RequestError("invalid", `no resource type "${c.type}"`);
        }
        // Refused now, not at teardown, where the refusal would leave the cleanup incomplete.
        if (c.kind === "dir") {
          try {
            assertRemovableDir(c.path);
          } catch (e) {
            throw new RequestError("invalid", e instanceof Error ? e.message : String(e));
          }
        }
        await addClaim(c);
        return null;
      }
      case "launch":
        return launch(r.launch);
      case "hold":
        return hold(r.type, r.resource);
      case "status":
        return {
          session: record.session,
          ownerPid: record.ownerPid,
          startedAt: record.startedAt,
          lastTouch: record.lastTouch,
          ttlMs: record.ttlMs,
          keep: record.keep,
          claims: record.claims.map(claimWhat),
          exited: Object.fromEntries(
            [...leaders].flatMap(([k, l]) => {
              const ended = l.exit();
              return ended === undefined ? [] : [[String(commands.get(k) ?? k), { ...ended }]];
            }),
          ),
        };
      case "call": {
        const fn = mod.handlers?.[r.name];
        if (fn === undefined) throw new RequestError("invalid", `no handler "${r.name}"`);
        return fn(r.args);
      }
      case "cleanup": {
        const report = await cleanup("requested");
        return { items: report.items.map((i) => ({ ...i })), complete: report.complete };
      }
      default:
        throw new RequestError("invalid", "unknown request");
    }
  };

  let disarmed = false;
  server.on("connection", (conn: Socket & { armed?: boolean }) => {
    conn.on("error", () => {});
    onLines(conn, (line) => {
      const r = parseLine(line, wireRequestSchema);
      if (r === undefined) {
        // Answered when it carries an id, so the caller's promise settles on any request.
        const refused = refusal(line);
        if (refused !== undefined) writeLine(conn, refused);
        return;
      }
      void handle(r, conn).then(
        (value) => {
          const reply: WireReply = { id: r.id, ok: true, value };
          writeLine(conn, reply);
          if (r.op === "cleanup") conn.end(exit);
        },
        (e: unknown) => {
          const error =
            e instanceof RequestError
              ? { kind: e.kind, message: e.message, details: e.details }
              : { kind: "internal", message: e instanceof Error ? e.message : String(e) };
          const reply: WireReply = { id: r.id, ok: false, error };
          writeLine(conn, reply);
        },
      );
    });
    conn.on("close", () => {
      if (conn.armed === true && !disarmed) cleanupAndExit("the starting call went away");
    });
  });

  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => cleanupAndExit(sig));
  }
  process.stdout.on("error", () => {});

  await save();
  rmSync(paths.socket, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(paths.socket, () => resolve());
  });

  const tick = setInterval(() => {
    if (cleaning !== undefined) return;
    const verdict = watchdogVerdict({
      record,
      ownerAlive: probe.isAlive(record.ownerPid),
      now: clock.now(),
      unreadable: false,
    });
    if (verdict !== "wait") cleanupAndExit("the owner is gone or the session sat idle");
  }, config.tickMs);
  tick.unref();

  say(`ready ${process.pid}`);
}

main().catch((e: unknown) => {
  process.stderr.write(`supervisor failed: ${e instanceof Error ? e.message : String(e)}\n`);
  say("error the supervisor failed to start");
  process.exit(1);
});
