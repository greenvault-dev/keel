import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { changedSince } from "../src/checks/changesets.ts";
import {
  EVERY_PACKAGE,
  GATE_EXIT,
  type GateScope,
  parseGateArgs,
  planGate,
  runPlan,
  selectScope,
} from "../src/gate.ts";
import { cleanUp, fixtureWorkspace } from "./workspaces.ts";

afterEach(cleanUp);

// result <- base <- jobs; tokens stands alone; every package has the dev edge to dev-config.
const pkg = (
  name: string,
  deps: Record<string, string> = {},
  dev: Record<string, string> = {},
) => ({
  dir: `packages/${name}`,
  json: {
    name: `@x/${name}`,
    dependencies: deps,
    devDependencies: name === "dev-config" ? dev : { "@x/dev-config": "workspace:*", ...dev },
  },
});
const PACKAGES = [
  pkg("base", {}, { "@x/result": "workspace:*" }),
  pkg("dev-config"),
  pkg("jobs", { "@x/base": "workspace:*" }),
  pkg("result"),
  pkg("tokens"),
];
const dirsOf = (scope: GateScope): readonly string[] | "all" =>
  scope.kind === "all" ? "all" : scope.dirs;

const commands = (scope: GateScope, base?: string): string[] =>
  planGate(scope, base === undefined ? {} : { base }).flatMap((s) =>
    s.commands.map((c) => c.join(" ")),
  );

describe("selectScope", () => {
  it("covers a changed leaf alone", () => {
    expect(selectScope(PACKAGES, ["packages/tokens/src/color.ts"])).toEqual({
      kind: "packages",
      dirs: ["packages/tokens"],
      names: ["@x/tokens"],
      changed: ["packages/tokens"],
    });
  });

  it("covers every package that depends on a change, through dev edges and transitively", () => {
    const scope = selectScope(PACKAGES, ["packages/result/test/fixtures/a.json"]);
    expect(dirsOf(scope)).toEqual(["packages/base", "packages/jobs", "packages/result"]);
    expect(scope).toMatchObject({ changed: ["packages/result"] });
    expect(dirsOf(selectScope(PACKAGES, ["packages/dev-config/biome.json"]))).toEqual(
      PACKAGES.map((p) => p.dir),
    );
  });

  it("does not take a folder whose name starts with a package's name for that package", () => {
    expect(selectScope(PACKAGES, ["packages/tokens-next/src/a.ts"])).toEqual({
      kind: "all",
      outside: ["packages/tokens-next/src/a.ts"],
    });
  });

  it("covers every package when anything else outside the packages changed", () => {
    for (const path of [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "vitest.config.ts",
      "keel-map.json",
      ".github/workflows/ci.yml",
      ".changeset/config.json",
    ])
      expect(selectScope(PACKAGES, ["packages/tokens/src/a.ts", path])).toEqual({
        kind: "all",
        outside: [path],
      });
  });

  it("covers nothing for documents, pending changesets and root Markdown", () => {
    const unread = ["docs/design/x.md", ".changeset/tokens.md", "README.md", "LICENSE"];
    expect(selectScope(PACKAGES, unread)).toEqual({
      kind: "packages",
      dirs: [],
      names: [],
      changed: [],
    });
    // A package's own Markdown is a change to that package.
    expect(dirsOf(selectScope(PACKAGES, ["packages/tokens/README.md"]))).toEqual([
      "packages/tokens",
    ]);
  });
});

describe("changedSince", () => {
  it("lists both paths of a rename, so the package a file left is covered too", () => {
    const root = fixtureWorkspace();
    execFileSync("git", ["mv", "packages/result/src/index.ts", "packages/base/src/moved.ts"], {
      cwd: root,
      stdio: "ignore",
    });
    expect(changedSince(root, "HEAD")).toEqual([
      "packages/base/src/moved.ts",
      "packages/result/src/index.ts",
    ]);
  });
});

describe("planGate", () => {
  it("runs the root scripts over every package", () => {
    expect(commands(EVERY_PACKAGE)).toEqual([
      "dedupe --check",
      "typecheck",
      "lint",
      "format:check",
      "test",
      "build",
      "check:toolkit",
      "exec keel-guard",
      "exec keel-check",
    ]);
  });

  it("narrows only typecheck and test to the scope, and passes the base on to check:toolkit", () => {
    const scope = selectScope(PACKAGES, ["packages/base/src/a.ts"]);
    expect(commands(scope, "HEAD^1")).toEqual([
      "dedupe --check",
      "typecheck:root",
      "--filter @x/base --filter @x/jobs --no-sort --stream --if-present run typecheck",
      "lint",
      "format:check",
      "test packages/base/test/ packages/jobs/test/ --passWithNoTests",
      "build",
      "check:toolkit --base HEAD^1",
      "exec keel-guard",
      "exec keel-check",
    ]);
  });

  it("runs keel-guard and keel-check after the build, in the order of CI's guards steps", () => {
    const plan = planGate(selectScope(PACKAGES, ["README.md"]));
    expect(plan.map((s) => s.step).slice(-4)).toEqual([
      "build",
      "toolkit",
      "keel-guard",
      "keel-check",
    ]);
    expect(planGate(EVERY_PACKAGE, { steps: ["keel-check", "keel-guard"] })).toEqual([
      { step: "keel-guard", commands: [["exec", "keel-guard"]] },
      { step: "keel-check", commands: [["exec", "keel-check"]] },
    ]);
  });

  it("leaves the test step empty, not unfiltered, when no package is in scope", () => {
    const plan = planGate(selectScope(PACKAGES, ["README.md"]));
    expect(plan.find((s) => s.step === "test")?.commands).toEqual([]);
    expect(plan.find((s) => s.step === "typecheck")?.commands).toEqual([["typecheck:root"]]);
  });
});

describe("runPlan", () => {
  it("stops at the first failing command and reports the failure", () => {
    const ran: string[] = [];
    const lines: string[] = [];
    const status = runPlan(
      planGate(EVERY_PACKAGE),
      (args) => {
        ran.push(args.join(" "));
        return args[0] === "lint" ? 3 : 0;
      },
      (line) => lines.push(line),
    );
    expect(status).toBe(GATE_EXIT.failed);
    expect(ran).toEqual(["dedupe --check", "typecheck", "lint"]);
    expect(lines.at(-1)).toBe("check: lint failed (exit 3); the steps after it did not run");
  });

  it("says so when every step passed, and what it skipped", () => {
    const lines: string[] = [];
    const plan = planGate(selectScope(PACKAGES, ["README.md"]), { steps: ["test", "build"] });
    expect(
      runPlan(
        plan,
        () => 0,
        (line) => lines.push(line),
      ),
    ).toBe(GATE_EXIT.passed);
    expect(lines).toEqual([
      "check: test: skipped, no package to cover",
      "check: build: pnpm build",
      "check: passed (test, build)",
    ]);
  });
});

describe("parseGateArgs", () => {
  it("reads the flags, keeps steps in gate order and rejects what it does not know", () => {
    expect(parseGateArgs([])).toEqual({ changed: false });
    expect(
      parseGateArgs(["--changed", "--base", "HEAD^1", "--step", "test", "--step", "lint"]),
    ).toEqual({ changed: true, base: "HEAD^1", steps: ["lint", "test"] });
    expect(parseGateArgs(["--step", "keel-check", "--step", "keel-guard"])).toEqual({
      changed: false,
      steps: ["keel-guard", "keel-check"],
    });
    expect(parseGateArgs(["--step", "tests"])).toEqual({
      error:
        "unknown step tests; the steps are dedupe, typecheck, lint, format, test, build, toolkit, keel-guard, keel-check",
    });
    expect(parseGateArgs(["--base"])).toEqual({ error: "--base needs a value" });
    expect(parseGateArgs(["--since", "x"])).toEqual({ error: "unknown argument --since" });
  });
});
