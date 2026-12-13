// Real processes on the system probe: a SIGKILLed wrapper whose child keeps the lock, a lock released by
// token from another process, and several processes reclaiming one stale lock at once.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import { acquire, readHolder, releaseByToken, systemProbe, tryAcquire } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "keel-file-lock-proc-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const fixture = fileURLToPath(new URL("./fixtures/lock-child.ts", import.meta.url));
// No pid table reaches 2^30, so no process has it.
const DEAD_PID = 2 ** 30;

interface Child {
  readonly proc: ChildProcessWithoutNullStreams;
  next(): Promise<string>;
  /** The exit code; null when a signal ended the process. */
  exited(): Promise<number | null>;
}

function start(mode: "wrapper" | "race" | "beat", path: string): Child {
  // The child loads package source, so it needs the keel-source condition.
  const proc = spawn(process.execPath, ["--conditions=keel-source", fixture, mode, path]);
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let stderr = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exit = new Promise<number | null>((resolve) => proc.once("exit", (code) => resolve(code)));
  return {
    proc,
    async next() {
      const line = await lines.next();
      if (line.done === true) throw new Error(`child ended early: ${stderr}`);
      return line.value;
    },
    exited: () => exit,
  };
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

it("a SIGKILLed wrapper with a live child keeps the lock until the child dies", async () => {
  const path = join(root, "wrapper-lock");
  const wrapper = start("wrapper", path);
  let childPid: number | undefined;
  try {
    const started: unknown = JSON.parse(await wrapper.next());
    const pid: unknown =
      typeof started === "object" && started !== null
        ? Reflect.get(started, "childPid")
        : undefined;
    if (typeof pid !== "number") throw new Error("the wrapper did not report its child");
    childPid = pid;
    expect(readHolder(path)?.childPid).toBe(childPid);

    wrapper.proc.kill("SIGKILL");
    await wrapper.exited();
    const whileChildLives = tryAcquire({ path, liveness: { mode: "pid" } });
    expect(whileChildLives.ok ? "ok" : whileChildLives.error.kind).toBe("contended");

    kill(childPid);
    // The orphaned child is reaped by the system, not by us: wait on the lock, not on the clock.
    const after = await acquire({ path, liveness: { mode: "pid" }, pollMs: 5 });
    expect(after.ok).toBe(true);
    if (after.ok) after.value.release();
  } finally {
    wrapper.proc.kill("SIGKILL");
    if (childPid !== undefined) kill(childPid);
  }
});

it("another process releases a live holder's lock by its token", async () => {
  const path = join(root, "token-lock");
  const wrapper = start("wrapper", path);
  let childPid: number | undefined;
  try {
    const started: unknown = JSON.parse(await wrapper.next());
    const field = (k: string): unknown =>
      typeof started === "object" && started !== null ? Reflect.get(started, k) : undefined;
    const token = field("token");
    const pid = field("childPid");
    if (typeof token !== "string" || typeof pid !== "number") {
      throw new Error("the wrapper did not report its token and child");
    }
    childPid = pid;
    const wrong = releaseByToken(path, "canary-not-the-token");
    expect(wrong.ok ? wrong.value : wrong.error.kind).toBe("contended");
    expect(releaseByToken(path, token)).toEqual({ ok: true, value: "released" });
    expect(readdirSync(root).filter((n) => n.startsWith("token-lock"))).toEqual([]);
    const next = tryAcquire({ path, liveness: { mode: "pid" } });
    expect(next.ok).toBe(true);
    if (next.ok) next.value.release();
  } finally {
    wrapper.proc.kill("SIGKILL");
    if (childPid !== undefined) kill(childPid);
  }
});

it("processes reclaiming one stale lock at once give one winner", async () => {
  const path = join(root, "race-lock");
  const self = systemProbe();
  // A lock left by a dead process on this host: the stale case every racer must judge.
  const stale = tryAcquire({
    path,
    liveness: { mode: "pid" },
    pid: DEAD_PID,
    instanceId: "gone",
    host: self.host,
    isAlive: self.isAlive,
  });
  expect(stale.ok).toBe(true);

  const racers = [start("race", path), start("race", path), start("race", path)];
  try {
    expect(await Promise.all(racers.map((r) => r.next()))).toEqual(["ready", "ready", "ready"]);
    for (const r of racers) r.proc.stdin.write("go\n");
    const outcomes = await Promise.all(racers.map((r) => r.next()));
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "contended")).toHaveLength(2);
    expect(readHolder(path)?.pid).not.toBe(DEAD_PID);
    for (const r of racers) r.proc.stdin.end();
    await Promise.all(racers.map((r) => r.exited()));
    expect(readdirSync(root).filter((n) => n.startsWith("race-lock"))).toEqual([]);
  } finally {
    for (const r of racers) r.proc.kill("SIGKILL");
  }
});

it("an auto heartbeat never holds a process open, whatever clock the lock was given", async () => {
  const path = join(root, "beat-lock");
  const child = start("beat", path);
  try {
    expect(await child.next()).toBe("held");
    // A referenced beat would keep the child alive, and this wait would run into the test timeout.
    expect(await child.exited()).toBe(0);
    expect(readHolder(path)?.pid).toBe(child.proc.pid);
  } finally {
    child.proc.kill("SIGKILL");
  }
});
