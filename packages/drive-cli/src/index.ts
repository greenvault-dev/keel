import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { isPlainName, type Json, withTimeout } from "@keel-kit/base";
import { keySegment } from "@keel-kit/base/paths";
import {
  DEFAULT_TIMEOUT_MS,
  type Driver,
  type Envelope,
  envelopeSchema,
  exitOfEnvelope,
  TARGET_KINDS,
  type TargetKind,
  VERBS,
} from "@keel-kit/drive";
import { deviceAlias, readMachineConfig, scratchDir } from "@keel-kit/drive/node";
import { leaseCaller } from "@keel-kit/proc/lease";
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
  sessionResources,
  usage,
} from "./common.ts";
import { consent, deviceCommand, owner } from "./device.ts";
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
    kind: TARGET_KINDS.find((t) => t === data["kind"]) ?? ("web" as const),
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
async function rpc(
  s: Supervisor<string>,
  argv: string[],
  params: Record<string, string | number> = {},
) {
  const result = await withTimeout(
    s.request({
      op: "call",
      name: "drive",
      args: json({ name: s.session, argv, ...params }),
    }),
    Math.max(
      argv[0] === "phone" || argv[0] === "sim" ? DEFAULT_TIMEOUT_MS.runner + 60000 : 60000,
      Number(opt(parse(argv), "timeout") ?? 0) + 5000,
    ),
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
    name = opt(c, "as") ?? c.verb;
  const phone = c.verb === "phone",
    android = c.verb === "android";
  const ttlMs = Number(opt(c, "ttl") ?? 30) * 60000;
  if (
    !isPlainName(name) ||
    (c.args[0] !== "start" && !(phone && c.args[0] === "runner" && c.args[1] === "start")) ||
    c.args.length > 2 ||
    !Number.isSafeInteger(ttlMs) ||
    ttlMs < 1 ||
    many(c, "preset").length > 1 ||
    opt(c, "on")
  )
    return reply(c.verb, usage(c.verb + " start [--as NAME]"));
  const scratch = scratchDir({ session: name, paths, env });
  if (!scratch.ok) return reply(c.verb, scratch);
  const caller = await leaseCaller(env);
  const started = await Supervisor.start<string>({
    session: name,
    stateDir,
    ttlMs,
    keep: c.verb === "sim" && c.flags["keep"] === true,
    deps: {
      types: sessionResources,
      env,
      module: new URL("./worker.js", import.meta.url),
      ownerPid: caller.ownerPid,
      tickMs: Math.min(15000, Math.max(100, ttlMs)),
    },
  });
  if (!started.ok)
    return reply(
      c.verb,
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
    await s.claim({
      kind: "resource",
      type: android ? "android-device" : phone ? "runner" : c.verb === "sim" ? "sim" : "browser",
      id: name,
      startedByUs: true,
    });
    const result = await rpc(s, argv, {
      scratch: scratch.value,
      ...(phone || android ? caller : {}),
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
      if (
        phone &&
        result.data !== undefined &&
        object(result.data) &&
        result.data["adopted"] === true
      )
        await s.claim({ kind: "resource", type: "runner", id: name, startedByUs: false });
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
async function sessionCaller(
  s: Supervisor<string>,
  env: Env,
  command?: Command,
  requiredAlias?: string,
): Promise<Record<string, string | number> | undefined> {
  const data = await info(s);
  if (!data) return undefined;
  if (data.kind !== "ios-device" && data.kind !== "android")
    return requiredAlias || (command && opt(command, "device")) ? undefined : {};
  const caller = await leaseCaller(env);
  const identity = {
    ...caller,
    alias: requiredAlias ?? (command ? deviceAlias(command, env) : undefined),
  };
  return (await s.request({ op: "call", name: "authorize", args: json(identity) })) === true
    ? { ...caller }
    : undefined;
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
async function dispatch(
  argv: string[],
  c: Command,
  env: Env,
  o: CliOptions,
  requiredAlias?: string,
): Promise<Envelope> {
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
          "--version (print the drive-cli package version as plain text)",
          "web start",
          "sim start",
          "keyboard",
          "predict",
          "check",
          "run",
          "doctor",
          "phone",
          "android",
          "doctor android --device ALIAS",
          "android start --device ALIAS [--app PACKAGE] [--as NAME] [--ttl MIN]",
          "android install APK [--reinstall]",
          "android launch PACKAGE",
          "android grant PACKAGE PERMISSION...",
          "android shell -- CMD ARG...",
          "android settings-append secure|global|system KEY VALUE",
          "Configure aliases in drive.json. Use drive claim ALIAS --minutes N --reason TEXT, then --device ALIAS before -- or set KEEL_DRIVE_DEVICE.",
          "Stop with drive stop --on NAME before drive release ALIAS. --reinstall deletes app data on signature mismatch.",
          "Android sessions support open PACKAGE, wait frontmost=PACKAGE, key, shot, logs and state.",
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

  if (
    verb === "phone" &&
    (args[0] === "start" || (args[0] === "runner" && ["start", "stop"].includes(args[1] ?? "")))
  ) {
    const runner = args[0] === "runner";
    if (
      args.length !== (runner ? 2 : 1) ||
      opt(c, "serve") ||
      opt(c, "url") ||
      opt(c, "on") ||
      (flags["shared"] && !opt(c, "reason")?.trim())
    )
      return reply(verb, usage("phone start or phone runner start|stop [--shared --reason TEXT]"));
    const alias = deviceAlias(c, env);
    if (!alias) return reply(verb, consent());
    const name = opt(c, "as") ?? (runner ? "runner-" + alias : "phone");
    const access = await deviceCommand(c, env, true);
    if (!access.ok) return reply(verb, access);
    if (args[1] === "stop") return dispatch([], parse(["stop", "--on", name]), env, o, alias);
    return start(argv, { ...c, flags: { ...flags, as: name } }, env);
  }
  if (verb === "android" && args[0] === "start") {
    if (
      args.length !== 1 ||
      c.extra.length ||
      Object.keys(flags).some((k) => !["device", "app", "as", "ttl"].includes(k))
    )
      return reply(
        verb,
        usage("android start --device ALIAS [--app PACKAGE] [--as NAME] [--ttl MIN]"),
      );
    const access = await deviceCommand(c, env, true);
    if (!access.ok) return reply(verb, access);
    return start(argv, c, env);
  }
  if (verb === "sim" && args[0] === "start") return start(argv, c, env);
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
            types: sessionResources,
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
        ...(record.claims.some(
          (claim) => claim.kind === "resource" && claim.type === "android-device",
        )
          ? { kind: "android" }
          : {}),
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
            if (!(await sessionCaller(s, env))) continue;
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
    const caller = await sessionCaller(s, env, c, requiredAlias);
    if (!caller) return reply(verb, consent());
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
    return await rpc(s, argv, caller);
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
