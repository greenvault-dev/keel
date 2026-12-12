// Checks that read the sources: layering, platform (with the neutral-root lint override), testing-subpath,
// fake-owner and source-condition. Imports are judged by guards rules over in-memory files.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, matchesGlob } from "node:path";
import { type Context, type ImportJudge, scanImports } from "../context.ts";
import { declaredNames, exportsOf, type ImportRef } from "../imports.ts";
import {
  describeSubpath,
  exportEntries,
  isCodeEntry,
  type PackageSources,
  platformCanImport,
  reachChain,
  resolveRelative,
  type SubpathSources,
  sourceTarget,
} from "../sources.ts";
import { type Layer, layerRank, type Platform } from "../vocabulary.ts";
import {
  isRecord,
  keelNameOf,
  manifestEdges,
  SOURCE_CONDITION,
  subpathOf,
  type Workspace,
  type WorkspacePackage,
} from "../workspace.ts";

const BUILTINS: ReadonlySet<string> = new Set(builtinModules);

/** A Node built-in module specifier: `node:x`, or a bare built-in name such as `fs` or `fs/promises`. */
export function isNodeBuiltin(specifier: string): boolean {
  if (specifier.startsWith("node:")) return true;
  return BUILTINS.has(specifier) || BUILTINS.has(specifier.split("/")[0] ?? "");
}

/** The layer of a keel package: its manifest's, else the map's. */
function layerOf(ctx: Context, name: string): Layer | undefined {
  return ctx.byName.get(name)?.keel?.layer ?? ctx.mapByName.get(name)?.layer;
}

// ---- layering ---------------------------------------------------------------------------------------------

/** The import judge of the layering rule for a runtime package of layer `own`. */
export function layeringJudge(o: {
  readonly own: Layer;
  readonly nameOf: (specifier: string) => string | undefined;
  readonly layerOf: (name: string) => Layer | undefined;
}): ImportJudge {
  return (ref) => {
    const name = o.nameOf(ref.specifier);
    if (name === undefined) return undefined;
    const layer = o.layerOf(name);
    const kind = ref.typeOnly ? "a type import of" : "imports";
    if (layer === undefined)
      return `${kind} ${ref.specifier}, which is neither a workspace package nor in keel-map.json`;
    if (layer === "tooling")
      return `${kind} the tooling package ${ref.specifier}; published code never imports tooling`;
    if (layerRank(layer) > layerRank(o.own))
      return `${kind} ${ref.specifier} (${layer}), above this package's layer (${o.own})`;
    return undefined;
  };
}

const LAYERING_PLANT = {
  file: { path: "plant/layering.ts", text: 'import type { Rule } from "plant:tooling";\n' },
  judge: layeringJudge({
    own: "core",
    nameOf: (s) => (s === "plant:tooling" ? "plant" : undefined),
    layerOf: () => "tooling",
  }),
};

export function checkLayering(ctx: Context): void {
  const { ws } = ctx;
  for (const entry of ws.map) {
    if (entry.layer === "tooling") continue;
    for (const dep of entry.dependsOn) {
      if (dep.dev === true) continue;
      const layer = ctx.mapByName.get(dep.name)?.layer;
      if (layer === undefined) continue; // map-deps reports it
      ctx.examine("layering");
      if (layer === "tooling")
        ctx.find(
          "layering",
          ctx.mapWhere(entry),
          `${entry.name} (${entry.layer}) depends on the tooling package ${dep.name} outside a dev edge`,
        );
      else if (layerRank(layer) > layerRank(entry.layer))
        ctx.find(
          "layering",
          ctx.mapWhere(entry),
          `${entry.name} (${entry.layer}) depends on ${dep.name} (${layer}), a higher layer`,
        );
    }
  }
  for (const pkg of ws.packages) {
    const own = pkg.keel?.layer;
    if (own === undefined || own === "tooling") continue;
    const where = `${pkg.dir}/package.json`;
    for (const edge of manifestEdges(ws, pkg)) {
      ctx.examine("layering");
      if (edge.runtime && layerOf(ctx, edge.name) === "tooling")
        ctx.find(
          "layering",
          where,
          `the tooling package ${edge.name} is in ${edge.fields.filter((f) => f !== "devDependencies").join(", ")}; tooling is only a dev dependency of a runtime package`,
        );
    }
    const judged = scanImports({
      ctx,
      check: "layering",
      pkg,
      files: [...ctx.sources(pkg).files.keys()],
      judge: layeringJudge({
        own,
        nameOf: (s) => keelNameOf(ws, s),
        layerOf: (name) => layerOf(ctx, name),
      }),
      plant: LAYERING_PLANT,
    });
    ctx.examine("layering", judged);
  }
}

// ---- platform ---------------------------------------------------------------------------------------------

export function platformJudge(o: {
  readonly platform: Platform;
  readonly nameOf: (specifier: string) => string | undefined;
  /** The declared platform of a keel package's subpath; "unexported" when the package lacks it. */
  readonly targetOf: (name: string, subpath: string) => Platform | "unexported" | undefined;
  readonly subpathOf: (specifier: string) => string;
}): ImportJudge {
  return (ref) => {
    if (o.platform !== "node" && isNodeBuiltin(ref.specifier))
      return `a ${o.platform} subpath imports the Node module ${ref.specifier}`;
    const name = o.nameOf(ref.specifier);
    if (name === undefined) return undefined;
    const subpath = o.subpathOf(ref.specifier);
    const target = o.targetOf(name, subpath);
    if (target === "unexported")
      return `imports ${ref.specifier}, a subpath ${name} does not export`;
    if (target !== undefined && !platformCanImport(o.platform, target))
      return `a ${o.platform} subpath imports ${ref.specifier}, which is ${target}`;
    return undefined;
  };
}

const PLATFORM_PLANT = {
  file: { path: "plant/platform.ts", text: 'import { readFileSync } from "node:fs";\n' },
  judge: platformJudge({
    platform: "neutral",
    nameOf: () => undefined,
    targetOf: () => undefined,
    subpathOf: () => ".",
  }),
};

/** Export subpaths of a manifest that are code or files, without ./package.json. */
export function exportedSubpaths(pkg: WorkspacePackage): string[] {
  return exportEntries(pkg.json.exports)
    .map((e) => e.subpath)
    .filter((s) => s !== "./package.json");
}

function targetPlatform(
  ctx: Context,
  name: string,
  subpath: string,
): Platform | "unexported" | undefined {
  const target = ctx.byName.get(name);
  if (target === undefined) return undefined;
  if (!exportedSubpaths(target).includes(subpath)) return "unexported";
  return target.keel?.platforms[subpath];
}

const NODE_REFERENCE = /^\/\/\/\s*<reference\s+types="node"\s*\/>/;

/** The file carries `/// <reference types="node" />` among its leading comment lines. */
export function hasNodeReference(text: string): boolean {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#!")) continue;
    if (NODE_REFERENCE.test(line)) return true;
    if (!line.startsWith("//") && !line.startsWith("/*") && !line.startsWith("*")) return false;
  }
  return false;
}

const PLATFORM_RULES = [
  "import/no-nodejs-modules",
  "no-restricted-globals",
  "no-restricted-properties",
];

/** The `files` globs of the override blocks that switch the platform rules off. */
function platformOverrideGlobs(config: unknown): string[] {
  if (!isRecord(config) || !Array.isArray(config["overrides"])) return [];
  const globs: string[] = [];
  for (const block of config["overrides"]) {
    if (!isRecord(block) || !isRecord(block["rules"]) || !Array.isArray(block["files"])) continue;
    const rules = block["rules"];
    const off = PLATFORM_RULES.some((r) => rules[r] === "off" || rules[r] === 0);
    if (off) for (const glob of block["files"]) if (typeof glob === "string") globs.push(glob);
  }
  return globs;
}

function extendsNeutral(config: unknown): boolean {
  if (!isRecord(config)) return false;
  const ext = config["extends"];
  const list = Array.isArray(ext) ? ext : [ext];
  return list.some((e) => typeof e === "string" && e.endsWith("oxlint-neutral.json"));
}

/**
 * A package with a neutral root keeps Node out of it through its `.oxlintrc.json`, so the override that switches
 * the platform rules off must agree with `keel.platforms`: it lists every entry of a non-neutral subpath or bin,
 * matches no file a neutral subpath reaches, and has no glob under src that matches no non-neutral source. A file
 * that carries `/// <reference types="node" />` or imports a Node module is reached by no neutral subpath and is
 * listed in the override (Node globals are left to the lint preset itself). A file the override lets use Node
 * need not carry the reference: one that uses Node types without it fails tsc.
 */
function checkNeutralRootLint(ctx: Context, pkg: WorkspacePackage): void {
  const sources = ctx.sources(pkg);
  const where = `${pkg.dir}/.oxlintrc.json`;
  // A subpath with no platform is left out: keel.platforms lacking it is its own finding.
  const neutral = new Map<string, string>(); // file -> the neutral subpath that reaches it
  const other = new Set<string>(); // files a non-neutral subpath or bin reaches, shared ones included
  const otherEntries = new Map<string, string>(); // entry -> what it is the entry of
  for (const s of [...sources.subpaths, ...sources.bins]) {
    if (s.platform === undefined) continue;
    if (s.platform === "neutral") {
      for (const f of s.files) if (!neutral.has(f)) neutral.set(f, s.subpath);
      continue;
    }
    for (const f of s.files) other.add(f);
    if (!otherEntries.has(s.entry))
      otherEntries.set(
        s.entry,
        s.subpath.startsWith("bin:")
          ? `the entry of ${describeSubpath(s.subpath)}, which runs on node,`
          : `the entry of the ${s.platform} subpath ${s.subpath} in keel.platforms`,
      );
  }
  const abs = join(ctx.ws.root, where);
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(abs, "utf8"));
  } catch {
    ctx.find(
      "platform",
      where,
      existsSync(abs)
        ? ".oxlintrc.json is not plain JSON"
        : "a package with a neutral root needs an .oxlintrc.json extending oxlint-neutral",
    );
    return;
  }
  if (!extendsNeutral(config))
    ctx.find("platform", where, "a package with a neutral root extends oxlint-neutral.json");
  const globs = platformOverrideGlobs(config);
  const matches = (file: string): string[] => globs.filter((g) => matchesGlob(file, g));
  for (const [file, text] of sources.files) {
    ctx.examine("platform");
    const hit = matches(file);
    const reachedBy = neutral.get(file);
    if (reachedBy !== undefined) {
      if (hit.length > 0)
        ctx.find(
          "platform",
          where,
          `${file} is reached by the neutral subpath ${describeSubpath(reachedBy)}, but the override ${hit.join(", ")} lets it use Node`,
        );
      if (hasNodeReference(text))
        ctx.find(
          "platform",
          `${pkg.dir}/${file}`,
          `a neutral source references the Node types: the neutral subpath ${describeSubpath(reachedBy)} reaches it; only files of non-neutral subpaths carry /// <reference types="node" />`,
        );
      continue;
    }
    // A file no subpath reaches is judged by none: an unresolved entry is reported on its own.
    if (hit.length > 0 || !other.has(file)) continue;
    const entryOf = otherEntries.get(file);
    if (entryOf !== undefined)
      ctx.find("platform", where, `${file} is ${entryOf} but is missing from the override's files`);
    else if (hasNodeReference(text))
      ctx.find(
        "platform",
        where,
        `${file} references the Node types but is missing from the override's files`,
      );
    else {
      const builtin = sources.imports.get(file)?.find((ref) => isNodeBuiltin(ref.specifier));
      if (builtin !== undefined)
        ctx.find(
          "platform",
          where,
          `${file} imports the Node module ${builtin.specifier} but is missing from the override's files`,
        );
    }
  }
  for (const glob of globs) {
    if (!glob.startsWith("src/")) continue;
    if (![...other].some((f) => matchesGlob(f, glob)))
      ctx.find(
        "platform",
        where,
        `the override lists ${glob}, which matches no source a non-neutral subpath or bin reaches`,
      );
  }
}

/** Which subpath reaches a file, and through which files. */
function reachedFrom(s: SubpathSources, file: string): string {
  if (file === s.entry) return `the entry of ${describeSubpath(s.subpath)}`;
  return `${describeSubpath(s.subpath)} reaches it through ${reachChain(s, file).join(" -> ")}`;
}

/** "the neutral subpath "."", "the neutral subpaths ".", "./testing"", "the bin x", joined by "and". */
function describeReachers(reachers: readonly SubpathSources[]): string {
  const groups = new Map<string, string[]>();
  for (const s of reachers) {
    const key = s.subpath.startsWith("bin:") ? "bin" : (s.platform ?? "undeclared");
    groups.set(key, [...(groups.get(key) ?? []), s.subpath]);
  }
  return [...groups]
    .map(([key, subpaths]) =>
      key === "bin"
        ? subpaths.map(describeSubpath).join(" and ")
        : `the ${key} subpath${subpaths.length > 1 ? "s" : ""} ${subpaths.map(describeSubpath).join(", ")}`,
    )
    .join(" and ");
}

/** One finding per import that leads a subpath into the entry of a subpath of a platform it may not import. */
function reportCrossings(
  ctx: Context,
  pkg: WorkspacePackage,
  all: readonly SubpathSources[],
): void {
  const byImport = new Map<string, { message: string; reachers: SubpathSources[] }>();
  for (const s of all) {
    for (const c of s.crossings) {
      const key = `${pkg.dir}/${c.from}:${c.line}`;
      const reached = byImport.get(key);
      if (reached !== undefined) {
        if (!reached.reachers.includes(s)) reached.reachers.push(s);
        continue;
      }
      const owner = c.owner.startsWith("bin:")
        ? `${describeSubpath(c.owner)}, which runs on node`
        : `the ${c.ownerPlatform} subpath ${c.owner}`;
      byImport.set(key, {
        message: `imports ${c.specifier}, which is ${c.to}, the entry of ${owner}`,
        reachers: [s],
      });
    }
  }
  for (const [where, { message, reachers }] of byImport)
    ctx.find(
      "platform",
      where,
      `${describeReachers(reachers)} ${reachers.length > 1 ? "reach" : "reaches"} this file, which ${message}; move the code they share into a file every one of them may import`,
    );
}

export function checkPlatform(ctx: Context): void {
  const { ws } = ctx;
  for (const pkg of ws.packages) {
    const keel = pkg.keel;
    if (keel === undefined) continue;
    const where = `${pkg.dir}/package.json`;
    const subpaths = exportedSubpaths(pkg);
    for (const subpath of subpaths) {
      ctx.examine("platform");
      if (keel.platforms[subpath] === undefined)
        ctx.find("platform", where, `keel.platforms has no platform for the export ${subpath}`);
    }
    for (const subpath of Object.keys(keel.platforms))
      if (!subpaths.includes(subpath))
        ctx.find("platform", where, `keel.platforms names ${subpath}, which is not exported`);
    if (
      (keel.layer === "foundation" || keel.layer === "core") &&
      subpaths.includes(".") &&
      keel.platforms["."] !== "neutral"
    )
      ctx.find(
        "platform",
        where,
        `a ${keel.layer} package must have a neutral root, but keel.platforms["."] is ${keel.platforms["."] ?? "missing"}`,
      );

    const sources = ctx.sources(pkg);
    for (const { subpath, reason } of sources.unresolved) {
      ctx.examine("platform");
      ctx.find(
        "platform",
        where,
        `${subpath} ${reason}, so its imports cannot be judged against its platform`,
      );
    }
    const all = [...sources.subpaths, ...sources.bins];
    reportCrossings(ctx, pkg, all);
    // Files by platform, each with the first subpath of that platform that reaches it.
    const byPlatform = new Map<Platform, Map<string, SubpathSources>>();
    for (const s of all) {
      if (s.platform === undefined) continue;
      const files = byPlatform.get(s.platform) ?? new Map<string, SubpathSources>();
      for (const f of s.files) if (!files.has(f)) files.set(f, s);
      byPlatform.set(s.platform, files);
    }
    for (const [platform, files] of byPlatform) {
      const judge = platformJudge({
        platform,
        nameOf: (s) => keelNameOf(ws, s),
        targetOf: (name, subpath) => targetPlatform(ctx, name, subpath),
        subpathOf: (s) => subpathOf(ws, s),
      });
      const judged = scanImports({
        ctx,
        check: "platform",
        pkg,
        files: [...files.keys()],
        judge: (ref, path) => {
          const message = judge(ref, path);
          const s = files.get(path);
          return message === undefined || s === undefined
            ? message
            : `${message} (${reachedFrom(s, path)})`;
        },
        plant: PLATFORM_PLANT,
      });
      ctx.examine("platform", judged);
    }
    if (keel.platforms["."] === "neutral") checkNeutralRootLint(ctx, pkg);
  }
}

// ---- map-deps: the subpaths an edge is limited to --------------------------------------------------------

/**
 * The subpaths an edge's `only` names: `"./testing"` gives one, `"./fixtures and ./testing"` two, and an
 * artifact such as `"SecretManifest JSON"` none, which no import can be held to.
 */
export function onlySubpaths(only: string): string[] {
  return only.split(/[\s;,]+/).filter((t) => /^\.(?:\/[\w.@-]+)*$/.test(t));
}

/** `limit` covers `subpath`: the subpath itself or one below it (`./testing` covers `./testing/clock`). */
const covers = (limit: string, subpath: string): boolean =>
  subpath === limit || (limit !== "." && subpath.startsWith(`${limit}/`));

interface Limit {
  readonly dep: string;
  readonly only: string;
  readonly subpaths: readonly string[];
  /** Whose subpaths `only` names: the importing package's own, or the dependency's. */
  readonly side: "own" | "dependency";
}

const ONLY_PLANT = {
  file: { path: "plant/only.ts", text: 'import "plant:limited";\n' },
  judge: (ref: { readonly specifier: string }) =>
    ref.specifier === "plant:limited" ? "imports a limited dependency" : undefined,
};

/**
 * Holds each map edge with an `only` to the sources. `only` names subpaths of the importing package (contract-kit
 * limited to `./testing`: no other subpath may reach a file that imports it, so an application that loads only
 * those need not install it) or subpaths of the dependency (base limited to `./paths`: only those may be
 * imported). A subpath that neither package exports is a finding; an `only` that names no subpath names an
 * artifact and is not held to imports.
 */
export function checkMapOnly(ctx: Context): void {
  const { ws } = ctx;
  for (const pkg of ws.packages) {
    const entry = ctx.mapByName.get(pkg.shortName);
    if (entry === undefined) continue; // unique-names reports it
    const own = exportedSubpaths(pkg);
    const limits: Limit[] = [];
    for (const dep of entry.dependsOn) {
      if (dep.only === undefined || dep.dev === true) continue;
      const subpaths = onlySubpaths(dep.only);
      if (subpaths.length === 0) continue;
      ctx.examine("map-deps");
      const target = ctx.byName.get(dep.name);
      const theirs = target === undefined ? [] : exportedSubpaths(target);
      const exportedBy = (list: readonly string[], limit: string) =>
        list.some((s) => covers(limit, s));
      if (subpaths.every((l) => exportedBy(own, l)))
        limits.push({ dep: dep.name, only: dep.only, subpaths, side: "own" });
      else if (target !== undefined && subpaths.every((l) => exportedBy(theirs, l)))
        limits.push({ dep: dep.name, only: dep.only, subpaths, side: "dependency" });
      else if (target !== undefined) {
        const missing = subpaths.filter((l) => !exportedBy(own, l) && !exportedBy(theirs, l));
        if (missing.length > 0)
          ctx.find(
            "map-deps",
            ctx.mapWhere(entry),
            `${entry.name} limits ${dep.name} to "${dep.only}", but ${missing.join(", ")} is a subpath neither ${pkg.shortName} nor ${dep.name} exports`,
          );
      }
    }
    if (limits.length === 0) continue;
    const sources = ctx.sources(pkg);
    const all = [...sources.subpaths, ...sources.bins];
    const reachers = new Map<string, SubpathSources[]>();
    for (const s of all) for (const f of s.files) reachers.set(f, [...(reachers.get(f) ?? []), s]);
    const offences: OnlyOffence[] = [];
    const judged = scanImports({
      ctx,
      check: "map-deps",
      pkg,
      files: [...sources.files.keys()],
      judge: (ref, path) => {
        const name = keelNameOf(ws, ref.specifier);
        const limit = limits.find((l) => l.dep === name);
        if (limit === undefined) return undefined;
        if (limit.side === "dependency") {
          const subpath = subpathOf(ws, ref.specifier);
          return limit.subpaths.some((l) => covers(l, subpath))
            ? undefined
            : `imports ${ref.specifier}, but keel-map.json limits ${pkg.shortName}'s edge to ${limit.dep} to "${limit.only}"`;
        }
        const outside = (reachers.get(path) ?? []).filter(
          (s) => !limit.subpaths.some((l) => covers(l, s.subpath)),
        );
        // Reported below, where the contributor has to edit; guards still counts the import as judged.
        if (outside.length > 0) offences.push({ file: path, ref, limit, outside });
        return undefined;
      },
      plant: ONLY_PLANT,
    });
    ctx.examine("map-deps", judged);
    reportOnlyOffences(ctx, pkg, sources, offences);
  }
}

/** A file reached by subpaths outside an edge's `only` that imports the limited dependency. */
interface OnlyOffence {
  readonly file: string;
  readonly ref: ImportRef;
  readonly limit: Limit;
  readonly outside: readonly SubpathSources[];
}

/**
 * One finding per place to edit. When a subpath outside the limit reaches the offending file through the entry of
 * a subpath inside it (`./node` importing `./testing.ts`), the place is that import; otherwise it is the import of
 * the dependency itself. The finding names the chain from the outside subpath's entry, as platform does.
 */
function reportOnlyOffences(
  ctx: Context,
  pkg: WorkspacePackage,
  sources: PackageSources,
  offences: readonly OnlyOffence[],
): void {
  const limitedEntries = new Map<string, string>();
  const byPlace = new Map<
    string,
    { offence: OnlyOffence; chain: string[]; into?: string; reachers: SubpathSources[] }
  >();
  for (const offence of offences) {
    for (const s of sources.subpaths)
      if (offence.limit.subpaths.some((l) => covers(l, s.subpath)))
        limitedEntries.set(s.entry, s.subpath);
    for (const s of offence.outside) {
      const chain = reachChain(s, offence.file);
      const at = chain.findIndex((f, i) => i > 0 && limitedEntries.has(f));
      const from = chain[at - 1];
      const line =
        at > 0 && from !== undefined
          ? sources.imports
              .get(from)
              ?.find((r) => resolveRelative(sources.files, from, r.specifier) === chain[at])?.line
          : undefined;
      const place =
        line !== undefined && from !== undefined
          ? `${pkg.dir}/${from}:${line}`
          : `${pkg.dir}/${offence.file}:${offence.ref.line}`;
      const known = byPlace.get(place);
      if (known === undefined)
        byPlace.set(place, {
          offence,
          chain,
          ...(line === undefined ? {} : { into: chain[at] ?? "" }),
          reachers: [s],
        });
      else if (!known.reachers.includes(s)) known.reachers.push(s);
    }
  }
  for (const [place, { offence, chain, into, reachers }] of byPlace) {
    const { limit, ref, file } = offence;
    const names = reachers.map((s) => describeSubpath(s.subpath)).join(", ");
    const reach = reachers.length > 1 ? "reach" : "reaches";
    const first = describeSubpath(reachers[0]?.subpath ?? "");
    const route = chain.length > 1 ? ` (${first} through ${chain.join(" -> ")})` : "";
    const why = `keel-map.json limits ${limit.dep} to "${limit.only}" for ${pkg.shortName}, so an application that loads only ${names} need not install it`;
    ctx.find(
      "map-deps",
      place,
      into === undefined
        ? `${names} ${reach} this file${route}, which imports ${ref.specifier}; ${why}`
        : `this import leads ${names} into ${into}, the entry of ${describeSubpath(limitedEntries.get(into) ?? "")}, and so to the import of ${ref.specifier} at ${file}:${ref.line}; ${first} reaches it through ${chain.join(" -> ")}. ${why}; import what ${reachers.length > 1 ? "they need" : "it needs"} from a file that does not import ${limit.dep}`,
    );
  }
}

// ---- testing-subpath and fake-owner -----------------------------------------------------------------------

const camel = (seam: string): string =>
  seam.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const pascal = (seam: string): string => {
  const c = camel(seam);
  return c.charAt(0).toUpperCase() + c.slice(1);
};

/** The names a module exports, following relative `export *` re-exports. */
function exportedNames(files: ReadonlyMap<string, string>, entry: string): Set<string> {
  const names = new Set<string>();
  const seen = new Set<string>();
  const visit = (path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    const text = files.get(path);
    if (text === undefined) return;
    const exported = exportsOf({ path, text });
    if (!exported.ok) return;
    for (const n of exported.value.names) names.add(n);
    for (const from of exported.value.starFrom) {
      const next = resolveRelative(files, path, from);
      if (next !== undefined) visit(next);
    }
  };
  visit(entry);
  return names;
}

export function checkTestingSubpath(ctx: Context): void {
  const { ws } = ctx;
  const kit = "contract-kit";
  for (const pkg of ws.packages) {
    const seams = pkg.keel?.seams ?? [];
    const subpaths = exportedSubpaths(pkg);
    const where = `${pkg.dir}/package.json`;
    const sources = ctx.sources(pkg);
    for (const { subpath, reason } of sources.unresolved) {
      if (subpath !== "./testing" && !subpath.startsWith("./testing/")) continue;
      ctx.examine("testing-subpath");
      ctx.find(
        "testing-subpath",
        where,
        `${subpath} ${reason}, so its exports and imports cannot be read`,
      );
    }
    const testing = sources.subpaths.find((s) => s.subpath === "./testing");
    const names =
      testing === undefined ? new Set<string>() : exportedNames(sources.files, testing.entry);
    for (const seam of seams) {
      ctx.examine("testing-subpath");
      if (!subpaths.includes("./testing"))
        ctx.find("testing-subpath", where, `declares the seam ${seam} but exports no ./testing`);
      if (!subpaths.includes(`./testing/${seam}`))
        ctx.find(
          "testing-subpath",
          where,
          `declares the seam ${seam} but exports no ./testing/${seam}`,
        );
      if (testing === undefined) continue;
      for (const name of [`${camel(seam)}Contract`, `describe${pascal(seam)}Conformance`])
        if (!names.has(name))
          ctx.find(
            "testing-subpath",
            `${pkg.dir}/${testing.entry}`,
            `./testing exports no ${name} for the seam ${seam}`,
          );
    }
    // contract-kit is an optional peer of every package whose ./testing imports it, never a regular dependency.
    const testingFiles = new Set(
      sources.subpaths.filter((s) => s.subpath.startsWith("./testing")).flatMap((s) => s.files),
    );
    const importsKit = [...testingFiles].some((f) =>
      (sources.imports.get(f) ?? []).some((r) => keelNameOf(ws, r.specifier) === kit),
    );
    if (importsKit && pkg.shortName !== kit) {
      ctx.examine("testing-subpath");
      const full = `${ws.publisher.scope}/${kit}`;
      const peer = pkg.json.peerDependencies?.[full] !== undefined;
      const optional = pkg.json.peerDependenciesMeta?.[full]?.optional === true;
      if (pkg.json.dependencies?.[full] !== undefined || !peer || !optional)
        ctx.find(
          "testing-subpath",
          where,
          `./testing imports ${kit}, which must be an optional peer and not a dependency`,
        );
    }
  }
}

/** The names a fake of `seam` goes by: fake<Seam>, Fake<Seam> and create<Seam>Fake. */
export function fakeNamesOf(seam: string): readonly string[] {
  return [`fake${pascal(seam)}`, `Fake${pascal(seam)}`, `create${pascal(seam)}Fake`];
}

/**
 * No package defines a fake of a seam it does not own. A fake is found two ways: by place (a `./testing/<seam>`
 * subpath or a `src/testing/<seam>` file), and by name (a top-level declaration called fake<Seam>, Fake<Seam> or
 * create<Seam>Fake in any source). Only a tooling kit may fill a `./testing/<seam>` place, and only by
 * re-exporting the owner's; importing an owner's fakes to compose them declares no fake name and is allowed.
 */
export function checkFakeOwner(ctx: Context): void {
  const { ws } = ctx;
  const owners = new Map<string, string>();
  for (const pkg of ws.packages) {
    for (const seam of pkg.keel?.seams ?? []) {
      ctx.examine("fake-owner");
      const earlier = owners.get(seam);
      if (earlier !== undefined && earlier !== pkg.shortName)
        ctx.find(
          "fake-owner",
          `${pkg.dir}/package.json`,
          `the seam ${seam} is also declared by ${earlier}`,
        );
      else owners.set(seam, pkg.shortName);
    }
  }
  const byFakeName = new Map<string, string>(); // fake name -> seam
  for (const seam of owners.keys())
    for (const name of fakeNamesOf(seam)) byFakeName.set(name, seam);
  for (const pkg of ws.packages) {
    const sources = ctx.sources(pkg);
    const reported = new Set<string>(); // "<file> <seam>"
    const candidates = new Map<string, string>(); // seam -> package-relative file
    for (const s of sources.subpaths) {
      const m = /^\.\/testing\/(.+)$/.exec(s.subpath);
      if (m?.[1] !== undefined) candidates.set(m[1], s.entry);
    }
    for (const path of sources.files.keys()) {
      const m = /^src\/testing\/([^/]+?)(?:\/index)?\.tsx?$/.exec(path);
      if (m?.[1] !== undefined && !candidates.has(m[1])) candidates.set(m[1], path);
    }
    for (const [seam, file] of candidates) {
      ctx.examine("fake-owner");
      const owner = owners.get(seam);
      if (owner === undefined || owner === pkg.shortName) continue;
      const exported = exportsOf({ path: file, text: sources.files.get(file) ?? "" });
      const reexportsOwner =
        exported.ok &&
        exported.value.onlyReexports &&
        (sources.imports.get(file) ?? []).every((r) => keelNameOf(ws, r.specifier) === owner);
      if (pkg.keel?.layer === "tooling" && reexportsOwner) continue;
      reported.add(`${file} ${seam}`);
      ctx.find(
        "fake-owner",
        `${pkg.dir}/${file}`,
        reexportsOwner
          ? `re-exports the fake of the seam ${seam}, which ${owner} owns; only a tooling kit re-exports a fake, others import it from ${owner}'s ./testing/${seam}`
          : `defines a fake of the seam ${seam}, which ${owner} owns; import it from ${owner}'s ./testing/${seam}`,
      );
    }
    for (const [file, text] of sources.files) {
      ctx.examine("fake-owner");
      const declared = declaredNames({ path: file, text });
      if (!declared.ok) continue; // source-condition reports a source that does not parse
      for (const { name, line } of declared.value) {
        const seam = byFakeName.get(name);
        const owner = seam === undefined ? undefined : owners.get(seam);
        if (seam === undefined || owner === undefined || owner === pkg.shortName) continue;
        if (reported.has(`${file} ${seam}`)) continue;
        ctx.find(
          "fake-owner",
          `${pkg.dir}/${file}:${line}`,
          `declares ${name}, a fake of the seam ${seam}, which ${owner} owns; import it from ${owner}'s ./testing/${seam}`,
        );
      }
    }
  }
}

// ---- source-condition -------------------------------------------------------------------------------------

function conditionOrder(value: unknown, path: string, found: string[]): void {
  if (!isRecord(value)) return;
  const keys = Object.keys(value);
  if (keys.includes(SOURCE_CONDITION) && keys[0] !== SOURCE_CONDITION)
    found.push(
      `${path}: "${SOURCE_CONDITION}" must be the first condition, found ${JSON.stringify(keys)}`,
    );
  for (const [key, inner] of Object.entries(value))
    conditionOrder(inner, `${path}[${JSON.stringify(key)}]`, found);
}

function entryValue(pkg: WorkspacePackage, subpath: string): unknown {
  return exportEntries(pkg.json.exports).find((e) => e.subpath === subpath)?.value;
}

function hasTypeScript(dir: string): boolean {
  if (!existsSync(dir)) return false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
      continue;
    if (entry.isDirectory() && hasTypeScript(join(dir, entry.name))) return true;
    if (entry.isFile() && /\.(c|m)?tsx?$/.test(entry.name)) return true;
  }
  return false;
}

function tsconfigConditions(
  ws: Workspace,
  rel: string,
): { readonly state: "missing" | "not_json" | "ok"; readonly has: boolean } {
  const abs = join(ws.root, rel);
  if (!existsSync(abs)) return { state: "missing", has: false };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(abs, "utf8"));
  } catch {
    return { state: "not_json", has: false };
  }
  const options = isRecord(json) ? json["compilerOptions"] : undefined;
  const conditions = isRecord(options) ? options["customConditions"] : undefined;
  return {
    state: "ok",
    has: Array.isArray(conditions) && conditions.includes(SOURCE_CONDITION),
  };
}

export function checkSourceCondition(ctx: Context): void {
  const { ws } = ctx;
  for (const pkg of ws.packages) {
    ctx.examine("source-condition");
    const where = `${pkg.dir}/package.json`;
    const order: string[] = [];
    conditionOrder(pkg.json.exports, "exports", order);
    for (const message of order) ctx.find("source-condition", where, message);
    // Every entry that exports code starts with the condition; plain-file entries such as ./package.json carry none.
    for (const { subpath, value } of exportEntries(pkg.json.exports)) {
      if (!isCodeEntry(value)) continue;
      if (sourceTarget(value) === undefined)
        ctx.find(
          "source-condition",
          where,
          `exports["${subpath}"] exports code but has no "${SOURCE_CONDITION}" condition; it is the first key of every code entry`,
        );
      else if (isRecord(value) && !Object.keys(value).includes(SOURCE_CONDITION))
        ctx.find(
          "source-condition",
          where,
          `exports["${subpath}"]: "${SOURCE_CONDITION}" is nested; it is the first key of the entry itself`,
        );
    }
    const sources = ctx.sources(pkg);
    for (const { subpath, reason } of sources.unresolved)
      if (!subpath.startsWith("bin:") && sourceTarget(entryValue(pkg, subpath)) !== undefined)
        ctx.find("source-condition", where, `exports["${subpath}"]: ${reason}`);
    for (const { subpath, target } of sources.missingTargets)
      ctx.find(
        "source-condition",
        where,
        `the ${SOURCE_CONDITION} target of ${subpath} (${target}) does not exist`,
      );
    // A source that does not parse hides its imports from every check that reads them.
    for (const { path, line } of sources.unparsed)
      ctx.find(
        "source-condition",
        `${pkg.dir}/${path}${line > 0 ? `:${line}` : ""}`,
        "the source does not parse, so no check can read its imports",
      );
    if (!hasTypeScript(join(ws.root, pkg.dir))) continue;
    const main = tsconfigConditions(ws, `${pkg.dir}/tsconfig.json`);
    if (main.state === "missing")
      ctx.find(
        "source-condition",
        `${pkg.dir}/tsconfig.json`,
        "package has TypeScript sources but no tsconfig.json",
      );
    else if (main.state === "not_json")
      ctx.find("source-condition", `${pkg.dir}/tsconfig.json`, "tsconfig.json is not plain JSON");
    else if (!main.has)
      ctx.find(
        "source-condition",
        `${pkg.dir}/tsconfig.json`,
        `compilerOptions.customConditions must include "${SOURCE_CONDITION}"`,
      );
    // The build program is type-checked before any dist exists, so it resolves other keel packages by source.
    const importsKeel = [...sources.imports.values()].some((refs) =>
      refs.some((r) => {
        const name = keelNameOf(ws, r.specifier);
        return name !== undefined && name !== pkg.shortName;
      }),
    );
    const build = tsconfigConditions(ws, `${pkg.dir}/tsconfig.build.json`);
    if (importsKeel && build.state !== "missing" && !build.has)
      ctx.find(
        "source-condition",
        `${pkg.dir}/tsconfig.build.json`,
        `the package imports another keel package, so compilerOptions.customConditions must include "${SOURCE_CONDITION}"`,
      );
  }
}
