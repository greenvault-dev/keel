// The bin's command line: the gate's own options, the command, and the "--" a package manager forwards.
import { expect, it } from "vitest";
import { type GateArgs, parseGateArgs } from "../src/args.ts";

it.each<[string, string[], GateArgs]>([
  [
    "a command after --",
    ["--", "vitest", "run"],
    { kind: "run", command: "vitest", args: ["run"] },
  ],
  ["a command without --", ["vitest", "run"], { kind: "run", command: "vitest", args: ["run"] }],
  [
    "a forwarded -- before a filter is dropped",
    ["--", "vitest", "run", "--", "a"],
    { kind: "run", command: "vitest", args: ["run", "a"] },
  ],
  [
    "every standalone -- in the command is dropped",
    ["vitest", "--", "--reporter=dot", "--", "b"],
    { kind: "run", command: "vitest", args: ["--reporter=dot", "b"] },
  ],
  [
    "options of the command stay the command's",
    ["--", "vitest", "--pool", "forks"],
    { kind: "run", command: "vitest", args: ["--pool", "forks"] },
  ],
  [
    "a named pool",
    ["--pool", "shared-db", "--", "vitest"],
    { kind: "run", pool: "shared-db", command: "vitest", args: [] },
  ],
  [
    "the global pool, written with =",
    ["--pool=global", "vitest"],
    { kind: "run", pool: "global", command: "vitest", args: [] },
  ],
  ["help", ["--help"], { kind: "help" }],
  ["short help", ["-h", "--", "x"], { kind: "help" }],
])("parseGateArgs: %s", (_name, argv, parsed) => {
  expect(parseGateArgs(argv)).toStrictEqual(parsed);
});

it.each<[string, string[]]>([
  ["nothing", []],
  ["only --", ["--"]],
  ["only forwarded --", ["--", "--"]],
  ["an unknown option", ["--fast", "vitest"]],
  ["--pool without a name", ["--pool"]],
  ["--pool with an empty name", ["--pool=", "vitest"]],
  ["--pool with a path", ["--pool", "a/b", "vitest"]],
  ["--pool given twice", ["--pool", "a", "--pool", "b", "vitest"]],
  ["--pool with a name too long", ["--pool", "a".repeat(65), "vitest"]],
])("parseGateArgs refuses %s", (_name, argv) => {
  expect(parseGateArgs(argv).kind).toBe("usage");
});
