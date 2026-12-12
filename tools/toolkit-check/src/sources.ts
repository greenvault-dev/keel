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

/**
 * A subpath of platform `from` may import code of platform `to`: neutral code runs anywhere, any other code only
 * on its own platform.
 */
export const platformCanImport = (from: Platform, to: Platform): boolean =>
  to === "neutral" || to === from;

/**
 * A relative import that leads a subpath into the entry of a subpath (or bin) of a platform it may not import.
 * The subpath's reach stops there, so the one wrong import is reported once, at its line, instead of as every
 * rule the entry's own files then break.
 */
export interface PlatformCrossing {
  /** The importing file, package-relative. */
  readonly from: string;
  readonly line: number;
  readonly specifier: string;
  /** The entry it leads into. */
  readonly to: string;
  /** The subpath or "bin:<name>" whose entry `to` is. */
  readonly owner: string;
  readonly ownerPlatform: Platform;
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
  /** For each reached file but the entry, the file whose import first reached it. */
  readonly via: ReadonlyMap<string, string>;
  /** Imports that lead into the entry of a subpath of a platform this one may not import. */
  readonly crossings: readonly PlatformCrossing[];
}

/** How a subpath reaches `file`: the chain of files from its entry, entry first. */
export function reachChain(s: SubpathSources, file: string): string[] {
  const chain = [file];
  for (let at = s.via.get(file); at !== undefined; at = s.via.get(at)) {
    if (chain.includes(at)) break;
    chain.unshift(at);
  }
  return chain;
}

/** A subpath or bin as a reader names it: `"."`, `"./node"`, or `the bin x`. */
export const describeSubpath = (subpath: string): string =>
  subpath.startsWith("bin:") ? `the bin ${subpath.slice(4)}` : JSON.stringify(subpath);

/** The part of `path` a pattern's single `*` stands for (non-empty, may span folders), or undefined. */
export function matchPattern(pattern: string, path: string): string | undefined {
  const star = pattern.indexOf("*");
  if (star === -1) return pattern === path ? "" : undefined;
  const head = pattern.slice(0, star);
  const tail = pattern.slice(star + 1);
  if (path.length <= head.length + tail.length || !path.startsWith(head) || !path.endsWith(tail))
    return undefined;
  return path.slice(head.length, path.length - tail.length);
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

interface Reach {
  readonly files: string[];
  readonly via: Map<string, string>;
  readonly crossings: PlatformCrossing[];
}

/** The files `entry` reaches through relative imports; it does not walk into an entry `stop` names. */
function reach(
  files: ReadonlyMap<string, string>,
  imports: ReadonlyMap<string, readonly ImportRef[]>,
  entry: string,
  stop: (file: string) => { readonly owner: string; readonly platform: Platform } | undefined,
): Reach {
  const seen = new Set<string>([entry]);
  const via = new Map<string, string>();
  const crossings: PlatformCrossing[] = [];
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const ref of imports.get(file) ?? []) {
      const next = resolveRelative(files, file, ref.specifier);
      if (next === undefined || next === entry) continue;
      const owner = stop(next);
      if (owner !== undefined) {
        crossings.push({
          from: file,
          line: ref.line,
          specifier: ref.specifier,
          to: next,
          owner: owner.owner,
          ownerPlatform: owner.platform,
        });
        continue;
      }
      if (!seen.has(next)) {
        seen.add(next);
        via.set(next, file);
        queue.push(next);
      }
    }
  }
  return { files: [...seen].toSorted(), via, crossings };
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
  const missingTargets: { subpath: string; target: string }[] = [];
  const unresolved: UnresolvedSubpath[] = [];
  // Entries first, then what each reaches: a subpath's reach stops at the entry of a subpath it may not import.
  const pending: { subpath: string; platform: Platform | undefined; entry: string }[] = [];
  const add = (subpath: string, platform: Platform | undefined, entry: string): void => {
    pending.push({ subpath, platform, entry });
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
      let matched = 0;
      for (const file of files.keys()) {
        const stem = matchPattern(entry, file);
        if (stem === undefined) continue;
        matched++;
        add(subpath.replace("*", stem), platform, file);
      }
      if (matched === 0)
        unresolved.push({
          subpath,
          reason: `the ${SOURCE_CONDITION} pattern ${target} matches no source`,
        });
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
  const pendingBins: { subpath: string; platform: Platform; entry: string }[] = [];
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
    pendingBins.push({ subpath, platform: "node", entry });
  }
  const owners = new Map<string, { owner: string; platform: Platform }[]>();
  for (const p of [...pending, ...pendingBins])
    if (p.platform !== undefined)
      owners.set(p.entry, [
        ...(owners.get(p.entry) ?? []),
        { owner: p.subpath, platform: p.platform },
      ]);
  const walk = (p: {
    subpath: string;
    platform: Platform | undefined;
    entry: string;
  }): SubpathSources => {
    const own = p.platform;
    const stop = (file: string) =>
      own === undefined
        ? undefined
        : owners.get(file)?.find((o) => !platformCanImport(own, o.platform));
    return { ...p, ...reach(files, imports, p.entry, stop) };
  };
  const subpaths = pending.map(walk);
  const bins = pendingBins.map(walk);
  return { files, subpaths, bins, missingTargets, unresolved, imports, unparsed };
}
