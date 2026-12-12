// The source files of a package and which subpath reaches which file. An export entry's `keel-source` target
// is the subpath's entry; a bin's compiled target under dist maps back to its source under src. The files of
// a subpath are those its entry reaches through relative imports. A code entry or bin that cannot be mapped to
// its sources is recorded as unresolved, never dropped, so the checks that read sources can say what they could
// not judge.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { extensionOf, SCRIPT_EXTENSION_LIST, type SourceFile } from "@keel-kit/guards";
import { type ImportRef, importsOf } from "./imports.ts";
import type { Platform } from "./vocabulary.ts";
import { isRecord, SOURCE_CONDITION, type Workspace, type WorkspacePackage } from "./workspace.ts";

/** One export entry: its subpath and the value under it. */
export interface ExportEntry {
  readonly subpath: string;
  readonly value: unknown;
}

/** The entries of an exports map. A string or a conditions object is the root entry. */
export function exportEntries(exportsField: unknown): ExportEntry[] {
  if (exportsField === undefined) return [];
  if (!isRecord(exportsField)) return [{ subpath: ".", value: exportsField }];
  const keys = Object.keys(exportsField);
  if (keys.length > 0 && keys.every((k) => !k.startsWith(".")))
    return [{ subpath: ".", value: exportsField }];
  return keys.map((subpath) => ({ subpath, value: exportsField[subpath] }));
}

/** The first `keel-source` target inside an entry, nested conditions included. */
export function sourceTarget(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const [key, inner] of Object.entries(value)) {
    if (key === SOURCE_CONDITION && typeof inner === "string") return inner;
    const nested = sourceTarget(inner);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** A target that is code: a script or a declaration file, as opposed to a plain file such as a JSON preset. */
export function isScriptTarget(target: string): boolean {
  return SCRIPT_EXTENSIONS.has(extensionOf(target));
}

/**
 * An entry that exports code: any of its targets is a script or declaration file. Only such entries carry the
 * `keel-source` condition; an entry of plain files (`./package.json`, a JSON or YAML preset) has no source.
 */
export function isCodeEntry(value: unknown): boolean {
  return targetsOf(value).some(isScriptTarget);
}

/** Every string target of an entry, nested conditions included. */
export function targetsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(targetsOf);
  if (!isRecord(value)) return [];
  return Object.values(value).flatMap(targetsOf);
}

/** A subpath (or bin) and the files its entry reaches. */
export interface SubpathSources {
  /** "." or "./x" for an export; "bin:<name>" for a bin. */
  readonly subpath: string;
  /** The declared platform; a bin is node. */
  readonly platform: Platform | undefined;
  /** Package-relative entry file, '/' separated. */
  readonly entry: string;
  readonly files: readonly string[];
}

/** A code entry or bin that could not be mapped to its sources, and why. */
export interface UnresolvedSubpath {
  /** "." or "./x" for an export; "bin:<name>" for a bin. */
  readonly subpath: string;
  readonly reason: string;
}

export interface PackageSources {
  /** Every script file under src, package-relative. */
  readonly files: ReadonlyMap<string, string>;
  readonly subpaths: readonly SubpathSources[];
  readonly bins: readonly SubpathSources[];
  /** Subpaths whose `keel-source` target does not exist. */
  readonly missingTargets: readonly { readonly subpath: string; readonly target: string }[];
  /**
   * Code entries and bins whose sources cannot be found: no `keel-source` target, a target that is not a source
   * under src, a wildcard that matches no source, or a bin outside dist or without its source. Their files are
   * unknown, so no check can judge them.
   */
  readonly unresolved: readonly UnresolvedSubpath[];
  /** Imports of each file that parsed. */
  readonly imports: ReadonlyMap<string, readonly ImportRef[]>;
  /** Files that did not parse, with the line the parser stopped at. */
  readonly unparsed: readonly { readonly path: string; readonly line: number }[];
}

const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set(SCRIPT_EXTENSION_LIST);

function listScripts(abs: string, relDir: string, out: Map<string, string>): void {
  if (!existsSync(abs)) return;
  for (const entry of readdirSync(abs, { withFileTypes: true }).toSorted((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    const path = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      listScripts(join(abs, entry.name), path, out);
    } else if (entry.isFile() && SCRIPT_EXTENSIONS.has(extensionOf(entry.name))) {
      out.set(path, readFileSync(join(abs, entry.name), "utf8"));
    }
  }
}

const strip = (target: string): string => posix.normalize(target.replace(/^\.\//, ""));

/** Resolves a relative specifier from `from` against the known files. */
export function resolveRelative(
  files: ReadonlyMap<string, string>,
  from: string,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  const candidates = [base];
  const ext = extensionOf(base);
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".jsx") {
    const stem = base.slice(0, -ext.length);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  }
  candidates.push(`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`);
  return candidates.find((c) => files.has(c));
}

function reach(
  files: ReadonlyMap<string, string>,
  imports: ReadonlyMap<string, readonly ImportRef[]>,
  entry: string,
): string[] {
  const seen = new Set<string>([entry]);
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const ref of imports.get(file) ?? []) {
      const next = resolveRelative(files, file, ref.specifier);
      if (next !== undefined && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return [...seen].toSorted();
}

/** The bin entries of a manifest, by bin name. */
export function binEntries(
  pkg: WorkspacePackage,
): { readonly name: string; readonly target: string }[] {
  const bin = pkg.json.bin;
  if (bin === undefined) return [];
  if (typeof bin === "string") return [{ name: pkg.shortName, target: bin }];
  return Object.entries(bin).map(([name, target]) => ({ name, target }));
}

/** The source file a compiled `dist` target was built from, by the lib preset's src-to-dist layout. */
export function sourceOfDist(target: string): string | undefined {
  const path = strip(target);
  if (!path.startsWith("dist/")) return undefined;
  const stem = path.slice("dist/".length).replace(/\.(m|c)?js$/, "");
  return `src/${stem}.ts`;
}

/** Reads a package's sources and maps each subpath and bin to the files it reaches. */
export function packageSources(ws: Workspace, pkg: WorkspacePackage): PackageSources {
  const dirAbs = join(ws.root, pkg.dir);
  const files = new Map<string, string>();
  if (existsSync(join(dirAbs, "src")) && statSync(join(dirAbs, "src")).isDirectory())
    listScripts(join(dirAbs, "src"), "src", files);
  const imports = new Map<string, readonly ImportRef[]>();
  const unparsed: { path: string; line: number }[] = [];
  for (const [path, text] of files) {
    const file: SourceFile = { path, text };
    const refs = importsOf(file);
    if (refs.ok) imports.set(path, refs.value);
    else unparsed.push({ path, line: refs.error.kind === "parse" ? refs.error.line : 0 });
  }
  const subpaths: SubpathSources[] = [];
  const missingTargets: { subpath: string; target: string }[] = [];
  const unresolved: UnresolvedSubpath[] = [];
  const add = (subpath: string, platform: Platform | undefined, entry: string): void => {
    subpaths.push({ subpath, platform, entry, files: reach(files, imports, entry) });
  };
  for (const { subpath, value } of exportEntries(pkg.json.exports)) {
    const platform = pkg.keel?.platforms[subpath];
    const target = sourceTarget(value);
    if (target === undefined) {
      if (isCodeEntry(value))
        unresolved.push({
          subpath,
          reason: `exports code but has no ${SOURCE_CONDITION} condition`,
        });
      continue;
    }
    const entry = strip(target);
    if (entry.includes("*")) {
      // A pattern entry: each source the pattern matches is one subpath of the pattern.
      const [head = "", tail = ""] = entry.split("*", 2);
      const matched = [...files.keys()].filter(
        (f) => f.length > head.length + tail.length && f.startsWith(head) && f.endsWith(tail),
      );
      if (matched.length === 0)
        unresolved.push({
          subpath,
          reason: `the ${SOURCE_CONDITION} pattern ${target} matches no source`,
        });
      for (const file of matched)
        add(
          subpath.replace("*", file.slice(head.length, file.length - tail.length)),
          platform,
          file,
        );
      continue;
    }
    if (!files.has(entry)) {
      if (!existsSync(join(dirAbs, entry))) missingTargets.push({ subpath, target });
      else
        unresolved.push({
          subpath,
          reason: `the ${SOURCE_CONDITION} target ${target} is not a script source under src`,
        });
      continue;
    }
    add(subpath, platform, entry);
  }
  const bins: SubpathSources[] = [];
  for (const { name, target } of binEntries(pkg)) {
    const subpath = `bin:${name}`;
    const entry = sourceOfDist(target);
    if (entry === undefined) {
      unresolved.push({ subpath, reason: `the bin target ${target} is not under dist` });
      continue;
    }
    if (!files.has(entry)) {
      unresolved.push({ subpath, reason: `the bin target ${target} has no source ${entry}` });
      continue;
    }
    bins.push({ subpath, platform: "node", entry, files: reach(files, imports, entry) });
  }
  return { files, subpaths, bins, missingTargets, unresolved, imports, unparsed };
}
