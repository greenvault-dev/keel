// pnpm check [--changed] [--base <ref>] [--step <id>]...
// keel's gate: the steps of `pnpm check`, in order, stopping at the first that fails. With --changed the two
// steps that run per package, typecheck and test, cover only the packages changed since the base ref and the
// packages that depend on them; the repo-wide steps always run, keel-guard and keel-check among them. Exit codes: 0 passed, 1 a step failed, 2 a
// usage error, or a workspace or base ref that cannot be read.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { changedSince } from "./checks/changesets.ts";
import { type BaseRef, defaultBase } from "./cli.ts";
import { loadWorkspace, type WorkspacePackage } from "./workspace.ts";

/**
 * The gate's steps, in the order they run. The test step includes the database projects: they run on the server
 * KEEL_PG_TEST_URL names (CI's Postgres service), else on a container the harness starts, so locally they need
 * Docker; a missing server fails them, they never skip. keel-guard and keel-check close the gate in the order
 * of node-gate's guards steps, which run them after this gate's script; they are the built bins, as there, so
 * they follow the build. keel-guard gets the environment as it is: CI passes it no leak terms, so guard.config.ts
 * runs the generic rules, and a local .leak-terms or KEEL_LEAK_TERMS only adds terms. CI's node-gate call runs
 * this gate and more: the copy catalog cost, the changeset checks, squawk, the shell scripts and an image smoke
 * build; the uv fixture and measure-harness's analysis run in jobs of their own.
 */
export const GATE_STEPS = [
  "dedupe", //     the lockfile is deduplicated
  "typecheck", //  tsc over the root config and each package
  "lint", //       oxlint over the repository
  "format", //     biome over the repository
  "test", //       vitest: unit, contract and database projects
  "build", //      tsc per package into dist; every package, because toolkit packs them all
  "toolkit", //    pnpm check:toolkit
  "keel-guard", // the whole-tree guard of guard.config.ts
  "keel-check", // consumer-check over the repository, .keel/adoption.json and .keel/check.json included
] as const;
export type GateStep = (typeof GATE_STEPS)[number];

const STEP_LIST = GATE_STEPS.join(", ");

export const GATE_USAGE: string = `usage: pnpm check [--changed] [--base <ref>] [--step <id>]...
  keel's gate: runs its steps in order and stops at the first that fails
  --changed      typecheck and test only the packages changed since the base ref and the packages that depend
                 on them. A change outside the packages, other than docs/, pending changesets, root Markdown
                 and the licence, still covers every package. The other steps always run over the repository
  --base <ref>   the git ref changes are measured from (default: the merge base with origin/main, else with
                 main, else HEAD^1); check:toolkit measures from it too
  --step <id>    run only this step; repeatable (default: every step). The steps:
                 ${STEP_LIST}
  -h, --help     print this help
exit codes: 0 passed, 1 a step failed, 2 a usage error, or a workspace or base ref that cannot be read`;

export const GATE_EXIT: { readonly passed: 0; readonly failed: 1; readonly notRun: 2 } = {
  passed: 0,
  failed: 1,
  notRun: 2,
};

export interface GateArgs {
  readonly changed: boolean;
  readonly base?: string;
  readonly steps?: readonly GateStep[];
}

const isStep = (value: string): value is GateStep =>
  (GATE_STEPS as readonly string[]).includes(value);

/** Parses the arguments; a short reason instead of a throw. */
export function parseGateArgs(
  argv: readonly string[],
): GateArgs | { readonly error: string } | { readonly help: true } {
  let changed = false;
  let base: string | undefined;
  const steps: GateStep[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--") continue; // pnpm forwards a literal "--"
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "--changed") {
      changed = true;
      continue;
    }
    if (arg !== "--base" && arg !== "--step") return { error: `unknown argument ${arg}` };
    const value = argv[++i];
    if (value === undefined || value.startsWith("-")) return { error: `${arg} needs a value` };
    if (arg === "--base") base = value;
    else if (!isStep(value)) return { error: `unknown step ${value}; the steps are ${STEP_LIST}` };
    else steps.push(value);
  }
  return {
    changed,
    ...(base === undefined ? {} : { base }),
    ...(steps.length === 0 ? {} : { steps: GATE_STEPS.filter((s) => steps.includes(s)) }),
  };
}

/** What the per-package steps cover: every package, or the named ones. */
export type GateScope =
  | {
      readonly kind: "all";
      /** The changed paths outside the packages that widened a --changed run to every package. */
      readonly outside: readonly string[];
    }
  | {
      readonly kind: "packages";
      /** Repo-relative directories of the changed packages and of every package that depends on one. */
      readonly dirs: readonly string[];
      /** Their names, in the same order. */
      readonly names: readonly string[];
      /** The directories among `dirs` that hold a changed path; the others only depend on one. */
      readonly changed: readonly string[];
    };

export const EVERY_PACKAGE: GateScope = { kind: "all", outside: [] };

/**
 * Paths outside the packages that no typecheck and no test reads: the design documents, pending changesets,
 * root Markdown and the licence. Any other path outside a package (the lockfile, the catalog, a root config,
 * a workflow, the map) may change what every package does.
 */
const UNREAD_OUTSIDE: readonly RegExp[] = [
  /^docs\//,
  /^\.changeset\/[^/]+\.md$/,
  /^[^/]+\.md$/,
  /^LICENSE$/,
];

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

/**
 * The scope of a --changed run: the packages that hold a changed path, plus every package that depends on one
 * through any dependency field, dev edges included. One changed path outside the packages that is not in
 * UNREAD_OUTSIDE widens the scope to every package.
 */
export function selectScope(
  packages: readonly Pick<WorkspacePackage, "dir" | "json">[],
  changed: readonly string[],
): GateScope {
  const outside: string[] = [];
  const selected = new Set<string>();
  for (const path of changed) {
    const owner = packages.find((p) => path.startsWith(`${p.dir}/`));
    if (owner !== undefined) selected.add(owner.json.name);
    else if (!UNREAD_OUTSIDE.some((unread) => unread.test(path))) outside.push(path);
  }
  if (outside.length > 0) return { kind: "all", outside };
  const holders = packages.filter((p) => selected.has(p.json.name)).map((p) => p.dir);
  // A fixed point over the reverse edges: a package joins when any of its dependencies is selected.
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of packages) {
      if (selected.has(p.json.name)) continue;
      const depends = DEPENDENCY_FIELDS.some((field) =>
        Object.keys(p.json[field] ?? {}).some((name) => selected.has(name)),
      );
      if (!depends) continue;
      selected.add(p.json.name);
      grew = true;
    }
  }
  const scoped = packages.filter((p) => selected.has(p.json.name));
  return {
    kind: "packages",
    dirs: scoped.map((p) => p.dir),
    names: scoped.map((p) => p.json.name),
    changed: holders,
  };
}

/** One step of a run: the pnpm argument lists it runs in order, none when the scope leaves it nothing to do. */
export interface PlannedStep {
  readonly step: GateStep;
  readonly commands: readonly (readonly string[])[];
}

const whole =
  (...args: string[]) =>
  (): string[][] => [args];

/** The pnpm arguments of each step. The root scripts own the commands; a narrowed scope adds the selection. */
const COMMANDS = {
  dedupe: whole("dedupe", "--check"),
  typecheck: (scope) => {
    if (scope.kind === "all") return [["typecheck"]];
    const filters = scope.names.flatMap((name) => ["--filter", name]);
    return [
      ["typecheck:root"],
      // Not --parallel: it ignores pnpm's limit, and every package at once needs more memory than a CI runner has.
      ...(filters.length === 0
        ? []
        : [[...filters, "--no-sort", "--stream", "--if-present", "run", "typecheck"]]),
    ];
  },
  lint: whole("lint"),
  format: whole("format:check"),
  test: (scope) => {
    if (scope.kind === "all") return [["test"]];
    if (scope.dirs.length === 0) return [];
    // Vitest takes path filters; a selected package without tests must not fail the run.
    return [["test", ...scope.dirs.map((dir) => `${dir}/test/`), "--passWithNoTests"]];
  },
  build: whole("build"),
  toolkit: (_scope, base) => [["check:toolkit", ...(base === undefined ? [] : ["--base", base])]],
  "keel-guard": whole("exec", "keel-guard"),
  "keel-check": whole("exec", "keel-check"),
} satisfies Record<GateStep, (scope: GateScope, base: string | undefined) => string[][]>;

/** The steps to run for a scope, in gate order. `base` is passed on to check:toolkit when it was given. */
export function planGate(
  scope: GateScope,
  options: { readonly steps?: readonly GateStep[]; readonly base?: string } = {},
): PlannedStep[] {
  return GATE_STEPS.filter((step) => options.steps?.includes(step) ?? true).map((step) => ({
    step,
    commands: COMMANDS[step](scope, options.base),
  }));
}

/** Runs pnpm with these arguments in the workspace root and returns its exit code. */
export type RunPnpm = (args: readonly string[]) => number;

/** Runs the plan in order and stops at the first command that fails; says what each step ran or skipped. */
export function runPlan(
  plan: readonly PlannedStep[],
  run: RunPnpm,
  log: (line: string) => void,
): number {
  for (const { step, commands } of plan) {
    if (commands.length === 0) {
      log(`check: ${step}: skipped, no package to cover`);
      continue;
    }
    for (const args of commands) {
      log(`check: ${step}: pnpm ${args.join(" ")}`);
      const status = run(args);
      if (status !== 0) {
        log(`check: ${step} failed (exit ${status}); the steps after it did not run`);
        return GATE_EXIT.failed;
      }
    }
  }
  log(`check: passed (${plan.map((s) => s.step).join(", ")})`);
  return GATE_EXIT.passed;
}

const listSome = (items: readonly string[], limit: number): string =>
  items.length <= limit
    ? items.join(", ")
    : `${items.slice(0, limit).join(", ")} and ${items.length - limit} more`;

/** One line that says what a --changed run covers and why. */
export function describeScope(scope: GateScope, total: number, base: BaseRef): string {
  // A merge base is a full commit id; twelve characters name it well enough in a log line.
  const ref = /^[0-9a-f]{40}$/.test(base.ref) ? base.ref.slice(0, 12) : base.ref;
  const since = `since ${ref} (${base.source})`;
  if (scope.kind === "all")
    return `check: every package, because ${listSome(scope.outside, 3)} changed outside the packages ${since}`;
  if (scope.names.length === 0)
    return `check: no package changed ${since}; only the repository-wide steps run`;
  const dependents = scope.dirs.filter((dir) => !scope.changed.includes(dir));
  const reach =
    dependents.length === 0
      ? "nothing depends on them"
      : `${dependents.length} depend on them: ${dependents.join(", ")}`;
  return `check: ${scope.names.length} of ${total} packages ${since}: changed ${scope.changed.join(", ")}; ${reach}`;
}

export interface GateDeps {
  /** Default: the current directory, where the root script runs. */
  readonly root?: string;
  /** Default: spawns pnpm in the root with inherited output. */
  readonly run?: RunPnpm;
}

function spawnPnpm(root: string): RunPnpm {
  return (args) => {
    const run = spawnSync("pnpm", [...args], { cwd: root, stdio: "inherit" });
    if (run.error !== undefined) console.error(`check: cannot run pnpm (${run.error.message})`);
    return run.status ?? 1;
  };
}

export function main(argv: readonly string[], deps: GateDeps = {}): number {
  const args = parseGateArgs(argv);
  if ("help" in args) {
    console.log(GATE_USAGE);
    return GATE_EXIT.passed;
  }
  if ("error" in args) {
    console.error(`check: ${args.error}\n${GATE_USAGE}`);
    return GATE_EXIT.notRun;
  }
  const root = resolve(deps.root ?? ".");
  let scope = EVERY_PACKAGE;
  if (args.changed) {
    const ws = loadWorkspace(root);
    if (!ws.ok) {
      console.error(`check: not run: ${ws.error.message}`);
      return GATE_EXIT.notRun;
    }
    const base: BaseRef =
      args.base === undefined ? defaultBase(root) : { ref: args.base, source: "--base" };
    const changed = changedSince(root, base.ref);
    if ("error" in changed) {
      console.error(`check: not run: ${changed.error}`);
      return GATE_EXIT.notRun;
    }
    scope = selectScope(ws.value.packages, changed);
    console.log(describeScope(scope, ws.value.packages.length, base));
  }
  const plan = planGate(scope, {
    ...(args.steps === undefined ? {} : { steps: args.steps }),
    ...(args.base === undefined ? {} : { base: args.base }),
  });
  return runPlan(plan, deps.run ?? spawnPnpm(root), (line) => console.log(line));
}
