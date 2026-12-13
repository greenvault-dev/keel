// Teardown against real processes, a real lock and real directories: what proc stops, it started; what it
// did not start survives.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { keySegment } from "@keel-kit/base/paths";
import { tryAcquire } from "@keel-kit/file-lock";
import { describe, expect, it } from "vitest";
import {
  assertRemovableDir,
  boundedExec,
  type Claim,
  claimRunning,
  createHolders,
  createStopperRegistry,
  executePlan,
  inProcessOwner,
  nodeTeardownDeps,
  processClaim,
  readProcs,
  teardownPlan,
} from "../src/index.ts";
import { clock, env, exists, printedPids, scratchDir, start, until } from "./support.ts";

const exec = boundedExec({ clock, env });
const scratch = (): string => scratchDir("proc-teardown-");
const deps = (): ReturnType<typeof nodeTeardownDeps<string>> =>
  nodeTeardownDeps<string>({
    stoppers: createStopperRegistry<string>([]),
    saveRecord: () => Promise.resolve(),
    exec,
    clock,
    graceMs: 200,
  });

async function tearDown(claims: Claim<string>[]): Promise<Awaited<ReturnType<typeof executePlan>>> {
  const record = {
    session: "t",
    ownerPid: process.pid,
    startedAt: 0,
    lastTouch: 0,
    ttlMs: 1,
    keep: false,
    claims,
  };
  const plan = teardownPlan(record, { procs: await readProcs(exec), otherHolders: () => [] });
  return executePlan(plan, deps());
}

describe("process claims", () => {
  it("signs a claim from the process table, so a shebang script still matches", async () => {
    const dir = scratch();
    const script = join(dir, "serve");
    writeFileSync(script, "#!/bin/sh\nsleep 30\n");
    chmodSync(script, 0o755);
    const child = start(script, []);
    const procs = await readProcs(exec);
    const observed = claimRunning("serve", child, procs, script, []);
    expect(observed.argvSig).not.toBe(processClaim("serve", child, script, []).argvSig);
    expect((await tearDown([observed])).items[0]?.outcome).toBe("stopped");
    expect((await child.exited).signal).toBe("SIGTERM");
  });

  it("stops the whole group of a claimed leader", async () => {
    const child = start("sh", ["-c", "sleep 30 & echo $!; sleep 30 & echo $!; wait"]);
    const members = await printedPids(child.stdout, 2);
    const claim = claimRunning("pair", child, await readProcs(exec), "sh", []);
    const report = await tearDown([claim]);
    expect(report).toEqual({
      items: [{ what: "process pair", outcome: "stopped" }],
      complete: true,
    });
    expect(await until(() => !members.some(exists))).toBe(true);
  });

  it("stops what a claimed leader left in its group after it exited", async () => {
    const child = start("sh", ["-c", "sleep 30 & echo $!; exit 0"]);
    const [left = 0] = await printedPids(child.stdout, 1);
    await child.exited;
    const owner = inProcessOwner(deps());
    owner.claim(claimRunning("shell", child, await readProcs(exec), "sh", []));
    expect(await owner.cleanup()).toEqual({
      items: [{ what: "process shell", outcome: "stopped" }],
      complete: true,
    });
    expect(await until(() => !exists(left))).toBe(true);
  });

  it("never signals a pid that now runs another command", async () => {
    const stranger = start("sleep", ["31"]);
    const stale = processClaim("old", stranger, "sleep", ["30"]);
    const report = await tearDown([stale]);
    expect(report.items[0]).toEqual({
      what: "process old",
      outcome: "kept",
      reason: "the pid runs another command now",
    });
    expect(exists(stranger.pid)).toBe(true);
  });

  it("refuses to signal its own group, reports it failed, and runs the next step", async () => {
    const dir = join(scratch(), "d");
    mkdirSync(dir);
    const own: Claim<string> = {
      kind: "process",
      name: "self",
      pid: process.pid,
      pgid: process.pid,
      argvSig: "x",
    };
    const procs = await readProcs(exec);
    const self = procs.find((p) => p.pid === process.pid);
    const claims: Claim<string>[] = [
      {
        ...own,
        argvSig: claimRunning(
          "self",
          { pid: process.pid, pgid: process.pid },
          self ? [self] : [],
          "",
          [],
        ).argvSig,
      },
      { kind: "dir", path: dir, keepOnFailure: false },
    ];
    const report = await executePlan(
      teardownPlan(
        { session: "t", ownerPid: 1, startedAt: 0, lastTouch: 0, ttlMs: 1, keep: false, claims },
        { procs, otherHolders: () => [] },
      ),
      deps(),
    );
    expect(report.items.map((i) => i.outcome)).toEqual(["failed", "stopped"]);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("lock and dir claims", () => {
  it("releases a lock by its token and removes a directory", async () => {
    const dir = scratch();
    const lock = tryAcquire({ path: join(dir, "lock"), liveness: { mode: "pid" } });
    if (!lock.ok) throw new Error(lock.error.message);
    const work = join(dir, "work");
    mkdirSync(work);
    writeFileSync(join(work, "f"), "x");
    const report = await tearDown([
      { kind: "lock", path: join(dir, "lock"), token: lock.value.token },
      { kind: "dir", path: work, keepOnFailure: false },
    ]);
    expect(report.items.map((i) => i.outcome)).toEqual(["stopped", "stopped"]);
    expect([existsSync(join(dir, "lock")), existsSync(work), lock.value.lost]).toEqual([
      false,
      false,
      true,
    ]);
  });

  it.each([
    "/",
    "/tmp",
    "/var/tmp",
    "relative/dir",
    "/a/../b",
    "/usr/local",
    "/opt/homebrew",
    homedir(),
    `${homedir()}/`,
    join(homedir(), ".."),
    join(homedir(), "Documents"),
    join(homedir(), "not-there-yet"),
    tmpdir(),
    realpathSync(tmpdir()),
    realpathSync("/tmp"),
    join(tmpdir(), ".."),
  ])("refuses to remove %s, also under its real path", (path) => {
    expect(() => assertRemovableDir(path)).toThrow(/refusing/);
  });

  it("refuses a path whose links lead to a kept directory, and accepts a folder inside one", () => {
    const dir = scratch();
    symlinkSync(homedir(), join(dir, "home-link"));
    symlinkSync(tmpdir(), join(dir, "tmp-link"));
    symlinkSync("/", join(dir, "root-link"));
    expect(() => assertRemovableDir(join(dir, "home-link", "Documents"))).toThrow(/home directory/);
    expect(() => assertRemovableDir(join(dir, "root-link", "usr"))).toThrow(/root/);
    expect(() => assertRemovableDir(join(dir, "root-link", "usr", "local"))).toThrow(/system/);
    expect(() => assertRemovableDir(join(dir, "tmp-link", "x", "y"))).not.toThrow();
    // The link itself is what rm removes, never its target.
    expect(() => assertRemovableDir(join(dir, "tmp-link"))).not.toThrow();
    expect(() => assertRemovableDir(join(dir, "work"))).not.toThrow();
    expect(() => assertRemovableDir("/tmp/scratch-folder")).not.toThrow();
  });
});

describe("holders on disk", () => {
  it("counts live holds of other sessions, an unreadable one included, and not dead ones", async () => {
    const dir = scratch();
    const alive = new Set([process.pid]);
    const holders = createHolders<string>(dir, { isAlive: (pid) => alive.has(pid) });
    await holders.add("sim", "S1", { session: "a", pid: process.pid });
    await holders.add("sim", "S1", { session: "b", pid: process.pid });
    await holders.add("sim", "S1", { session: "gone", pid: 4_194_305 });
    expect(await holders.others("sim", "S1", "a")).toEqual(["b"]);
    writeFileSync(join(dir, "holders", "sim", keySegment("S1"), "c.json"), "{");
    expect(await holders.others("sim", "S1", "a")).toEqual(["b", "c"]);
    await holders.drop("sim", "S1", "b");
    expect(await holders.others("sim", "S1", "a")).toEqual(["c"]);
  });

  it("removes a resource's folder with its last hold and keeps it while a hold is left", async () => {
    const dir = scratch();
    const holders = createHolders<string>(dir);
    await holders.add("sim", "S1", { session: "a", pid: process.pid });
    await holders.add("sim", "S1", { session: "b", pid: process.pid });
    await holders.add("sim", "S2", { session: "a", pid: process.pid });
    await holders.drop("sim", "S1", "a");
    expect(await holders.others("sim", "S1", "a")).toEqual(["b"]);
    await holders.drop("sim", "S1", "b");
    expect(readdirSync(join(dir, "holders", "sim"))).toEqual([keySegment("S2")]);
    await holders.drop("sim", "S2", "a");
    expect(readdirSync(join(dir, "holders"))).toEqual([]);
    await holders.add("sim", "S1", { session: "a", pid: process.pid });
    expect(await holders.others("sim", "S1", "b")).toEqual(["a"]);
  });
});

describe("inProcessOwner with real deps", () => {
  it("stops what it started and leaves what it did not", async () => {
    const mine = start("sleep", ["30"]);
    const theirs = start("sleep", ["30"]);
    const owner = inProcessOwner(deps());
    owner.claim(claimRunning("mine", mine, await readProcs(exec), "sleep", ["30"]));
    const report = await owner.cleanup();
    expect(report.complete).toBe(true);
    expect((await mine.exited).signal).toBe("SIGTERM");
    expect(exists(theirs.pid)).toBe(true);
  });
});
