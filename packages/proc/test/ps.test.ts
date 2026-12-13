import { describe, expect, it } from "vitest";
import { findOwnerPid, type Proc, PS_ARGS, parsePs, readProcs } from "../src/index.ts";
import { fakeExec } from "../src/testing/exec.ts";

describe("parsePs", () => {
  it.each([
    [
      "a row",
      "  42     1    42 /usr/bin/sleep 30\n",
      [{ pid: 42, ppid: 1, pgid: 42, cmd: "/usr/bin/sleep 30" }],
    ],
    [
      "a header is skipped",
      "  PID  PPID  PGID COMMAND\n 7 1 7 init",
      [{ pid: 7, ppid: 1, pgid: 7, cmd: "init" }],
    ],
    ["blank lines and CRLF", "\n10 2 9 a b  \r\n\n", [{ pid: 10, ppid: 2, pgid: 9, cmd: "a b" }]],
    ["an empty command", "11 2 11", [{ pid: 11, ppid: 2, pgid: 11, cmd: "" }]],
    [
      "spaces inside the command stay",
      "12 2 12 sh -c  'x  y'",
      [{ pid: 12, ppid: 2, pgid: 12, cmd: "sh -c  'x  y'" }],
    ],
    ["junk", "pid ppid pgid\nabc 1 1 x\n12 2 x\n", []],
  ])("%s", (_name, text, expected) => {
    expect(parsePs(text)).toStrictEqual(expected);
  });
});

const table = (rows: [number, number, string][]): Proc[] =>
  rows.map(([pid, ppid, cmd]) => ({ pid, ppid, pgid: pid, cmd }));

describe("findOwnerPid", () => {
  const tree = table([
    [1, 0, "/sbin/launchd"],
    [100, 1, "/bin/zsh -l"],
    [200, 100, "node /opt/bin/claude --resume"],
    [300, 200, "/bin/sh -c pnpm exec drive up"],
    [400, 300, "pnpm exec drive up"],
    [500, 400, "node /repo/drive.js up"],
  ]);
  it.each([
    ["the owner-named ancestor wins over a nearer lasting one", tree, 500, undefined, 200],
    [
      "without an owner name, the first lasting ancestor",
      tree.filter((p) => p.pid !== 200).map((p) => (p.pid === 300 ? { ...p, ppid: 100 } : p)),
      500,
      undefined,
      100,
    ],
    [
      "the owner name may be the program itself",
      table([
        [1, 0, "init"],
        [9, 1, "claude"],
        [10, 9, "node x"],
      ]),
      10,
      undefined,
      9,
    ],
    ["custom owner names", tree, 500, { ownerNames: ["zsh"] }, 100],
    [
      "custom transient names make pnpm lasting",
      tree,
      500,
      { ownerNames: [], transientNames: [] },
      400,
    ],
    ["self is never its own owner", table([[5, 1, "claude"]]), 5, undefined, undefined],
    [
      "pid 1 is never an owner",
      table([
        [1, 0, "init"],
        [5, 1, "node x"],
      ]),
      5,
      undefined,
      undefined,
    ],
    ["an unknown self", tree, 999, undefined, undefined],
    [
      "a cycle ends the walk",
      table([
        [5, 6, "node a"],
        [6, 7, "node b"],
        [7, 6, "node c"],
      ]),
      5,
      undefined,
      undefined,
    ],
  ] as const)("%s", (_name, procs, self, o, expected) => {
    expect(findOwnerPid(procs, self, o)).toBe(expected);
  });
});

describe("readProcs", () => {
  it("runs ps with PS_ARGS and parses its rows", async () => {
    const exec = fakeExec({ [["ps", ...PS_ARGS].join(" ")]: { stdout: "3 1 3 a\n4 3 4 b\n" } });
    expect(await readProcs(exec)).toStrictEqual(
      table([
        [3, 1, "a"],
        [4, 3, "b"],
      ]),
    );
  });
  it("gives no rows when ps fails", async () => {
    expect(await readProcs(fakeExec())).toStrictEqual([]);
  });
});
