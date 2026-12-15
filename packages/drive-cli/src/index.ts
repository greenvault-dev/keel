import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { isPlainName, type Json, withTimeout } from "@keel-kit/base";
import { keySegment } from "@keel-kit/base/paths";
import {
  type Driver,
  type Envelope,
  envelopeSchema,
  exitOfEnvelope,
  type TargetKind,
  VERBS,
} from "@keel-kit/drive";
import { readMachineConfig, scratchDir } from "@keel-kit/drive/node";
import { readSessions, Supervisor } from "@keel-kit/proc/supervisor";
import { ok } from "@keel-kit/result";
import {
  type Command,
  clock,
  type Env,
  failure,
  json,
  many,
  opt,
  parse,
  reply,
  roots,
  usage,
} from "./common.ts";
import { deviceCommand, owner } from "./device.ts";
import { interrupted, oneShot, script, serve } from "./oneshot.ts";
import { execute } from "./verbs.ts";
export interface SessionFile {
  name: string;
  kind: TargetKind;
  supervisorPid: number;
  socket: string;
  scratch: string;
  cdpEndpoint?: string;
  serverUrl?: string;
  startedAt: number;
}
function object(v: Json): v is Record<string, Json> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
async function info(s: Supervisor<string>) {
  const data = await s.request({ op: "call", name: "info" });
  if (!object(data) || typeof data["scratch"] !== "string") return undefined;
  return {
    scratch: data["scratch"],
    ...(typeof data["cdpEndpoint"] === "string" ? { cdpEndpoint: data["cdpEndpoint"] } : {}),
    ...(typeof data["serverUrl"] === "string" ? { serverUrl: data["serverUrl"] } : {}),
  };
}
export async function listSessions(stateDir: string): Promise<SessionFile[]> {
  const result: SessionFile[] = [];
  for (const { record, supervisor } of readSessions(stateDir).sessions) {
    const s = await Supervisor.adopt(record.session, stateDir);
    if (!s) continue;
    try {
      const data = await info(s);
      if (data)
        result.push({
          name: record.session,
          kind: "web",
          supervisorPid: s.pid,
          socket: supervisor.socket,
          startedAt: record.startedAt,
          ...data,
        });
    } finally {
      s.detach();
    }
  }
  return result;
}
async function rpc(s: Supervisor<string>, argv: string[], params: Record<string, string> = {}) {
  const result = await withTimeout(
    s.request({
      op: "call",
      name: "drive",
      args: json({ name: s.session, argv, ...params }),
    }),
    Math.max(60000, Number(opt(parse(argv), "timeout") ?? 0) + 5000),
    { clock },
  );
  if (!result.ok) {
    await s.cleanup();
    return reply(
      argv[0] ?? "drive",
      failure("WAIT_TIMEOUT", "Session command timed out", "Restart the session."),
    );
  }
  return envelopeSchema.parse(result.value);
}
function serverLog(s: Supervisor<string>) {
  return join(
    s.stateDir,
    "sessions",
    keySegment(s.session) + ".logs",
    "server-" + String(s.pid) + ".log",
  );
}
function serverTail(file: string): string[] {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size } = fstatSync(fd);
      const buffer = Buffer.alloc(Math.min(size, 16384));
      const read = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
      const lines = buffer.toString("utf8", 0, read).trimEnd().split("\n");
      if (size > read) lines.shift();
      return lines.slice(-10);
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
}
async function start(argv: string[], c: Command, env: Env): Promise<Envelope> {
  const { stateDir, paths } = roots(env),
    name = opt(c, "as") ?? "web";
  const ttlMs = Number(opt(c, "ttl") ?? 30) * 60000;
  if (
    !isPlainName(name) ||
    c.args[0] !== "start" ||
    c.args.length > 2 ||
    !Number.isSafeInteger(ttlMs) ||
    ttlMs < 1 ||
    many(c, "preset").length > 1 ||
    opt(c, "on")
  )
    return reply("web", usage("web start [URL] [--as NAME]"));
  const scratch = scratchDir({ session: name, paths, env });
  if (!scratch.ok) return reply("web", scratch);
  const started = await Supervisor.start<string>({
    session: name,
    stateDir,
    ttlMs,
    deps: {
      types: ["browser"],
      env,
      module: new URL("./worker.js", import.meta.url),
      ownerPid: await owner(env),
      tickMs: Math.min(15000, Math.max(100, ttlMs)),
    },
  });
  if (!started.ok)
    return reply(
      "web",
      failure(
        started.error.kind === "session_exists" ? "PROFILE_LOCKED" : "LAUNCH_FAILED",
        "Supervisor could not start",
        "Check the name, state directory and supervisor log.",
      ),
    );
  const s = started.value,
    cancel = s.onSignals();
  let ready = false;
  try {
    const service = await serve(c, s, serverLog(s));
    if (!service.ok) return reply("web", service);
    await s.claim({ kind: "resource", type: "browser", id: name, startedByUs: true });
    const result = await rpc(s, argv, {
      scratch: scratch.value,
      ...(service.value ? { serverUrl: service.value.url } : {}),
    });
    if (service.value?.exited())
      return reply(
        "web",
        failure(
          "SERVER_EXITED",
          "Server exited",
          "Check the launch command.",
          service.value.tail(),
        ),
      );
    if (result.ok) {
      await s.disarm();
      ready = true;
    }
    return result;
  } finally {
    cancel();
    if (!ready) await s.cleanup();
    s.detach();
  }
}
async function cleanup(s: Supervisor<string>): Promise<Envelope> {
  const report = await s.cleanup();
  return reply(
    "stop",
    report.complete ? ok(report) : failure("TEARDOWN_INCOMPLETE", "Session teardown incomplete"),
    s.session,
  );
}
export interface CliOptions {
  write?(envelope: Envelope): void;
  sessions?: Map<string, Driver>;
  driver?: () => Driver;
}
async function dispatch(argv: string[], c: Command, env: Env, o: CliOptions): Promise<Envelope> {
  const { verb, args, flags } = c;
  const { paths, stateDir } = roots(env);
  const config = readMachineConfig(paths);
  if (!config.ok) return reply(verb, config);
  if (
    opt(c, "timeout") !== undefined &&
    (!Number.isSafeInteger(Number(opt(c, "timeout"))) ||
      Number(opt(c, "timeout")) < 0 ||
      Number(opt(c, "timeout")) > 1800000)
  )
    return reply(verb, usage("Timeout must be 0 to 1800000 ms"));
  if (verb === "stop" && args.length) return reply(verb, usage("stop --on NAME or stop --mine"));
  if (
    verb === "doctor" &&
    args.length &&
    !["web", "sim", "phone", "android"].includes(args[0] ?? "")
  )
    return reply(verb, usage("Unknown target"));
  if (verb === "check" && (opt(c, "attach") || opt(c, "profile") || many(c, "extension").length))
    return reply(verb, usage("Checks use fresh browsers"));
  if (flags["help"])
    return reply(
      "drive",
      ok({
        commands: [
          "web start",
          "check",
          "run",
          "doctor",
          "claim",
          "release",
          "status",
          "stop",
          "state",
          "harness",
          ...VERBS,
        ],
      }),
    );
  if (verb === "doctor" && (!args.length || args[0] === "web"))
    return reply(verb, await (await import("./web.ts")).doctor(env, !!flags["fix"]));
  if (verb === "harness" && args[0] === "analyze") {
    const assets = await import("@keel-kit/measure-harness").catch(() => undefined);
    if (!assets) return reply(verb, failure("TOOL_MISSING", "Install @keel-kit/measure-harness"));
    const { ANALYZE_PY } = assets;
    const { boundedExec } = await import("@keel-kit/proc");

    const result = await boundedExec({ clock, env })("uv", [
      "run",
      "--offline",
      "--script",
      ANALYZE_PY,
      ...args.slice(1),
      ...c.extra,
    ]);
    return reply(
      verb,
      result.code
        ? failure(
            "LAUNCH_FAILED",
            "Analysis failed",
            "Check uv and its offline cache.",
            result.stderr.split("\n").slice(-10),
          )
        : ok(result.stdout),
    );
  }
  if (["claim", "release", "phone", "android", "sim", "doctor", "harness"].includes(verb))
    return reply(verb, await deviceCommand(c, env));
  const on = opt(c, "on");
  if (
    (opt(c, "url") && on) ||
    (verb === "check" && on) ||
    (opt(c, "url") && !["run", "measure"].includes(verb))
  )
    return reply(verb, usage("Choose either a session or a one-shot URL"));
  if (verb === "check" || (verb === "run" && !on) || (verb === "measure" && opt(c, "url")))
    return reply(verb, await interrupted((signal) => oneShot(c, env, signal, o.driver)));
  if (verb === "web") {
    if (!o.sessions || !o.driver) return start(argv, c, env);
    const name = opt(c, "as") ?? "web";
    if (o.sessions.has(name) || args[0] !== "start")
      return reply(verb, usage("Choose a new session name"));
    const d = o.driver();
    o.sessions.set(name, d);
    return reply(verb, args[1] ? await d.open({ url: args[1] }) : ok(await d.state()), name);
  }
  const { sessions, unreadable } = readSessions(stateDir);
  if (verb === "status") {
    const rows = [];
    for (const { record } of sessions) {
      const s = await Supervisor.adopt(record.session, stateDir);
      s?.detach();
      let repaired = false;
      if (!s && flags["fix"] && !record.keep && isPlainName(record.session)) {
        // Supervisor.start holds the name lock before inheriting the dead owner's claims.
        const takeover = await Supervisor.start({
          session: record.session,
          stateDir,
          deps: {
            types: ["browser"],
            module: new URL("./worker.js", import.meta.url),
            env,
            ownerPid: process.pid,
          },
        });
        if (takeover.ok)
          try {
            repaired = (await takeover.value.cleanup()).complete;
          } finally {
            takeover.value.detach();
          }
      }
      rows.push({
        repaired,
        name: record.session,
        live: !!s,
        startedAt: record.startedAt,
        until: record.lastTouch + record.ttlMs,
      });
    }
    return reply(verb, ok({ sessions: rows, unreadable: unreadable.length }));
  }
  if (verb === "stop" && flags["mine"]) {
    if (on) return reply(verb, usage("Use --mine or --on"));
    const pid = await owner(env);
    const names = [];
    for (const { record } of sessions)
      if (record.ownerPid === pid) {
        const s = await Supervisor.adopt(record.session, stateDir);
        if (s)
          try {
            const r = await cleanup(s);
            if (!r.ok) return r;
            names.push(record.session);
          } finally {
            s.detach();
          }
      }
    return reply(verb, ok(names));
  }
  const names = o.sessions ? [...o.sessions.keys()] : sessions.map((x) => x.record.session);
  const name = on ?? (names.length === 1 ? names[0] : undefined);
  if (!name || !isPlainName(name) || !names.includes(name))
    return reply(verb, usage("Select one live session with --on NAME"));
  const fake = o.sessions?.get(name);
  if (fake) {
    if (verb === "stop") {
      o.sessions?.delete(name);
      return reply(verb, ok(await fake.close()), name);
    }
    return reply(verb, await execute(c, fake), name);
  }
  const s = await Supervisor.adopt(name, stateDir);
  if (!s) return reply(verb, failure("LAUNCH_FAILED", "Supervisor unavailable"));
  try {
    if (verb === "stop") return await cleanup(s);
    const status = await s.request({ op: "status" });
    if (
      object(status) &&
      object(status["exited"] ?? null) &&
      Object.keys(status["exited"] ?? {}).length
    ) {
      const tail = serverTail(serverLog(s));
      return reply(
        verb,
        failure(
          "SERVER_EXITED",
          "Server exited",
          "Stop this session and check its launch configuration.",
          tail,
        ),
      );
    }
    if (verb === "run") {
      const data = await info(s);
      return reply(
        verb,
        data?.cdpEndpoint
          ? await interrupted((signal) =>
              script(c, env, data.scratch, data.cdpEndpoint ?? "", signal),
            )
          : usage("Session lacks CDP"),
        name,
      );
    }
    return await rpc(s, argv);
  } finally {
    s.detach();
  }
}
export async function main(argv: string[], env: Env, o: CliOptions = {}): Promise<number> {
  let response: Envelope;
  let c: Command;
  try {
    c = parse(argv);
  } catch {
    c = parse([]);
  }
  try {
    response =
      c.verb || c.flags["help"]
        ? await dispatch(argv, c, env, o)
        : reply("drive", usage("Use drive --help"));
  } catch {
    response = reply(
      c.verb || "drive",
      failure("LAUNCH_FAILED", "Command failed", "Check the target, options and supervisor log."),
    );
  }
  if (o.write) o.write(response);
  else console.log(JSON.stringify(response));
  return exitOfEnvelope(response);
}
