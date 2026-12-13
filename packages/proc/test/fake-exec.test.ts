import { describe, expect, it } from "vitest";
import { EXEC_DEFAULT_TIMEOUT_MS, EXEC_EXIT } from "../src/index.ts";
import { execKey, fakeExec } from "../src/testing/exec.ts";

describe("fakeExec", () => {
  it("answers by key and records each call with its merged env", async () => {
    const exec = fakeExec({ "git status --porcelain": { stdout: " M a\n" } }, { env: { A: "1" } });
    expect(
      await exec("git", ["status", "--porcelain"], { env: { B: "2" }, cwd: "/w" }),
    ).toStrictEqual({ code: 0, stdout: " M a\n", stderr: "" });
    expect(exec.calls).toStrictEqual([
      {
        cmd: "git",
        args: ["status", "--porcelain"],
        env: { A: "1", B: "2" },
        timeoutMs: EXEC_DEFAULT_TIMEOUT_MS,
        cwd: "/w",
      },
    ]);
  });

  it("answers an unknown command line as a missing program", async () => {
    expect((await fakeExec()("nope", ["x"])).code).toBe(EXEC_EXIT.cannotStart);
  });

  it.each([
    [100, 50, 0],
    [100, 150, EXEC_EXIT.timedOut],
  ])("deadline %s ms, fixture %s ms: code %s", async (timeoutMs, durationMs, code) => {
    const exec = fakeExec({ slow: { durationMs } });
    expect((await exec("slow", [], { timeoutMs })).code).toBe(code);
  });

  it("takes fixtures added later and fixture functions", async () => {
    const exec = fakeExec();
    exec.set(execKey("echo", ["a b"]), (call) => ({ stdout: call.args.join(",") }));
    expect((await exec("echo", ["a b"])).stdout).toBe("a b");
  });
});
