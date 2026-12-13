import { homedir } from "node:os";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import {
  argvSig,
  type Claim,
  executePlan,
  findOrphans,
  inProcessOwner,
  type OwnedRecord,
  type Proc,
  type TeardownAction,
  teardownPlan,
  watchdogVerdict,
} from "../src/index.ts";
import { fakeStopper } from "../src/testing/stopper.ts";
import { memoryHolders, recordingTeardownDeps } from "../src/testing/teardown.ts";

type R = "sim" | "runner";

const SERVER = "node server.js --port 4000";
const procs: Proc[] = [
  { pid: 1, ppid: 0, pgid: 1, cmd: "launchd" },
  { pid: 500, ppid: 1, pgid: 500, cmd: "claude" },
  { pid: 700, ppid: 500, pgid: 700, cmd: SERVER },
  { pid: 800, ppid: 500, pgid: 800, cmd: "vim notes.txt" },
  // What a leader 900 left in its group when it exited (a shell that backgrounded a server).
  { pid: 950, ppid: 1, pgid: 900, cmd: "node left-behind.js" },
];
const server: Claim<R> = {
  kind: "process",
  name: "server",
  pid: 700,
  pgid: 700,
  argvSig: argvSig(SERVER),
};

function record(claims: Claim<R>[], o: Partial<OwnedRecord<R>> = {}): OwnedRecord<R> {
  return {
    session: "a",
    ownerPid: 500,
    startedAt: 0,
    lastTouch: 0,
    ttlMs: 1000,
    keep: false,
    claims,
    ...o,
  };
}

const kinds = (plan: TeardownAction<R>[]): string[] =>
  plan.map((a) => (a.kind === "keep" ? `keep:${a.reason}` : a.kind));

describe("teardownPlan", () => {
  it.each<[string, Claim<R>, string]>([
    ["a live process whose argv matches is killed", server, "kill-group"],
    [
      "a pid that runs another command now is kept",
      { ...server, pid: 800, pgid: 800 },
      "keep:the pid runs another command now",
    ],
    ["a process that is gone is already gone", { ...server, pid: 999, pgid: 999 }, "already-gone"],
    [
      "a leader that is gone while its group runs has its group killed",
      { ...server, pid: 900, pgid: 900 },
      "kill-group",
    ],
    [
      "a claim that is not a group leader is kept",
      { ...server, pgid: 1 },
      "keep:not a group leader",
    ],
    [
      "an adopted resource is kept",
      { kind: "resource", type: "sim", id: "S1", startedByUs: false },
      "keep:adopted",
    ],
    [
      "a resource this session started is stopped",
      { kind: "resource", type: "sim", id: "S1", startedByUs: true },
      "stop-resource",
    ],
    ["a lock is released", { kind: "lock", path: "/x/l", token: "t" }, "release-lock"],
    ["a dir is removed", { kind: "dir", path: "/x/d", keepOnFailure: false }, "remove-dir"],
  ])("%s", (_name, claim, kind) => {
    expect(kinds(teardownPlan(record([claim]), { procs, otherHolders: () => [] }))).toEqual([
      kind,
      "save-record",
    ]);
  });

  it("hands a resource another session holds over to it", () => {
    const sim: Claim<R> = { kind: "resource", type: "sim", id: "S1", startedByUs: true };
    const plan = teardownPlan(record([sim]), { procs, otherHolders: () => ["a", "b"] });
    expect(plan[0]).toMatchObject({ kind: "hand-over", to: ["b"] });
  });

  it("waits on every process when the process table is empty", () => {
    expect(kinds(teardownPlan(record([server]), { procs: [], otherHolders: () => [] }))).toEqual([
      "unverified",
      "save-record",
    ]);
  });

  it("orders processes, resources, locks, dirs, then the record", () => {
    const claims: Claim<R>[] = [
      { kind: "dir", path: "/x/d", keepOnFailure: false },
      { kind: "lock", path: "/x/l", token: "t" },
      { kind: "resource", type: "sim", id: "S1", startedByUs: true },
      server,
    ];
    expect(kinds(teardownPlan(record(claims), { procs, otherHolders: () => [] }))).toEqual([
      "kill-group",
      "stop-resource",
      "release-lock",
      "remove-dir",
      "save-record",
    ]);
  });

  it("names claims without command lines or tokens", () => {
    const plan = teardownPlan(
      record([server, { kind: "lock", path: "/x/l", token: "canary-9f2c" }]),
      {
        procs,
        otherHolders: () => [],
      },
    );
    const text = JSON.stringify(plan.map((a) => ("what" in a ? a.what : "")));
    expect(text).not.toContain("--port");
    expect(text).not.toContain("canary-9f2c");
  });
});

describe("executePlan", () => {
  it("runs every step when one fails, and keeps only the failed claim", async () => {
    const sims = fakeStopper({ running: ["S1"], failStop: ["S1"] });
    const deps = recordingTeardownDeps<R>({ stoppers: { sim: sims }, procs });
    const claims: Claim<R>[] = [
      server,
      { kind: "resource", type: "sim", id: "S1", startedByUs: true },
      { kind: "lock", path: "/x/l", token: "t" },
    ];
    const report = await executePlan(
      teardownPlan(record(claims), { procs, otherHolders: () => [] }),
      deps,
    );
    expect(deps.calls).toEqual(["kill 700", "stop sim S1", "release /x/l", "save 1"]);
    expect(report.complete).toBe(false);
    expect(report.items.map((i) => i.outcome)).toEqual(["stopped", "failed", "stopped"]);
    expect(deps.saved[0]?.claims).toEqual([claims[1]]);
  });

  it.each<[string, Parameters<typeof recordingTeardownDeps<R>>[0], Claim<R>, string]>([
    ["a kill that does not take", { failKill: [700], procs }, server, "failed"],
    [
      "a resource type without a stopper",
      { procs },
      { kind: "resource", type: "runner", id: "R", startedByUs: true },
      "failed",
    ],
    [
      "a stop that leaves it running",
      { procs, stoppers: { sim: fakeStopper({ running: ["S1"], stuck: ["S1"] }) } },
      { kind: "resource", type: "sim", id: "S1", startedByUs: true },
      "failed",
    ],
    [
      "a lock someone else took over",
      { procs, contendedLocks: ["/x/l"] },
      { kind: "lock", path: "/x/l", token: "t" },
      "kept",
    ],
    [
      "a lock whose record could not be confirmed",
      { procs, unsureLocks: ["/x/l"] },
      { kind: "lock", path: "/x/l", token: "t" },
      "failed",
    ],
    [
      "a dir that cannot be removed",
      { procs, failDirs: ["/x/d"] },
      { kind: "dir", path: "/x/d", keepOnFailure: false },
      "failed",
    ],
  ])("reports %s", async (_name, o, claim, outcome) => {
    const report = await executePlan(
      teardownPlan(record([claim]), { procs, otherHolders: () => [] }),
      recordingTeardownDeps(o),
    );
    expect(report.items[0]?.outcome).toBe(outcome);
  });

  it("keeps a dir marked keepOnFailure after an earlier step failed, and removes it otherwise", async () => {
    const dir: Claim<R> = { kind: "dir", path: "/x/d", keepOnFailure: true };
    const failing = recordingTeardownDeps<R>({ failKill: [700], procs });
    await executePlan(
      teardownPlan(record([server, dir]), { procs, otherHolders: () => [] }),
      failing,
    );
    expect(failing.calls).not.toContain("remove /x/d");
    expect(failing.saved[0]?.claims).toEqual([server, dir]);
    const fine = recordingTeardownDeps<R>({ procs });
    await executePlan(teardownPlan(record([server, dir]), { procs, otherHolders: () => [] }), fine);
    expect(fine.calls).toContain("remove /x/d");
  });

  it("reports a failed record save and still reports every step", async () => {
    const deps = recordingTeardownDeps<R>({ procs, failSave: true });
    const report = await executePlan(
      teardownPlan(record([server]), { procs, otherHolders: () => [] }),
      deps,
    );
    expect(report.items.map((i) => i.outcome)).toEqual(["stopped", "failed"]);
    expect(report.complete).toBe(false);
  });

  it("turns a step that throws into a failed item", async () => {
    const deps = recordingTeardownDeps<R>({ procs });
    const report = await executePlan(
      teardownPlan(record([server]), { procs, otherHolders: () => [] }),
      {
        ...deps,
        killGroup: () => Promise.reject(new Error("refusing to signal")),
      },
    );
    expect(report.items[0]).toEqual({
      what: "process server",
      outcome: "failed",
      reason: "refusing to signal",
    });
  });
});

describe("a shared resource passes between sessions", () => {
  it("A boots, B adopts, A stops and keeps it for B, B stops and it shuts down", async () => {
    const holders = memoryHolders<R>();
    const sims = fakeStopper();
    const depsOf = (): ReturnType<typeof recordingTeardownDeps<R>> =>
      recordingTeardownDeps<R>({ stoppers: { sim: sims }, holders });
    const a = inProcessOwner(depsOf(), { session: "A" });
    const b = inProcessOwner(depsOf(), { session: "B" });
    sims.start("S1");
    a.claim({ kind: "resource", type: "sim", id: "S1", startedByUs: true });
    b.claim({ kind: "resource", type: "sim", id: "S1", startedByUs: true });
    const first = await a.cleanup();
    expect(first.items).toEqual([{ what: "sim S1", outcome: "kept", reason: "held by B" }]);
    expect(sims.running.has("S1")).toBe(true);
    const second = await b.cleanup();
    expect(second.items).toEqual([{ what: "sim S1", outcome: "stopped" }]);
    expect(sims.stops).toEqual(["S1"]);
  });

  it("stops it when the other holder left between plan and stop", async () => {
    const holders = memoryHolders<R>();
    const sims = fakeStopper({ running: ["S1"] });
    const deps = recordingTeardownDeps<R>({ stoppers: { sim: sims }, holders });
    const sim: Claim<R> = { kind: "resource", type: "sim", id: "S1", startedByUs: true };
    const report = await executePlan(
      teardownPlan(record([sim]), { procs, otherHolders: () => ["b"] }),
      deps,
    );
    expect(report.items[0]?.outcome).toBe("stopped");
  });

  it("never stops an adopted resource, held or not", async () => {
    const sims = fakeStopper({ running: ["S1"] });
    const owner = inProcessOwner(
      recordingTeardownDeps<R>({ stoppers: { sim: sims }, holders: memoryHolders() }),
    );
    owner.claim({ kind: "resource", type: "sim", id: "S1", startedByUs: false });
    const report = await owner.cleanup();
    expect([report.items[0]?.outcome, sims.stops]).toEqual(["kept", []]);
  });
});

describe("inProcessOwner", () => {
  it("keeps a failed claim for the next cleanup and drops the rest", async () => {
    let failing = true;
    const sims = fakeStopper({ running: ["S1"] });
    const deps = recordingTeardownDeps<R>({ stoppers: { sim: sims }, procs });
    const owner = inProcessOwner({
      ...deps,
      stoppers: {
        get: () => ({
          stop: async (id) => {
            if (failing) throw new Error("busy");
            await sims.stop(id);
          },
          isGone: (id) => sims.isGone(id),
        }),
      },
    });
    owner.claim(server);
    owner.claim({ kind: "resource", type: "sim", id: "S1", startedByUs: true });
    expect((await owner.cleanup()).complete).toBe(false);
    failing = false;
    const again = await owner.cleanup();
    expect(again.items).toEqual([{ what: "sim S1", outcome: "stopped" }]);
  });
});

describe("findOrphans", () => {
  const dead = record([server], { session: "dead", ownerPid: 4242 });
  it.each<[string, OwnedRecord<R>[], Proc[], string[]]>([
    ["acts on a record whose owner is dead", [dead], procs, ["kill-group", "save-record"]],
    ["leaves a record whose owner lives", [record([server])], procs, []],
    ["leaves a kept record", [{ ...dead, keep: true }], procs, []],
    ["does nothing without a process table", [dead], [], []],
  ])("%s", (_name, records, table, actions) => {
    const plan = findOrphans(records, table);
    expect(kinds(plan)).toEqual(actions);
    const kill = plan.find((a) => a.kind === "kill-group");
    expect(kill?.claim.pgid).toBe(actions.length > 0 ? 700 : undefined);
  });
});

describe("watchdogVerdict", () => {
  const r = record([], { lastTouch: 1000, ttlMs: 500 });
  it.each<[string, Parameters<typeof watchdogVerdict>[0], string]>([
    [
      "an unreadable record waits",
      { record: r, ownerAlive: false, now: 9999, unreadable: true },
      "wait",
    ],
    ["a missing record exits", { ownerAlive: true, now: 0, unreadable: false }, "exit"],
    [
      "a dead owner tears down",
      { record: r, ownerAlive: false, now: 1000, unreadable: false },
      "teardown",
    ],
    [
      "an idle session past its TTL tears down",
      { record: r, ownerAlive: true, now: 1501, unreadable: false },
      "teardown",
    ],
    [
      "a touched session waits",
      { record: r, ownerAlive: true, now: 1500, unreadable: false },
      "wait",
    ],
    [
      "a kept session survives its owner",
      { record: { ...r, keep: true }, ownerAlive: false, now: 9999, unreadable: false },
      "wait",
    ],
  ])("%s", (_name, input, verdict) => {
    expect(watchdogVerdict(input)).toBe(verdict);
  });

  it("refuses a resource claim of a type without a stopper when it is claimed", () => {
    const owner = inProcessOwner(recordingTeardownDeps<R>({ stoppers: { sim: fakeStopper() } }));
    owner.claim({ kind: "resource", type: "sim", id: "S1", startedByUs: true });
    expect(() =>
      owner.claim({ kind: "resource", type: "runner", id: "R", startedByUs: true }),
    ).toThrow("no stopper for the resource type runner: pass one to createStopperRegistry");
  });

  it.each([
    ["a relative path", "relative/x"],
    ["the home directory", homedir()],
    ["a direct child of the root", "/tmp"],
  ])("refuses a dir claim on %s when it is claimed, not at teardown", (_name, path) => {
    const owner = inProcessOwner(recordingTeardownDeps<R>({ stoppers: {} }));
    let thrown: unknown;
    try {
      owner.claim({ kind: "dir", path, keepOnFailure: false });
    } catch (e) {
      thrown = e;
    }
    expect(isInvariantError(thrown)).toBe(true);
    expect(String(thrown)).toContain(`refusing to remove ${path}:`);
  });
});
