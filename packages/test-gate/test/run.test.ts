// runGated with real processes and a real lock: exit codes, the lock taken and given back, the nested
// and unusable cases, and the signals a gate forwards to its command's group. One case runs a fake
// command through the spawn and killGroup seams.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { type Cancel, systemClock } from "@keel-kit/base";
import { acquire, readHolder } from "@keel-kit/file-lock";
import { type Logger, noopLogger } from "@keel-kit/log";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import {
  type Child,
  type ChildExit,
  type GroupSignal,
  killGroup,
  type SpawnGroup,
  spawnGroup,
} from "@keel-kit/proc";
import { afterEach, expect, it } from "vitest";
import {
  GATE_ENV,
  type GateSignal,
  gateLockPath,
  type KillGroup,
  poolKey,
  type RunGatedDeps,
  runGated,
} from "../src/index.ts";
import { tempDir } from "../src/vitest.ts";

const clock = systemClock();
const POOL = "unit";
const started: Child[] = [];

afterEach(async () => {
  for (const child of started.splice(0)) {
    if (child.pgid > 1) await killGroup(child.pgid, { graceMs: 0, clock });
  }
});

interface Harness {
  readonly deps: RunGatedDeps;
  readonly lock: string;
  readonly lines: string[];
  readonly children: Child[];
  /** Delivers a signal to the gate as the terminal would. */
  send(sig: GateSignal): void;
  /** The first line the first command wrote to stdout, once it has started. */
  firstLine(): Promise<string>;
}

/** A gate over a fresh state root whose commands write stdout to a pipe the test reads. */
function harness(o?: Partial<RunGatedDeps>): Harness {
  const state = tempDir("keel-test-gate-run-");
  const lines: string[] = [];
  const children: Child[] = [];
  const handlers = new Map<GateSignal, () => void>();
  const { promise: first, resolve } = Promise.withResolvers<Child>();
  const spawn: SpawnGroup = (cmd, args, so) => {
    const r = spawnGroup(cmd, args, { ...so, stdio: ["ignore", "pipe", "ignore"] });
    if (r.ok) {
      children.push(r.value);
      started.push(r.value);
      resolve(r.value);
    }
    return r;
  };
  return {
    deps: {
      paths: { state, cache: state },
      spawn,
      env: { PATH: process.env.PATH },
      clock,
      pollMs: 5,
      stderr: (line) => lines.push(line),
      onSignal: (sig, cb): Cancel => {
        handlers.set(sig, cb);
        return () => handlers.delete(sig);
      },
      ...o,
    },
    lock: gateLockPath({ state }, POOL),
    lines,
    children,
    send: (sig) => handlers.get(sig)?.(),
    firstLine: async () => firstLine((await first).stdout),
  };
}

async function firstLine(stream: Readable | null): Promise<string> {
  if (stream === null) return "";
  let text = "";
  for await (const chunk of stream) {
    text += String(chunk);
    if (text.includes("\n")) break;
  }
  return text.split("\n")[0] ?? "";
}

/** Resolves once pid is gone; the test's own timeout bounds the wait. */
async function gone(pid: number): Promise<void> {
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

it.each<[string, string[], number]>([
  ["the command's exit code", ["sh", "-c", "exit 3"], 3],
  ["0 for a command that succeeds", ["true"], 0],
  ["128 + n for a command ended by signal n", ["sh", "-c", "kill -TERM $$"], 143],
  ["127 for a command that cannot start", ["/nonexistent/keel-test-gate-command"], 127],
  ["2 for a usage error", ["--bogus"], 2],
  ["0 for help", ["--help"], 0],
])("runGated returns %s", async (_name, argv, code) => {
  const h = harness();
  expect(await runGated(["--pool", POOL, ...argv], h.deps)).toBe(code);
  expect(readHolder(h.lock)).toBeUndefined();
});

it("gives the command the gate flag and the forwarded arguments, without a --", async () => {
  const h = harness();
  const run = runGated(
    ["--pool", POOL, "--", "sh", "-c", 'echo "$KEEL_TEST_GATE $*"', "sh", "--", "a"],
    h.deps,
  );
  expect(await h.firstLine()).toBe("1 a");
  expect(await run).toBe(0);
});

it("with --keep-dashes gives the command every -- as written", async () => {
  const h = harness();
  const run = runGated(
    [
      "--pool",
      POOL,
      "--keep-dashes",
      "--",
      process.execPath,
      "-e",
      "console.log(JSON.stringify(process.argv.slice(1)))",
      "--",
      "--x",
      "--",
      "y",
    ],
    h.deps,
  );
  expect(await h.firstLine()).toBe('["--x","--","y"]');
  expect(await run).toBe(0);
});

it("records the command's pid in the lock while it runs and releases it afterwards", async () => {
  const h = harness();
  const done = join(tempDir("keel-test-gate-run-"), "done");
  const run = runGated(
    ["--pool", POOL, "sh", "-c", 'echo $$; while [ ! -e "$1" ]; do sleep 0.01; done', "sh", done],
    h.deps,
  );
  const pid = Number(await h.firstLine());
  const holder = readHolder(h.lock);
  writeFileSync(done, "");
  expect(holder?.childPid).toBe(pid);
  expect(holder?.pid).toBe(process.pid);
  expect(holder?.label).toMatch(/^sh -c .* in /);
  expect(await run).toBe(0);
  expect(readHolder(h.lock)).toBeUndefined();
});

it("runs a command whose arguments hold a URL, a line break or a secret under the lock", async () => {
  const h = harness();
  const done = join(tempDir("keel-test-gate-run-"), "done");
  const script = 'echo $$\nwhile [ ! -e "$2" ]; do sleep 0.01; done';
  const run = runGated(
    ["--pool", POOL, "sh", "-c", script, "--base-url=http://localhost:3000", "--token=s3", done],
    h.deps,
  );
  const pid = Number(await h.firstLine());
  const holder = readHolder(h.lock);
  writeFileSync(done, "");
  expect(holder?.childPid).toBe(pid);
  expect(holder?.label).toMatch(
    /^sh -c echo \$\$; while .* --base-url=\[url\] --token=\[redacted\] /,
  );
  expect(await run).toBe(0);
});

it("waits for the holder, names it, and runs once the lock is free", async () => {
  const h = harness();
  const held = await acquire({ path: h.lock, liveness: { mode: "pid" }, label: "an earlier gate" });
  if (!held.ok) throw new Error(held.error.message);
  const deps: RunGatedDeps = {
    ...h.deps,
    stderr: (line) => {
      h.lines.push(line);
      if (line.includes("waiting for")) held.value.release();
    },
  };
  expect(await runGated(["--pool", POOL, "true"], deps)).toBe(0);
  expect(h.lines[0]).toMatch(/^keel-test-gate: waiting for pid \d+ .*an earlier gate \(lock .*\)$/);
  expect(h.lines[0]).toContain(`(lock ${h.lock})`);
  expect(h.lines[1]).toMatch(/^keel-test-gate: took the lock after \d+\.\d s$/);
});

it("inside a gated run it runs at once, without the lock its parent holds", async () => {
  const h = harness({ env: { PATH: process.env.PATH, [GATE_ENV]: "1" } });
  const held = await acquire({ path: h.lock, liveness: { mode: "pid" } });
  if (!held.ok) throw new Error(held.error.message);
  const logger = memoryLogger();
  const run = runGated(["--pool", POOL, "sh", "-c", 'echo "$KEEL_TEST_GATE"'], {
    ...h.deps,
    logger,
  });
  expect(await h.firstLine()).toBe("1");
  expect(await run).toBe(0);
  expect(h.lines).toEqual([]);
  expect(logger.lines.map((l) => l.event)).toContain("gate_nested");
  expect(readHolder(h.lock)?.token).toBe(held.value.token);
  held.value.release();
});

it("runs without the lock, and says so, when the lock folder cannot be made", async () => {
  const state = join(tempDir("keel-test-gate-run-"), "state");
  writeFileSync(state, "a file where the state folder should be");
  const h = harness();
  const logger = memoryLogger();
  const run = runGated(["--pool", POOL, "sh", "-c", 'echo "[$KEEL_TEST_GATE]"'], {
    ...h.deps,
    logger,
    paths: { state, cache: state },
  });
  expect(await h.firstLine()).toBe("[]");
  expect(await run).toBe(0);
  expect(h.lines[0]).toMatch(/cannot be used \(ENOTDIR\); running without it$/);
  expect(logger.lines).toContainEqual(
    expect.objectContaining({ event: "gate_unusable", reason: "unusable", errno: "ENOTDIR" }),
  );
});

it("runs without the lock when the lock itself cannot be taken", async () => {
  const h = harness();
  // The folder is fine; a file where the lock's directory belongs makes file-lock report it unusable.
  mkdirSync(dirname(h.lock), { recursive: true, mode: 0o700 });
  writeFileSync(h.lock, "not a lock");
  const logger = memoryLogger();
  const run = runGated(["--pool", POOL, "sh", "-c", 'echo "[$KEEL_TEST_GATE]"'], {
    ...h.deps,
    logger,
  });
  expect(await h.firstLine()).toBe("[]");
  expect(await run).toBe(0);
  expect(h.lines[0]).toMatch(/cannot be used \(ENOTDIR\); running without it$/);
  expect(logger.lines).toContainEqual(
    expect.objectContaining({ event: "gate_unusable", reason: "unusable", errno: "ENOTDIR" }),
  );
  expect(logger.lines.map((l) => l.event)).toContain("file_lock.unusable");
});

it("a signal while waiting ends the wait with 128 + n and starts nothing", async () => {
  const h = harness();
  const held = await acquire({ path: h.lock, liveness: { mode: "pid" } });
  if (!held.ok) throw new Error(held.error.message);
  const deps: RunGatedDeps = {
    ...h.deps,
    stderr: (line) => {
      if (line.includes("waiting for")) h.send("SIGTERM");
    },
  };
  expect(await runGated(["--pool", POOL, "true"], deps)).toBe(143);
  expect(h.children).toEqual([]);
  held.value.release();
});

it("a signal after the lock is taken and before the command starts starts nothing", async () => {
  const h = harness();
  const logger: Logger = {
    ...noopLogger,
    info: (event) => {
      if (event === "gate_acquired") h.send("SIGTERM");
    },
  };
  expect(await runGated(["--pool", POOL, "true"], { ...h.deps, logger })).toBe(143);
  expect(h.children).toEqual([]);
  expect(readHolder(h.lock)).toBeUndefined();
});

it("forwards a signal to the command's group and returns 128 + n", async () => {
  const h = harness();
  const run = runGated(["--pool", POOL, "sh", "-c", "echo up; exec sleep 5"], h.deps);
  expect(await h.firstLine()).toBe("up");
  h.send("SIGINT");
  expect(await run).toBe(130);
  expect(h.children[0]?.exit()?.signal).toBe("SIGINT");
  expect(readHolder(h.lock)).toBeUndefined();
});

it("a command that handles a forwarded signal and exits with its own code is named on stderr", async () => {
  const h = harness();
  const run = runGated(
    ["--pool", POOL, "sh", "-c", "trap 'exit 9' INT; echo up; while :; do sleep 0.05; done"],
    h.deps,
  );
  expect(await h.firstLine()).toBe("up");
  h.send("SIGINT");
  expect(await run).toBe(130);
  expect(h.lines).toContain(
    "keel-test-gate: the command exited with 9 after SIGINT; exiting with 130",
  );
});

it("says that a relative KEEL_STATE_HOME is ignored and where the lock goes instead", async () => {
  const h = harness({ env: { PATH: process.env.PATH, KEEL_STATE_HOME: "rel-state" } });
  const logger = memoryLogger();
  expect(await runGated(["--pool", POOL, "true"], { ...h.deps, logger })).toBe(0);
  expect(h.lines).toEqual([
    `keel-test-gate: ignoring KEEL_STATE_HOME=rel-state, which is not an absolute path; the lock goes under ${h.deps.paths.state}`,
  ]);
  expect(logger.lines).toContainEqual(
    expect.objectContaining({ event: "gate_path_ignored", name: "KEEL_STATE_HOME" }),
  );
});

it("a forwarded signal reaches every member of the group, not only the leader", async () => {
  const stops: number[] = [];
  // No stop after the leader exits: only the forwarded signal can end the member.
  const kill: KillGroup = async (pgid) => {
    stops.push(pgid);
    return { killed: false, escalated: false };
  };
  const h = harness({ graceMs: 60_000, killGroup: kill });
  const run = runGated(["--pool", POOL, "sh", "-c", "sleep 5 & echo $!; wait"], h.deps);
  const member = Number(await h.firstLine());
  h.send("SIGTERM");
  expect(await run).toBe(143);
  await gone(member);
  expect(stops).toEqual([h.children[0]?.pgid]);
});

it("stops a group that ignores the forwarded signal once the grace has passed", async () => {
  const h = harness({ graceMs: 20 });
  const run = runGated(["--pool", POOL, "sh", "-c", 'trap "" INT; echo up; exec sleep 5'], h.deps);
  expect(await h.firstLine()).toBe("up");
  h.send("SIGINT");
  expect(await run).toBe(130);
  expect(h.children[0]?.exit()?.signal).toBe("SIGTERM");
});

it("a second signal kills the group at once", async () => {
  const h = harness({ graceMs: 60_000 });
  const run = runGated(
    ["--pool", POOL, "sh", "-c", 'trap "" INT HUP; echo up; exec sleep 5'],
    h.deps,
  );
  expect(await h.firstLine()).toBe("up");
  h.send("SIGHUP");
  h.send("SIGINT");
  expect(await run).toBe(129);
  expect(h.children[0]?.exit()?.signal).toBe("SIGKILL");
});

it("stops what the command left running in its group before it gives the lock back", async () => {
  const h = harness();
  const run = runGated(["--pool", POOL, "sh", "-c", "sleep 5 & echo $!"], h.deps);
  const left = Number(await h.firstLine());
  expect(await run).toBe(0);
  expect(() => process.kill(left, 0)).toThrow();
});

/** A command that never runs: it ends with the first signal sent to its group. */
function fakeChild(pgid: number): Child & { readonly sent: GroupSignal[] } {
  const sent: GroupSignal[] = [];
  const { promise, resolve } = Promise.withResolvers<ChildExit>();
  let ended: ChildExit | undefined;
  return {
    pid: pgid,
    pgid,
    stdin: null,
    stdout: null,
    stderr: null,
    exited: promise,
    exit: () => ended,
    sent,
    signal: (sig) => {
      sent.push(sig);
      ended ??= { code: null, signal: sig };
      resolve(ended);
      return true;
    },
    onError: () => () => {},
  };
}

it("with a fake command, sends every signal through the seams and none to its pgid", async () => {
  const child = fakeChild(1);
  const stops: number[] = [];
  const { promise: spawned, resolve } = Promise.withResolvers<void>();
  const h = harness({
    spawn: () => {
      resolve();
      return { ok: true, value: child };
    },
    killGroup: async (pgid) => {
      stops.push(pgid);
      return { killed: true, escalated: false };
    },
  });
  const run = runGated(["--pool", POOL, "fake-command"], h.deps);
  await spawned;
  h.send("SIGQUIT");
  expect(await run).toBe(131);
  expect(child.sent).toEqual(["SIGQUIT"]);
  expect(stops).toEqual([1]);
  expect(readHolder(h.lock)).toBeUndefined();
});

it("takes the repository's pool when none is named", async () => {
  const h = harness();
  const cwd = tempDir("keel-test-gate-run-cwd-");
  execFileSync("git", ["-C", cwd, "init", "-q"], { stdio: "ignore" });
  appendFileSync(
    join(cwd, ".git", "config"),
    '[remote "origin"]\n\turl = https://example.com/o/r\n',
  );
  const sub = join(cwd, "sub");
  mkdirSync(sub);
  const run = runGated(["sh", "-c", 'ls "$1"', "sh", join(h.deps.paths.state, "test-gate")], {
    ...h.deps,
    cwd: sub,
  });
  const listed = await h.firstLine();
  expect(await run).toBe(0);
  expect(await poolKey(sub)).toBe("example.com/o/r");
  expect(listed).toBe(basename(gateLockPath(h.deps.paths, "example.com/o/r")));
});
