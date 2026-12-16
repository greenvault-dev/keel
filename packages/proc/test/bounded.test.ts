import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { boundedExec, EXEC_EXIT, runBounded } from "../src/index.ts";
import { clock, env, exists, reap, scratchDir, until } from "./support.ts";

const run = (script: string, o: Partial<Parameters<typeof runBounded>[2]> = {}) =>
  runBounded("sh", ["-c", script], { timeoutMs: 5000, env, clock, ...o });

/** The pid a script wrote to a file with `echo $! > file` (the run may end before its output is read). */
const pidFile = (): { path: string; script: string; pid(): number } => {
  const path = join(scratchDir("proc-bounded-"), "pid");
  return {
    path,
    script: `sleep 30 & echo $! > ${path}`,
    pid: () => {
      const pid = Number(readFileSync(path, "utf8").trim());
      reap(pid);
      return pid;
    },
  };
};

describe("runBounded", () => {
  it("streams a guarded command and reaps its child when the consumer aborts", async () => {
    const bg = pidFile();
    const r = await run(`${bg.script}; echo ready; wait`, {
      guardOwner: true,
      streamOnly: true,
      onLine: () => "abort",
    });
    expect(r).toMatchObject({ ok: true, value: { aborted: true, tail: ["ready"], stdout: "" } });
    expect(await until(() => !exists(bg.pid()))).toBe(true);
  });

  it("collects output, the exit code and the last lines of both streams", async () => {
    const r = await run(
      'printf "a\\nb\\r\\n"; sleep 0.02; printf "c\\n" >&2; sleep 0.02; printf "partial"; exit 2',
      { tailLines: 3 },
    );
    expect(r).toStrictEqual({
      ok: true,
      value: {
        code: 2,
        stdout: "a\nb\r\npartial",
        stderr: "c\n",
        timedOut: false,
        aborted: false,
        tail: ["b", "c", "partial"],
      },
    });
  });

  it("calls onLine for every line of both streams, in arrival order", async () => {
    const lines: string[] = [];
    await run("echo one; sleep 0.02; echo two >&2; sleep 0.02; echo three", {
      onLine: (l) => (lines.push(l), "continue"),
    });
    expect(lines).toStrictEqual(["one", "two", "three"]);
  });

  it("stops the whole group when the deadline passes", async () => {
    const bg = pidFile();
    const r = await run(`${bg.script}; echo started; wait`, { timeoutMs: 100, graceMs: 500 });
    expect(r.ok && [r.value.timedOut, r.value.aborted, r.value.code, r.value.tail]).toStrictEqual([
      true,
      false,
      143,
      ["started"],
    ]);
    expect(await until(() => !exists(bg.pid()))).toBe(true);
  });

  it("stops the whole group early when onLine answers abort", async () => {
    const bg = pidFile();
    const r = await run(`${bg.script}; echo owner-only; wait`, {
      onLine: (l) => (l === "owner-only" ? "abort" : "continue"),
    });
    expect(r.ok && [r.value.aborted, r.value.timedOut, r.value.code]).toStrictEqual([
      true,
      false,
      143,
    ]);
    expect(await until(() => !exists(bg.pid()))).toBe(true);
  });

  it("stops the whole group when the signal aborts", async () => {
    const bg = pidFile();
    const controller = new AbortController();
    const r = await run(`${bg.script}; echo up; wait`, {
      signal: controller.signal,
      onLine: () => (controller.abort(), "continue"),
    });
    expect(r.ok && r).toMatchObject({ value: { aborted: true, timedOut: false } });
    expect(await until(() => !exists(bg.pid()))).toBe(true);
  });

  it("is aborted before anything starts when the signal already aborted", async () => {
    const r = await run("echo never", { signal: AbortSignal.abort() });
    expect(!r.ok && r.error.kind).toBe("aborted");
  });

  it("leaves nothing of its group behind after a normal exit", async () => {
    const r = await run("sleep 30 & echo $!", { graceMs: 500 });
    const pid = r.ok ? Number(r.value.stdout.trim()) : 0;
    reap(pid);
    expect([r.ok && r.value.code, await until(() => !exists(pid))]).toStrictEqual([0, true]);
  });

  it("reports spawn_failed for a missing program", async () => {
    const r = await runBounded("proc-test-missing-program", [], { timeoutMs: 1000, env, clock });
    expect(r.ok ? "ran" : [r.error.kind, r.error.message]).toStrictEqual([
      "spawn_failed",
      "proc-test-missing-program could not start (ENOENT)",
    ]);
  });

  it("names EACCES for a program without execute permission", async () => {
    const program = join(scratchDir("proc-bounded-"), "noexec.sh");
    writeFileSync(program, "#!/bin/sh\n", { mode: 0o644 });
    const r = await runBounded(program, [], { timeoutMs: 1000, env, clock });
    expect(r.ok ? "ran" : r.error.message).toBe(`${program} could not start (EACCES)`);
  });

  it("rejects with the error of a throwing onLine, after stopping the group", async () => {
    const bg = pidFile();
    const boom = new Error("boom");
    await expect(
      run(`${bg.script}; echo x; wait`, {
        onLine: () => {
          throw boom;
        },
      }),
    ).rejects.toBe(boom);
    expect(await until(() => !exists(bg.pid()))).toBe(true);
  });

  it.each([0, -5])("throws an InvariantError for timeoutMs %s", (timeoutMs) => {
    let caught: unknown;
    try {
      void run("true", { timeoutMs });
    } catch (e) {
      caught = e;
    }
    expect(isInvariantError(caught)).toBe(true);
  });
});

describe("boundedExec", () => {
  const exec = boundedExec({ clock, env: { ...env, BASE: "base", OVER: "base" } });

  it("lays the call's env over its own", async () => {
    const out = await exec("sh", ["-c", 'printf "%s %s" "$BASE" "$OVER"'], {
      env: { OVER: "call" },
    });
    expect(out).toStrictEqual({ code: 0, stdout: "base call", stderr: "" });
  });

  it("reports a timeout with the output so far", async () => {
    const out = await exec("sh", ["-c", "echo so-far; sleep 30"], { timeoutMs: 150 });
    expect(out).toStrictEqual({ code: EXEC_EXIT.timedOut, stdout: "so-far\n", stderr: "" });
  });

  it("reports a missing program on stderr", async () => {
    const out = await exec("proc-test-missing-program", []);
    expect([out.code, out.stderr]).toStrictEqual([
      EXEC_EXIT.cannotStart,
      "proc-test-missing-program could not start (ENOENT)",
    ]);
  });
});
