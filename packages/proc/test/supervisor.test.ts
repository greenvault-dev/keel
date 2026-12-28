// The supervisor as a real detached process: what it launched stops with the session, whichever way the
// session ends; what it did not start, or another session still holds, survives.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isInvariantError } from "@keel-kit/result";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { boundedExec, claimRunning, createHolders, readProcs } from "../src/index.ts";
import { sessionPaths } from "../src/supervisor/protocol.ts";
import {
  readSession,
  Supervisor,
  type SupervisorDeps,
  SupervisorError,
  type SupervisorRequest,
} from "../src/supervisor.ts";
import { clock, env, exists, scratchDir, start, until } from "./support.ts";

const MODULE = fileURLToPath(new URL("./fixtures/stoppers.ts", import.meta.url));
const CLI = fileURLToPath(new URL("./fixtures/cli.ts", import.meta.url));
const exec = boundedExec({ clock, env });
const supervisors = new Set<number>();

afterEach(() => {
  for (const pid of supervisors) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  supervisors.clear();
});

function scratch(): { stateDir: string; things: string } {
  const stateDir = scratchDir("proc-sup-");
  return { stateDir, things: stateDir };
}

function deps(things: string, o: Partial<SupervisorDeps<"thing">> = {}): SupervisorDeps<"thing"> {
  return {
    types: ["thing"],
    module: MODULE,
    ownerPid: process.pid,
    env: { ...env, THING_DIR: things },
    tickMs: 50,
    graceMs: 200,
    ...o,
  };
}

async function startSup(
  stateDir: string,
  things: string,
  o: {
    session?: string;
    deps?: Partial<SupervisorDeps<"thing">>;
    keep?: boolean;
    ttlMs?: number;
  } = {},
): Promise<Supervisor<"thing">> {
  const r = await Supervisor.start({
    session: o.session ?? "s",
    stateDir,
    deps: deps(things, o.deps),
    ...(o.keep === undefined ? {} : { keep: o.keep }),
    ...(o.ttlMs === undefined ? {} : { ttlMs: o.ttlMs }),
  });
  if (!r.ok) throw new Error(r.error.message);
  supervisors.add(r.value.pid);
  return r.value;
}

const thing = (dir: string, id: string): string => {
  writeFileSync(join(dir, `${id}.running`), "");
  return id;
};

describe("Supervisor", () => {
  it("stops what it launched on cleanup and leaves no session behind", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things);
    const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env });
    if (!launched.ok) throw new Error(launched.error.message);
    expect(exists(launched.value.pid)).toBe(true);
    const report = await sup.cleanup();
    expect(report).toEqual({
      items: [{ what: "process sleeper", outcome: "stopped" }],
      complete: true,
    });
    expect(await until(() => !exists(launched.value.pid))).toBe(true);
    const paths = sessionPaths(stateDir, "s");
    expect(await until(() => !existsSync(paths.socket) && !existsSync(paths.lock))).toBe(true);
    expect(readSession(stateDir, "s")).toBeUndefined();
  });

  it("cleans up within a bound when the starting call is SIGKILLed", async () => {
    const { stateDir } = scratch();
    const cli = spawn(process.execPath, ["--conditions=keel-source", CLI, stateDir, "k", "stay"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const line = await new Promise<string>((resolve) => {
      cli.stdout.setEncoding("utf8");
      cli.stdout.once("data", (s: string) => resolve(s));
    });
    const { supervisor, pid } = z
      .object({ supervisor: z.number(), pid: z.number() })
      .parse(JSON.parse(line));
    supervisors.add(supervisor);
    cli.kill("SIGKILL");
    expect(await until(() => !exists(pid), 2000)).toBe(true);
    expect(await until(() => !exists(supervisor))).toBe(true);
  });

  it("survives its starting call after disarm, is adopted by name, and ends with its owner", async () => {
    const { stateDir, things } = scratch();
    const owner = start("sleep", ["30"]);
    const sup = await startSup(stateDir, things, { deps: { ownerPid: owner.pid } });
    const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env });
    if (!launched.ok) throw new Error(launched.error.message);
    await sup.disarm();
    sup.detach();
    await new Promise((r) => setTimeout(r, 150));
    expect(exists(launched.value.pid)).toBe(true);
    const again = await Supervisor.adopt<"thing">("s", stateDir);
    expect(again?.pid).toBe(sup.pid);
    await again?.claim({
      kind: "resource",
      type: "thing",
      id: thing(things, "T1"),
      startedByUs: true,
    });
    again?.detach();
    owner.signal("SIGKILL");
    expect(await until(() => !exists(launched.value.pid))).toBe(true);
    expect(await until(() => existsSync(join(things, "T1.stopped")))).toBe(true);
  });

  it("refuses an owner that is not running before it starts anything", async () => {
    const { stateDir, things } = scratch();
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
    const pid = Number(dead.stdout.toString());
    await expect(
      Supervisor.start({ session: "s", stateDir, deps: deps(things, { ownerPid: pid }) }),
    ).rejects.toThrow(`the owner ${pid} is not running`);
  });

  it.each([
    ["ttlMs 0", { ttlMs: 0 }, {}, "ttlMs must be a positive number of milliseconds, not 0"],
    ["a negative ttlMs", { ttlMs: -1 }, {}, "ttlMs must be a positive number"],
    ["tickMs 0", {}, { tickMs: 0 }, "deps.tickMs must be a positive number"],
    ["a negative graceMs", {}, { graceMs: -5 }, "deps.graceMs must be zero or a positive number"],
    ["a session name that is not plain", { session: "a b" }, {}, `not "a b"`],
  ])("refuses %s as a bug that names the field", async (_name, o, d, message) => {
    const { stateDir, things } = scratch();
    const started = Supervisor.start({ session: "s", stateDir, ...o, deps: deps(things, d) });
    await expect(started).rejects.toSatisfy(isInvariantError);
    await expect(started).rejects.toThrow(message);
  });

  it("refuses a second live session of the same name", async () => {
    const { stateDir, things } = scratch();
    await startSup(stateDir, things);
    const second = await Supervisor.start({ session: "s", stateDir, deps: deps(things) });
    expect(second.ok ? "ok" : second.error.kind).toBe("session_exists");
  });

  it("never stops an adopted resource or one another session holds, and stops its own", async () => {
    const { stateDir, things } = scratch();
    await createHolders<string>(stateDir).add("thing", "shared", {
      session: "other",
      pid: process.pid,
    });
    const sup = await startSup(stateDir, things);
    await sup.claim({
      kind: "resource",
      type: "thing",
      id: thing(things, "users"),
      startedByUs: false,
    });
    await sup.claim({
      kind: "resource",
      type: "thing",
      id: thing(things, "shared"),
      startedByUs: true,
    });
    await sup.claim({
      kind: "resource",
      type: "thing",
      id: thing(things, "ours"),
      startedByUs: true,
    });
    const report = await sup.cleanup();
    expect(report.items).toEqual([
      { what: "thing users", outcome: "kept", reason: "adopted" },
      { what: "thing shared", outcome: "kept", reason: "held by other" },
      { what: "thing ours", outcome: "stopped" },
    ]);
    expect(
      ["users", "shared", "ours"].map((id) => existsSync(join(things, `${id}.running`))),
    ).toEqual([true, true, false]);
  });

  it("starts a holder whose argv names the resource, and stops it with the session", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things);
    await sup.holdArgv("thing", "device-7");
    const holder = (await readProcs(exec)).find((p) => p.cmd.endsWith("hold thing device-7"));
    expect(holder).toBeDefined();
    const report = await sup.cleanup();
    expect(report.items).toEqual([{ what: "process hold thing device-7", outcome: "stopped" }]);
    expect(await until(() => !exists(holder?.pid ?? 0))).toBe(true);
  });

  it("runs a handler of its module and reports a launch that cannot start", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things);
    expect(await sup.request({ op: "call", name: "echo", args: { n: 1 } })).toEqual({ n: 1 });
    const missing = await sup.launch({
      name: "x",
      cmd: "proc-test-missing-program",
      args: [],
      env,
    });
    expect(missing.ok ? "ok" : missing.error.kind).toBe("spawn_failed");
    writeFileSync(join(things, "not-a-dir"), "");
    const noLog = await sup.launch({
      name: "y",
      cmd: "sleep",
      args: ["30"],
      env,
      logFile: join(things, "not-a-dir", "y.log"),
    });
    expect(noLog.ok ? "ok" : noLog.error.kind).toBe("spawn_failed");
    expect(await sup.request({ op: "status" })).toMatchObject({ claims: [] });
    const noCwd = await sup.launch({
      name: "z",
      cmd: "sleep",
      args: ["30"],
      env,
      cwd: join(things, "gone"),
    });
    expect(noCwd.ok ? "ok" : noCwd.error.message).toContain(
      `working directory ${join(things, "gone")}`,
    );
    await sup.cleanup();
  });

  it("rejects a request it does not take instead of leaving it unanswered", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things);
    const rejection = (line: string): Promise<unknown> =>
      sup.request(z.custom<SupervisorRequest>().parse(JSON.parse(line))).then(
        () => "resolved",
        (e: unknown) => (e instanceof SupervisorError ? e.kind : String(e)),
      );
    expect(await rejection('{"op":"nope"}')).toBe("invalid");
    expect(await rejection('{"op":"claim"}')).toBe("invalid");
    expect(await rejection('{"op":"launch","launch":{"name":"x"}}')).toBe("invalid");
    await expect(
      sup.claim({ kind: "dir", path: "relative/x", keepOnFailure: false }),
    ).rejects.toThrow("refusing to remove relative/x");
    expect(await sup.request({ op: "status" })).toMatchObject({ claims: [] });
    await sup.cleanup();
  });

  it("reports an exit in status under the pid launch returned", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things);
    const quick = await sup.launch({ name: "quick", cmd: "sh", args: ["-c", "exit 3"], env });
    if (!quick.ok) throw new Error(quick.error.message);
    const exitedOf = async (): Promise<Record<string, unknown>> =>
      z
        .object({ exited: z.record(z.string(), z.unknown()) })
        .parse(await sup.request({ op: "status" })).exited;
    let exited = await exitedOf();
    for (let i = 0; i < 100 && Object.keys(exited).length === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
      exited = await exitedOf();
    }
    expect(exited).toEqual({ [String(quick.value.pid)]: { code: 3, signal: null } });
    await sup.cleanup();
  });

  it("takes over the claims of a dead supervisor of the same name, and holds its resources", async () => {
    const { stateDir, things } = scratch();
    const left = start("sleep", ["30"]);
    const claim = claimRunning("left", left, await readProcs(exec), "sleep", ["30"]);
    const paths = sessionPaths(stateDir, "s");
    const dead = start("sleep", ["30"]);
    dead.signal("SIGKILL");
    await dead.exited;
    const record = {
      session: "s",
      ownerPid: process.pid,
      startedAt: 0,
      lastTouch: 0,
      ttlMs: 60_000,
      keep: false,
      claims: [
        claim,
        { kind: "resource", type: "thing", id: thing(things, "T9"), startedByUs: true },
      ],
    };
    mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      paths.record,
      JSON.stringify({ record, supervisor: { pid: dead.pid, socket: paths.socket } }),
    );
    const sup = await startSup(stateDir, things);
    expect(await createHolders<string>(stateDir).others("thing", "T9", "other")).toEqual(["s"]);
    const report = await sup.cleanup();
    expect(report.items).toEqual([
      { what: "process left", outcome: "stopped" },
      { what: "thing T9", outcome: "stopped" },
    ]);
    expect((await left.exited).signal).toBe("SIGTERM");
  });
});

describe("Supervisor lifetime", () => {
  it("keeps a session alive while it is called, and ends it once it sits idle past its TTL", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things, { ttlMs: 500 });
    const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env });
    if (!launched.ok) throw new Error(launched.error.message);
    // Six calls 100 ms apart span 600 ms, longer than the TTL: each call refreshed it.
    for (let i = 0; i < 6; i++) {
      await sup.request({ op: "call", name: "echo", args: i });
      await new Promise((r) => setTimeout(r, 100));
    }
    expect([exists(sup.pid), exists(launched.value.pid)]).toEqual([true, true]);
    expect(await until(() => !exists(launched.value.pid) && !exists(sup.pid))).toBe(true);
  });

  it("keeps a kept session past its owner's death and its TTL, and stops it on cleanup", async () => {
    const { stateDir, things } = scratch();
    const owner = start("sleep", ["30"]);
    const sup = await startSup(stateDir, things, {
      keep: true,
      ttlMs: 50,
      deps: { ownerPid: owner.pid },
    });
    const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env });
    if (!launched.ok) throw new Error(launched.error.message);
    await sup.disarm();
    sup.detach();
    owner.signal("SIGKILL");
    await owner.exited;
    await new Promise((r) => setTimeout(r, 200));
    expect([exists(sup.pid), exists(launched.value.pid)]).toEqual([true, true]);
    const again = await Supervisor.adopt<"thing">("s", stateDir);
    expect((await again?.cleanup())?.items).toEqual([
      { what: "process sleeper", outcome: "stopped" },
    ]);
    expect(await until(() => !exists(launched.value.pid))).toBe(true);
  });

  it("tears the session down on TERM, INT and HUP", async () => {
    // One supervisor per signal, side by side.
    const sessions = await Promise.all(
      (["SIGTERM", "SIGINT", "SIGHUP"] as const).map(async (sig) => {
        const { stateDir, things } = scratch();
        const sup = await startSup(stateDir, things);
        const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env });
        if (!launched.ok) throw new Error(launched.error.message);
        await sup.disarm();
        process.kill(sup.pid, sig);
        return [sup.pid, launched.value.pid];
      }),
    );
    expect(await until(() => !sessions.flat().some(exists))).toBe(true);
  });
});

describe("Supervisor.onSignals", () => {
  it("runs cleanup on the first signal and exits 128 plus its number", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things);
    const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env });
    if (!launched.ok) throw new Error(launched.error.message);
    const codes: number[] = [];
    const cancel = sup.onSignals({ exit: (c) => codes.push(c), signals: ["SIGHUP"] });
    try {
      process.emit("SIGHUP", "SIGHUP");
      expect(await until(() => codes.length > 0)).toBe(true);
    } finally {
      cancel();
    }
    expect([codes, exists(launched.value.pid)]).toEqual([[129], false]);
  });

  it("lets go at once on the second signal while the supervisor finishes the cleanup", async () => {
    const { stateDir, things } = scratch();
    const sup = await startSup(stateDir, things);
    const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env });
    if (!launched.ok) throw new Error(launched.error.message);
    const codes: number[] = [];
    const cancel = sup.onSignals({ exit: (c) => codes.push(c), signals: ["SIGTERM"] });
    try {
      process.emit("SIGTERM", "SIGTERM");
      process.emit("SIGTERM", "SIGTERM");
      expect(codes).toEqual([143]);
    } finally {
      cancel();
    }
    expect(await until(() => !exists(launched.value.pid) && !exists(sup.pid))).toBe(true);
  });
});
