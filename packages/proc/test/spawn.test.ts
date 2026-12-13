import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { ProcFailures, spawnGroup } from "../src/index.ts";
import { env, readAll, scratchDir, start } from "./support.ts";

const ONE = "canary-a41f09c7e2";
const TWO = "canary-77d2b8e015";

describe("spawnGroup", () => {
  it("leads its own process group", async () => {
    const child = start("sh", ["-c", "ps -o pgid= -p $$"], { stdio: ["ignore", "pipe", "ignore"] });
    expect(child.pgid).toBe(child.pid);
    expect(Number((await readAll(child.stdout)).trim())).toBe(child.pid);
  });

  it("gives the child exactly env", async () => {
    const child = start("sh", ["-c", "env"], {
      env: { ...env, PROC_ONLY: "yes" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const lines = (await readAll(child.stdout)).split("\n");
    expect(lines).toContain("PROC_ONLY=yes");
    expect(lines.some((l) => l.startsWith("HOME="))).toBe(false);
  });

  it("runs in cwd and reports the exit", async () => {
    const child = start("sh", ["-c", "pwd; exit 4"], {
      cwd: "/",
      stdio: ["ignore", "pipe", "ignore"],
    });
    expect(await readAll(child.stdout)).toBe("/\n");
    expect(await child.exited).toStrictEqual({ code: 4, signal: null });
    expect(child.exit()).toStrictEqual({ code: 4, signal: null });
  });

  it("writes each extra fd, closes it, and keeps the data out of argv and env", async () => {
    // Reads fd 3 and fd 5 to EOF (fd 4 is left closed), then prints its own argv and env.
    const script = 'for fd in 3 5; do eval "cat <&$fd"; printf "|"; done; ps -o args= -p $$; env';
    const child = start("sh", ["-c", script], {
      stdio: ["ignore", "pipe", "ignore"],
      extraFds: [
        { fd: 3, data: ONE },
        { fd: 5, data: TWO },
      ],
    });
    const out = await readAll(child.stdout);
    expect(out.startsWith(`${ONE}|${TWO}|`)).toBe(true);
    const rest = out.slice(`${ONE}|${TWO}|`.length);
    expect(rest).toContain("sh -c");
    expect(rest.includes(ONE) || rest.includes(TWO)).toBe(false);
    expect(await child.exited).toStrictEqual({ code: 0, signal: null });
  });

  it("does not fail when the child never reads its extra fd", async () => {
    const child = start("sh", ["-c", "exit 0"], {
      stdio: "ignore",
      extraFds: [{ fd: 3, data: "x".repeat(1 << 20) }],
    });
    const errors: Error[] = [];
    child.onError((e) => errors.push(e));
    expect(await child.exited).toStrictEqual({ code: 0, signal: null });
    expect(errors).toStrictEqual([]);
  });

  it.each([
    ["fd 2", [{ fd: 2, data: "x" }]],
    ["fd 0", [{ fd: 0, data: "x" }]],
    ["a fraction", [{ fd: 3.5, data: "x" }]],
    [
      "a repeated fd",
      [
        { fd: 3, data: "x" },
        { fd: 3, data: "y" },
      ],
    ],
  ])("throws an InvariantError for %s", (_name, extraFds) => {
    let caught: unknown;
    try {
      spawnGroup("sh", ["-c", "exit 0"], { env, extraFds });
    } catch (e) {
      caught = e;
    }
    expect(isInvariantError(caught)).toBe(true);
  });

  it.each([
    ["a missing program", "proc-test-missing-program", {}, "could not start (ENOENT)"],
    [
      "a missing cwd",
      "sh",
      { cwd: "/proc-test-missing-dir" },
      "could not start: its working directory /proc-test-missing-dir does not exist or is not a directory",
    ],
  ])("reports spawn_failed for %s, never naming the arguments", (_name, cmd, o, why) => {
    const r = spawnGroup(cmd, ["--secret-arg"], { env, ...o });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(ProcFailures.toWire(r.error)).toStrictEqual({
      kind: "spawn_failed",
      message: `${cmd} ${why}`,
      cmd,
    });
  });

  it.each([
    ["a file without execute permission", "noexec", "EACCES"],
    ["a directory", "dir", "EACCES"],
    ["a path that does not exist", "gone", "ENOENT"],
  ])(
    "names the reason when the program is %s, by path and by name on PATH",
    (_name, entry, code) => {
      const dir = scratchDir("proc-spawn-");
      writeFileSync(join(dir, "noexec"), "#!/bin/sh\n", { mode: 0o644 });
      mkdirSync(join(dir, "dir"));
      const byPath = spawnGroup(join(dir, entry), [], { env });
      const byName = spawnGroup(entry, [], { env: { PATH: dir } });
      expect([byPath, byName].map((r) => (r.ok ? "started" : r.error.message))).toStrictEqual([
        `${join(dir, entry)} could not start (${code})`,
        `${entry} could not start (${code})`,
      ]);
    },
  );

  it("signals the group", async () => {
    const child = start("sleep", ["30"], { stdio: "ignore" });
    expect(child.signal("SIGTERM")).toBe(true);
    expect((await child.exited).signal).toBe("SIGTERM");
  });
});
