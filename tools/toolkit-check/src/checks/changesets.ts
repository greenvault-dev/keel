// Pending changesets and the changeset-present check: a package whose shipped files changed since the base ref
// is named by a pending changeset.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Context } from "../context.ts";
import type { WorkspacePackage } from "../workspace.ts";
import { isRecord } from "../workspace.ts";

const BUMPS: ReadonlySet<string> = new Set(["patch", "minor", "major"]);

export interface PendingChangesets {
  /** Full package name -> the changeset files that name it. */
  readonly named: ReadonlyMap<string, readonly string[]>;
  /** Changeset files whose front matter is missing or malformed. */
  readonly malformed: readonly string[];
}

// The front matter between the opening and closing `---` lines; the body may be empty (`---\n---`).
const FRONT_MATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/**
 * The parsed front matter of a changeset: null when it is empty or blank, undefined when there is none or it is
 * not YAML.
 */
export function frontMatter(text: string): unknown {
  const m = FRONT_MATTER.exec(text);
  if (m === null) return undefined;
  const body = m[1] ?? "";
  if (body.trim() === "") return null;
  try {
    return parseYaml(body) ?? null;
  } catch {
    return undefined;
  }
}

/** The pending changesets in `.changeset/`, read from their front matter. */
export function pendingChangesets(root: string): PendingChangesets {
  const named = new Map<string, string[]>();
  const malformed: string[] = [];
  const dir = join(root, ".changeset");
  if (!existsSync(dir)) return { named, malformed };
  for (const name of readdirSync(dir).toSorted()) {
    if (!name.endsWith(".md") || name.toLowerCase() === "readme.md") continue;
    const path = `.changeset/${name}`;
    const front = frontMatter(readFileSync(join(dir, name), "utf8"));
    if (front === null) continue; // an empty changeset (`changeset --empty`) releases nothing
    if (!isRecord(front)) {
      malformed.push(path);
      continue;
    }
    for (const [pkg, bump] of Object.entries(front)) {
      if (typeof bump !== "string" || !BUMPS.has(bump)) {
        malformed.push(path);
        continue;
      }
      named.set(pkg, [...(named.get(pkg) ?? []), path]);
    }
  }
  return { named, malformed };
}

function git(root: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", [...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

/**
 * Repo-relative paths changed between `base` and the working tree, untracked files included. A rename is both
 * of its paths: the place a file left changed as much as the place it went to.
 */
export function changedSince(root: string, base: string): string[] | { readonly error: string } {
  if (git(root, ["rev-parse", "--is-inside-work-tree"]) === undefined)
    return { error: "the root is not inside a git repository" };
  if (git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]) === undefined)
    return { error: `the base ref ${base} does not name a commit` };
  const prefix = (git(root, ["rev-parse", "--show-prefix"]) ?? "").trim();
  const diff = git(root, ["diff", "--name-only", "--no-renames", "--relative", base, "--", "."]);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "--", "."]);
  if (diff === undefined || untracked === undefined)
    return { error: "git could not list the changed files" };
  const strip = (p: string): string =>
    prefix !== "" && p.startsWith(prefix) ? p.slice(prefix.length) : p;
  return [...diff.split("\n"), ...untracked.split("\n")]
    .map((p) => strip(p.trim()))
    .filter((p) => p !== "");
}

/** A manifest's text without its version; undefined when it is missing or not an object. */
function withoutVersion(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  try {
    const json: unknown = JSON.parse(text);
    return isRecord(json) ? JSON.stringify({ ...json, version: "" }) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether everything since `base` is what `changeset version` writes: no changeset is pending, at least one was
 * consumed, and the packages changed only their CHANGELOG.md and the version in their package.json. Such a commit
 * needs no changeset of its own. Any other change in a package makes it an ordinary one.
 */
export function isVersionCommit(
  root: string,
  base: string,
  packageDirs: readonly string[],
): boolean {
  const changed = changedSince(root, base);
  if ("error" in changed) return false;
  const pending = pendingChangesets(root);
  if (pending.named.size > 0 || pending.malformed.length > 0) return false;
  const consumed = changed.some(
    (p) =>
      /^\.changeset\/[^/]+\.md$/.test(p) && !/readme\.md$/i.test(p) && !existsSync(join(root, p)),
  );
  if (!consumed) return false;
  return changed.every((path) => {
    const dir = packageDirs.find((d) => path.startsWith(`${d}/`));
    if (dir === undefined || path === `${dir}/CHANGELOG.md`) return true;
    if (path !== `${dir}/package.json` || !existsSync(join(root, path))) return false;
    const before = withoutVersion(git(root, ["show", `${base}:./${path}`]));
    return (
      before !== undefined && before === withoutVersion(readFileSync(join(root, path), "utf8"))
    );
  });
}

/** The package-relative patterns whose change releases a package. */
function shipPatterns(ctx: Context, pkg: WorkspacePackage): readonly string[] {
  const configured = ctx.ws.changeset?.changedFilePatterns;
  if (configured !== undefined && configured.length > 0) return configured;
  const files = (pkg.json.files ?? []).map((f) => f.replace(/^\.\//, "").replace(/\/+$/, ""));
  return ["package.json", "README.md", ...files.flatMap((f) => [f, `${f}/**`])];
}

export function checkChangesetPresent(ctx: Context, base: string): void {
  const { ws } = ctx;
  const changed = changedSince(ws.root, base);
  if ("error" in changed) {
    ctx.find("changeset-present", ".", changed.error);
    return;
  }
  const pending = pendingChangesets(ws.root);
  for (const path of pending.malformed)
    ctx.find(
      "changeset-present",
      path,
      "the changeset front matter is not a map of package names to patch, minor or major",
    );
  const names = new Set(ws.packages.map((p) => p.json.name));
  for (const [name, files] of pending.named)
    if (!names.has(name))
      ctx.find(
        "changeset-present",
        files.join(", "),
        `names ${name}, which is not a workspace package`,
      );
  const versionCommit = isVersionCommit(
    ws.root,
    base,
    ws.packages.map((p) => p.dir),
  );
  for (const pkg of ws.packages) {
    if (pkg.private) continue; // never released
    ctx.examine("changeset-present");
    if (versionCommit) continue;
    const patterns = shipPatterns(ctx, pkg);
    const shipped = changed
      .filter((p) => p.startsWith(`${pkg.dir}/`))
      .map((p) => p.slice(pkg.dir.length + 1))
      .filter((p) => patterns.some((g) => matchesGlob(p, g)));
    if (shipped.length > 0 && !pending.named.has(pkg.json.name))
      ctx.find(
        "changeset-present",
        `${pkg.dir}/package.json`,
        `files that ship changed since ${base} (${shipped.slice(0, 3).join(", ")}${shipped.length > 3 ? ", ..." : ""}) but no pending changeset names ${pkg.json.name}`,
      );
  }
}
