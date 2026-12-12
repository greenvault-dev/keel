// Checks over the CI files: action-pins and engines-floor.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkActionPins as consumerActionPins } from "@keel-kit/consumer-check";
import { parse as parseYaml } from "yaml";
import type { Context } from "../context.ts";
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

/** Every full Node version a CI file names under a node-version key or a node matrix. */
function nodeLegs(value: unknown, out: Set<string>, usesVersionFile: { found: boolean }): void {
  if (Array.isArray(value)) {
    for (const v of value) nodeLegs(v, out, usesVersionFile);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (/node[-_]?version[-_]?file$/i.test(key)) usesVersionFile.found = true;
    else if (/(^|[-_])node([-_]?version)?$/i.test(key)) {
      for (const v of Array.isArray(inner) ? inner : [inner]) {
        const text = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
        if (FULL.test(text)) out.add(text);
      }
    }
    nodeLegs(inner, out, usesVersionFile);
  }
}

/**
 * A `run:` that runs the tests: the test or check script through a package manager, Vitest, or node's test
 * runner. A job that only scans, lints or deploys gives no test leg.
 */
const RUNS_TESTS =
  /\b(?:pnpm|npm|yarn|bun)\b[^\n]*?\s(?:test|check)(?=\s|$)|\bvitest\b|\bnode\b[^\n]*\s--test\b/m;

/** The steps run text holds a test run, or a step uses a local action that does. */
function runsTests(steps: unknown, testActions: ReadonlySet<string>): boolean {
  if (!Array.isArray(steps)) return false;
  return steps.some((step) => {
    if (!isRecord(step)) return false;
    const run = step["run"];
    if (typeof run === "string" && RUNS_TESTS.test(run)) return true;
    const uses = step["uses"];
    return (
      typeof uses === "string" && testActions.has(uses.replace(/^\.\//, "").replace(/\/+$/, ""))
    );
  });
}

/**
 * The Node versions of the CI jobs that run the tests: a node matrix, a node-version input or env value, or a
 * node-version-file (read as devEngines.runtime from the root package.json). A version named only by a job that
 * runs no tests, such as a scan or a deploy, is no test leg.
 */
function testLegs(ctx: Context): Set<string> {
  const legs = new Set<string>();
  const versionFile = { found: false };
  const parsed: { readonly path: string; readonly doc: unknown }[] = [];
  for (const file of ciFiles(ctx.ws.root)) {
    try {
      parsed.push({ path: file.path, doc: parseYaml(file.text) });
    } catch {
      ctx.find("engines-floor", file.path, "the workflow does not parse as YAML");
    }
  }
  // Local actions that run the tests, by the path a step names them with (`.github/actions/x`).
  const testActions = new Set<string>();
  for (const { path, doc } of parsed) {
    if (!path.startsWith(".github/actions/") || !isRecord(doc)) continue;
    const runs = doc["runs"];
    if (isRecord(runs) && runsTests(runs["steps"], new Set()))
      testActions.add(path.replace(/\/action\.ya?ml$/, ""));
  }
  for (const { path, doc } of parsed) {
    if (!path.startsWith(".github/workflows/") || !isRecord(doc)) continue;
    const jobs = doc["jobs"];
    if (!isRecord(jobs)) continue;
    for (const job of Object.values(jobs)) {
      if (!isRecord(job) || !runsTests(job["steps"], testActions)) continue;
      nodeLegs(doc["env"], legs, versionFile);
      nodeLegs(job, legs, versionFile);
    }
  }
  if (versionFile.found) {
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

/** Each floor a package declares in engines.node has a CI leg on that exact version in a job that runs the tests. */
export function checkEnginesFloor(ctx: Context): void {
  const { ws } = ctx;
  const legs = testLegs(ctx);
  if (legs.size === 0)
    ctx.find(
      "engines-floor",
      ".github/workflows",
      "no CI job that runs the tests names a full Node version; no floor can be held to one",
    );
  for (const pkg of ws.packages) {
    const where = `${pkg.dir}/package.json`;
    const range = pkg.json.engines?.["node"];
    ctx.examine("engines-floor");
    if (range === undefined) {
      ctx.find("engines-floor", where, "engines.node is missing; declare the floor");
      continue;
    }
    const parsed = floorsOf(range);
    if ("error" in parsed) {
      ctx.find("engines-floor", where, `engines.node ${parsed.error}`);
      continue;
    }
    for (const floor of parsed.floors)
      if (!legs.has(floor))
        ctx.find(
          "engines-floor",
          where,
          `the floor ${floor} of engines.node "${range}" has no CI leg: no job that runs the tests uses Node ${floor} (test legs: ${[...legs].toSorted().join(", ") || "none"})`,
        );
  }
}
