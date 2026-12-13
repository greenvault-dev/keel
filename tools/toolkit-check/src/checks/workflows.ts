// Checks over the CI files: action-pins and engines-floor.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkActionPins as consumerActionPins } from "@keel-kit/consumer-check";
import { parse as parseYaml } from "yaml";
import { type Context, listSome } from "../context.ts";
import { isRecord } from "../workspace.ts";

interface CiFile {
  readonly path: string;
  readonly text: string;
}

/** Workflows and local actions, repo-relative. */
export function ciFiles(root: string): CiFile[] {
  const out: CiFile[] = [];
  const visit = (rel: string, depth: number): void => {
    const abs = join(root, rel);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) return;
    for (const name of readdirSync(abs).toSorted()) {
      const path = `${rel}/${name}`;
      if (statSync(join(root, path)).isDirectory()) {
        if (depth > 0) visit(path, depth - 1);
      } else if (/\.ya?ml$/.test(name)) {
        out.push({ path, text: readFileSync(join(root, path), "utf8") });
      }
    }
  };
  visit(".github/workflows", 0);
  visit(".github/actions", 4);
  return out;
}

/**
 * Every remote `uses:` is pinned by a full commit SHA with a version comment, and one action has one SHA across
 * every file: consumer-check's rule, over keel's own CI files. A run that finds no remote `uses:` at all is a
 * finding, so the check cannot pass vacuously.
 */
export function checkActionPins(ctx: Context): void {
  const report = consumerActionPins(ciFiles(ctx.ws.root), { requireVersionComment: true });
  if (report.examined > 0) ctx.examine("action-pins", report.examined);
  for (const f of report.findings) ctx.find("action-pins", f.where, f.message);
}

const FULL = /^\d+\.\d+\.\d+$/;

/** The lower bound of each alternative of a range, or a reason it has none that a CI leg can match. */
export function floorsOf(range: string): { floors: string[] } | { error: string } {
  const floors: string[] = [];
  for (const alternative of range.split("||")) {
    const parts = alternative
      .trim()
      .split(/\s+/)
      .filter((p) => p !== "");
    const lower = parts.find((p) => /^(>=|\^|~|=)?\d/.test(p));
    const version = lower?.replace(/^(>=|\^|~|=)/, "");
    if (version === undefined || !FULL.test(version))
      return { error: `"${alternative.trim()}" has no x.y.z lower bound` };
    floors.push(version);
  }
  return { floors };
}

/** A step's or job's `if:` that is the literal false (`false`, `"false"` or `${{ false }}`): it never runs. */
export function isLiteralFalse(condition: unknown): boolean {
  if (condition === false) return true;
  return typeof condition === "string" && /^\s*(?:\$\{\{\s*false\s*\}\}|false)\s*$/.test(condition);
}

/**
 * A `run:` that runs the tests: a command (not text inside quotes or a comment) that is a package manager running
 * its test or check script, Vitest, or node's test runner. `echo "pnpm test"` runs nothing.
 */
export function runsTestCommand(run: string): boolean {
  const text = run
    .replace(/\\\r?\n/g, " ")
    .replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')
    .replace(/(^|\s)#[^\n]*/g, "$1");
  for (const raw of text.split(/&&|\|\||[;|\n(){}`]/)) {
    const words = raw.trim().split(/\s+/);
    // Leading variable assignments and shell keywords are not the command.
    while (
      words.length > 0 &&
      /^(?:[A-Za-z_]\w*=\S*|then|do|else|time|exec|!|if|while|until)$/.test(words[0] ?? "")
    )
      words.shift();
    const [command = "", ...args] = words;
    if (/^(?:pnpm|npm|yarn|bun)$/.test(command)) {
      if (args.some((a) => a === "test" || a === "check" || a === "vitest")) return true;
    } else if (command === "npx" || command === "pnpx" || command === "bunx") {
      if (args.includes("vitest")) return true;
    } else if (command === "vitest") return true;
    else if (command === "node" && args.includes("--test")) return true;
  }
  return false;
}

/** Where a test step's Node comes from: a literal version, a matrix key, an action input or the version file. */
type NodeSource =
  | { readonly kind: "version"; readonly version: string }
  | { readonly kind: "matrix"; readonly key: string }
  | { readonly kind: "input"; readonly key: string }
  | { readonly kind: "file" };

/**
 * A node-version value as written: a full version, `${{ matrix.<key> }}` or `${{ inputs.<key> }}`. Any other
 * expression, and a partial version such as `22` or `lts/*`, selects no version this check can name.
 */
function sourceOf(value: unknown): NodeSource | undefined {
  const text =
    typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (FULL.test(text)) return { kind: "version", version: text };
  const ref = /^\$\{\{\s*(matrix|inputs)\.([A-Za-z_][\w-]*)\s*\}\}$/.exec(text);
  if (ref === null) return undefined;
  return { kind: ref[1] === "matrix" ? "matrix" : "input", key: ref[2] ?? "" };
}

/** pnpm (and npm) read the Node version for scripts and engines from this variable. */
const NODE_ENV = /^p?npm_config_node[-_]version$/i;

function envSource(...envs: unknown[]): NodeSource | undefined {
  for (const env of envs) {
    if (!isRecord(env)) continue;
    const key = Object.keys(env).find((k) => NODE_ENV.test(k));
    if (key !== undefined) return sourceOf(env[key]);
  }
  return undefined;
}

/** The Node a setup step selects (`with: node-version` or `node-version-file`), if it is one. */
function setupSource(step: Record<string, unknown>): NodeSource | undefined | "none" {
  const inputs = step["with"];
  if (!isRecord(inputs)) return "none";
  if (inputs["node-version"] !== undefined) return sourceOf(inputs["node-version"]);
  if (inputs["node-version-file"] !== undefined) return { kind: "file" };
  return "none";
}

/** A reusable workflow's input values for one call: the caller's `with`, else the declared default. */
type CallInputs = ReadonlyMap<string, string>;

/**
 * The full versions one matrix key takes: its list, plus `include` entries, minus single-key `exclude` entries.
 * Inside a called workflow with node-gate's floor contract (inputs `floor-nodes` and `floor-scripts`), a key whose
 * matrix is computed takes the call's `floor-nodes` (full versions only), provided the job hands that key to pnpm
 * as `pnpm_config_node_version`, so the version reaches the scripts.
 */
function matrixValues(job: Record<string, unknown>, key: string, call?: CallInputs): string[] {
  const strategy = job["strategy"];
  const matrix = isRecord(strategy) ? strategy["matrix"] : undefined;
  if (!isRecord(matrix)) return [];
  const values = new Set<string>();
  const add = (v: unknown): void => {
    const s = sourceOf(v);
    if (s?.kind === "version") values.add(s.version);
  };
  const listed = matrix[key];
  const floorNodes = call?.get("floor-nodes");
  const env = envSource(job["env"]);
  if (
    typeof listed === "string" &&
    sourceOf(listed) === undefined &&
    floorNodes !== undefined &&
    call?.has("floor-scripts") === true &&
    env?.kind === "matrix" &&
    env.key === key
  ) {
    for (const v of floorNodes.split(/\s+/)) if (FULL.test(v)) values.add(v);
    return [...values];
  }
  for (const v of Array.isArray(listed) ? listed : [listed]) add(v);
  const include = matrix["include"];
  if (Array.isArray(include)) for (const e of include) if (isRecord(e)) add(e[key]);
  const exclude = matrix["exclude"];
  if (Array.isArray(exclude))
    for (const e of exclude)
      if (isRecord(e) && Object.keys(e).length === 1) {
        const s = sourceOf(e[key]);
        if (s?.kind === "version") values.delete(s.version);
      }
  return [...values];
}

/** A local action (`.github/actions/x`) that runs the tests, and the Node its own steps select before they do. */
interface TestAction {
  readonly sources: readonly NodeSource[];
}

const enabledSteps = (steps: unknown): Record<string, unknown>[] =>
  Array.isArray(steps) ? steps.filter((s) => isRecord(s) && !isLiteralFalse(s["if"])) : [];

const localAction = (uses: unknown): string | undefined =>
  typeof uses === "string" && uses.startsWith("./")
    ? uses.replace(/^\.\//, "").replace(/\/+$/, "")
    : undefined;

/**
 * The input values of a call to a reusable workflow (`on: workflow_call`), or undefined when the called file is
 * not one. Only scalar values count; an expression stays its text.
 */
function callInputs(called: unknown, call: Record<string, unknown>): CallInputs | undefined {
  const on = isRecord(called) ? called["on"] : undefined;
  if (!isRecord(on) || !("workflow_call" in on)) return undefined;
  const reusable = on["workflow_call"];
  const declared = isRecord(reusable) && isRecord(reusable["inputs"]) ? reusable["inputs"] : {};
  const given = isRecord(call["with"]) ? call["with"] : {};
  const values = new Map<string, string>();
  for (const [key, input] of Object.entries(declared)) {
    const value = key in given ? given[key] : isRecord(input) ? input["default"] : undefined;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
      values.set(key, String(value));
  }
  return values;
}

const INPUT_REF = /^\$\{\{\s*inputs\.([A-Za-z_][\w-]*)\s*\}\}$/;

/**
 * A step of a called workflow that runs `pnpm run` over the lines of an input (the gate's line runner: an env
 * value that is exactly `${{ inputs.<key> }}`) runs the tests when one of the call's lines, read as
 * `pnpm run <line>`, is a test command.
 */
function runsInputLines(step: Record<string, unknown>, inputs: CallInputs): boolean {
  const run = step["run"];
  const env = step["env"];
  if (typeof run !== "string" || !/\bpnpm run\b/.test(run) || !isRecord(env)) return false;
  return Object.values(env).some((value) => {
    const key = typeof value === "string" ? INPUT_REF.exec(value.trim())?.[1] : undefined;
    const lines = key === undefined ? undefined : inputs.get(key);
    return (
      lines !== undefined &&
      lines
        .split("\n")
        .map((l) => l.trim())
        .some((l) => l !== "" && !l.startsWith("#") && runsTestCommand(`pnpm run ${l}`))
    );
  });
}

/**
 * Walks enabled steps in order and calls `onTest` with the Node sources of each step that runs the tests: the
 * pnpm_config_node_version of the step, else of the enclosing levels in `envs`, and the latest setup step before
 * it. A setup step whose version this check cannot read clears what an earlier one selected. Inside a called
 * reusable workflow, `call` holds the call's inputs, and a line runner over a test command is a test step.
 */
function walkSteps(
  steps: unknown,
  envs: readonly unknown[],
  actions: ReadonlyMap<string, TestAction>,
  onTest: (sources: NodeSource[], step: Record<string, unknown>) => void,
  call?: CallInputs,
): void {
  let setup: NodeSource | undefined;
  for (const step of enabledSteps(steps)) {
    const selected = setupSource(step);
    if (selected !== "none") setup = selected;
    const run = step["run"];
    const action = actions.get(localAction(step["uses"]) ?? "");
    const tests =
      (typeof run === "string" && runsTestCommand(run)) ||
      (call !== undefined && runsInputLines(step, call));
    if (!tests && action === undefined) continue;
    const sources: NodeSource[] = [];
    const env = envSource(step["env"], ...envs);
    if (env !== undefined) sources.push(env);
    if (setup !== undefined) sources.push(setup);
    if (action !== undefined) {
      // The action's own inputs come from the calling step's `with`.
      const inputs = isRecord(step["with"]) ? step["with"] : {};
      for (const s of action.sources) {
        const resolved = s.kind === "input" ? sourceOf(inputs[s.key]) : s;
        if (resolved !== undefined) sources.push(resolved);
      }
    }
    onTest(sources, step);
  }
}

/**
 * The Node versions the CI jobs run the tests on. A version counts only when a step of the job selects it for a
 * step that runs the tests: a setup step's node-version (a full version, or `${{ matrix.<key> }}`, which gives
 * each value of that matrix key), a pnpm_config_node_version environment value of the workflow, the job or the
 * test step, or a node-version-file (read as devEngines.runtime from the root package.json). A matrix value no
 * step uses, a step disabled by a literal false `if:`, a job that only scans or deploys, and a command quoted
 * inside another (`echo "pnpm test"`) give no leg. A job that calls a reusable workflow by local path
 * (`uses: ./.github/workflows/x.yml`) is followed one level: the called jobs are read with the call's inputs
 * (`with`, else the declared defaults), a `${{ inputs.<key> }}` Node takes the call's value, and node-gate's line
 * runners and floor matrix are read as described at `runsInputLines` and `matrixValues`. A remote reusable
 * workflow is not followed.
 */
function testLegs(ctx: Context, files: readonly CiFile[]): Set<string> {
  const legs = new Set<string>();
  let versionFile = false;
  const parsed: { readonly path: string; readonly doc: unknown }[] = [];
  for (const file of files) {
    try {
      parsed.push({ path: file.path, doc: parseYaml(file.text) });
    } catch {
      ctx.find("engines-floor", file.path, "the workflow does not parse as YAML");
    }
  }
  // Local actions that run the tests, by the path a step names them with (`.github/actions/x`).
  const actions = new Map<string, TestAction>();
  for (const { path, doc } of parsed) {
    if (!path.startsWith(".github/actions/") || !isRecord(doc)) continue;
    const runs = doc["runs"];
    if (!isRecord(runs)) continue;
    const found: NodeSource[][] = [];
    walkSteps(runs["steps"], [], new Map(), (sources) => found.push(sources));
    const [first] = found;
    if (first !== undefined) actions.set(path.replace(/\/action\.ya?ml$/, ""), { sources: first });
  }
  const workflows = new Map(
    parsed.filter(({ path }) => path.startsWith(".github/workflows/")).map((p) => [p.path, p.doc]),
  );
  const addLegs = (doc: Record<string, unknown>, call?: CallInputs): void => {
    const jobs = doc["jobs"];
    if (!isRecord(jobs)) return;
    for (const job of Object.values(jobs)) {
      if (!isRecord(job) || isLiteralFalse(job["if"])) continue;
      if (call === undefined) {
        // A reusable workflow called by local path is followed one level, with this call's inputs.
        const called = localAction(job["uses"]);
        const target = called === undefined ? undefined : workflows.get(called);
        const inputs = callInputs(target, job);
        if (isRecord(target) && inputs !== undefined) addLegs(target, inputs);
      }
      walkSteps(
        job["steps"],
        [job["env"], doc["env"]],
        actions,
        (sources) => {
          for (const s of sources) {
            if (s.kind === "version") legs.add(s.version);
            else if (s.kind === "matrix")
              for (const v of matrixValues(job, s.key, call)) legs.add(v);
            else if (s.kind === "file") versionFile = true;
            else if (call !== undefined) {
              const resolved = sourceOf(call.get(s.key));
              if (resolved?.kind === "version") legs.add(resolved.version);
            }
          }
        },
        call,
      );
    }
  };
  for (const doc of workflows.values()) if (isRecord(doc)) addLegs(doc);
  if (versionFile) {
    try {
      const root: unknown = JSON.parse(readFileSync(join(ctx.ws.root, "package.json"), "utf8"));
      const devEngines = isRecord(root) ? root["devEngines"] : undefined;
      const runtime = isRecord(devEngines) ? devEngines["runtime"] : undefined;
      const version = isRecord(runtime) ? runtime["version"] : undefined;
      if (typeof version === "string" && FULL.test(version)) legs.add(version);
    } catch {
      ctx.find(
        "engines-floor",
        "package.json",
        "a workflow reads the Node version from package.json, which does not parse",
      );
    }
  }
  return legs;
}

/**
 * Each floor a package declares in engines.node has a CI leg on that exact version in a job that runs the tests.
 * One missing leg is one finding: at the package when one package declares that floor, else at the workflows,
 * with the packages counted. No leg at all is one finding.
 */
export function checkEnginesFloor(ctx: Context): void {
  const { ws } = ctx;
  const files = ciFiles(ws.root);
  const legs = testLegs(ctx, files);
  const where = ".github/workflows";
  if (files.length === 0)
    ctx.find(
      "engines-floor",
      where,
      "holds no workflow, so no CI job runs the tests on a declared floor; add the workflow that tests every floor",
    );
  else if (legs.size === 0)
    ctx.find(
      "engines-floor",
      where,
      "no CI job that runs the tests selects a full Node version (a setup step's node-version, pnpm_config_node_version or a node-version-file); no floor can be held to one",
    );
  const unmet = new Map<string, { range: string; where: string }[]>();
  for (const pkg of ws.packages) {
    const at = `${pkg.dir}/package.json`;
    const range = pkg.json.engines?.["node"];
    ctx.examine("engines-floor");
    if (range === undefined) {
      ctx.find("engines-floor", at, "engines.node is missing; declare the floor");
      continue;
    }
    const parsed = floorsOf(range);
    if ("error" in parsed) {
      ctx.find("engines-floor", at, `engines.node ${parsed.error}`);
      continue;
    }
    for (const floor of parsed.floors)
      if (!legs.has(floor)) unmet.set(floor, [...(unmet.get(floor) ?? []), { range, where: at }]);
  }
  if (legs.size === 0) return; // the one finding above is the cause
  const known = [...legs].toSorted().join(", ");
  for (const [floor, packages] of unmet) {
    const [only] = packages;
    if (packages.length === 1 && only !== undefined)
      ctx.find(
        "engines-floor",
        only.where,
        `the floor ${floor} of engines.node "${only.range}" has no CI leg: no job that runs the tests uses Node ${floor} (test legs: ${known})`,
      );
    else
      ctx.find(
        "engines-floor",
        where,
        `no job that runs the tests uses Node ${floor}, a floor of engines.node in ${packages.length} packages (${listSome(packages.map((p) => p.where.replace(/\/package\.json$/, "")))}); add a leg on ${floor} (test legs: ${known})`,
      );
  }
}
