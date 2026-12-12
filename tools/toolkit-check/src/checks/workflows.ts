// Checks over the CI files: action-pins and engines-floor.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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

const USES = /^\s*(?:-\s+)?uses:\s*["']?([^"'\s#]+)["']?\s*(?:#\s*(.*))?$/;
const SHA = /^[0-9a-f]{40}$/;

/**
 * Every remote `uses:` is pinned by a full commit SHA with a version comment, and one action has one SHA across
 * every file. A run that finds no remote `uses:` at all is a finding, so the check cannot pass vacuously.
 */
export function checkActionPins(ctx: Context): void {
  const shas = new Map<string, Map<string, string>>(); // action -> sha -> first place
  for (const file of ciFiles(ctx.ws.root)) {
    file.text.split("\n").forEach((line, i) => {
      const m = USES.exec(line);
      const value = m?.[1];
      if (value === undefined || value.startsWith("./") || value.startsWith("docker://")) return;
      ctx.examine("action-pins");
      const where = `${file.path}:${i + 1}`;
      const at = value.lastIndexOf("@");
      if (at <= 0) {
        ctx.find("action-pins", where, `${value} names no ref; pin it by commit SHA`);
        return;
      }
      const action = value.slice(0, at).toLowerCase();
      const ref = value.slice(at + 1);
      if (!SHA.test(ref)) {
        ctx.find("action-pins", where, `${action} is pinned by ${ref}, not by a full commit SHA`);
        return;
      }
      if ((m?.[2] ?? "").trim() === "")
        ctx.find("action-pins", where, `${action} has no version comment after its SHA`);
      const seen = shas.get(action) ?? new Map<string, string>();
      if (!seen.has(ref)) seen.set(ref, where);
      shas.set(action, seen);
    });
  }
  for (const [action, seen] of shas)
    if (seen.size > 1)
      ctx.find(
        "action-pins",
        [...seen.values()].join(", "),
        `${action} is pinned to ${seen.size} different SHAs; one action has one SHA`,
      );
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

/** Each floor a package declares in engines.node has a CI leg on that exact version. */
export function checkEnginesFloor(ctx: Context): void {
  const { ws } = ctx;
  const legs = new Set<string>();
  const versionFile = { found: false };
  for (const file of ciFiles(ws.root)) {
    try {
      nodeLegs(parseYaml(file.text), legs, versionFile);
    } catch {
      ctx.find("engines-floor", file.path, "the workflow does not parse as YAML");
    }
  }
  if (versionFile.found) {
    try {
      const root: unknown = JSON.parse(readFileSync(join(ws.root, "package.json"), "utf8"));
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
  if (legs.size === 0)
    ctx.find(
      "engines-floor",
      ".github/workflows",
      "no CI leg names a full Node version; no floor can be held to one",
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
          `the floor ${floor} of engines.node "${range}" has no CI leg (legs: ${[...legs].toSorted().join(", ") || "none"})`,
        );
  }
}
