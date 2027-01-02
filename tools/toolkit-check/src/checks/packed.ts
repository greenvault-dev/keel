// Checks on the real tarballs: packed-exports, files and api-diff.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, posix } from "node:path";
import type { GuardFailure } from "@keel-kit/guards";
import { readTarball } from "@keel-kit/guards/tarball";
import { ok, type Result } from "@keel-kit/result";
import { type Context, listSome } from "../context.ts";
import { importsOf } from "../imports.ts";
import type { RegistryRead } from "../registry.ts";
import { binEntries, exportEntries, matchPattern, sourceTarget, targetsOf } from "../sources.ts";
import { isRecord, type WorkspacePackage } from "../workspace.ts";
import { pendingChangesets } from "./changesets.ts";
import { isNodeBuiltin } from "./code.ts";
import { hasSourceCondition } from "./manifests.ts";

const decoder = new TextDecoder();
const text = (bytes: Uint8Array | undefined): string =>
  bytes === undefined ? "" : decoder.decode(bytes);

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    return undefined;
  }
}

/** The files of a package tarball, by path inside its top folder (`package/`), '/' separated. */
export type TarballFiles = ReadonlyMap<string, Uint8Array>;

/** Reads a packed package through guards' tarball reader and strips its top folder. */
export async function packedFiles(
  source: string | Uint8Array,
  label: string,
): Promise<Result<TarballFiles, GuardFailure>> {
  const entries = await readTarball(source, { label });
  if (!entries.ok) return entries;
  const files = new Map<string, Uint8Array>();
  for (const entry of entries.value) {
    const path = entry.path.replace(/^\.\//, "");
    const slash = path.indexOf("/");
    if (slash > 0) files.set(path.slice(slash + 1), entry.bytes);
  }
  return ok(files);
}

/** The selected checks that read the tarballs; each one reports a tarball it could not read. */
export interface TarballRun {
  readonly packedExports: boolean;
  readonly files: boolean;
}

const tarballChecks = (run: TarballRun): ("packed-exports" | "files")[] => [
  ...(run.packedExports ? (["packed-exports"] as const) : []),
  ...(run.files ? (["files"] as const) : []),
];

/**
 * The tarballs of a packed-tarball directory, by the package name inside each. A missing directory or a tarball
 * that cannot be read is a finding of every selected tarball check, so no selection skips it silently.
 */
export async function readPackedDir(
  ctx: Context,
  dir: string,
  run: TarballRun,
): Promise<Map<string, TarballFiles>> {
  const out = new Map<string, TarballFiles>();
  const find = (where: string, message: string): void => {
    for (const check of tarballChecks(run)) ctx.find(check, where, message);
  };
  if (!existsSync(dir)) {
    find(dir, "the packed-tarball directory does not exist");
    return out;
  }
  for (const name of readdirSync(dir).toSorted()) {
    if (!name.endsWith(".tgz")) continue;
    const files = await packedFiles(join(dir, name), name);
    if (!files.ok) {
      find(name, files.error.message);
      continue;
    }
    const manifest = parseJson(text(files.value.get("package.json")));
    const pkgName = isRecord(manifest) ? manifest["name"] : undefined;
    if (typeof pkgName !== "string") {
      find(name, "the tarball holds no package.json with a name");
      continue;
    }
    if (out.has(pkgName)) find(name, `a second tarball of ${pkgName}`);
    out.set(pkgName, files.value);
  }
  return out;
}

const clean = (target: string): string => posix.normalize(target.replace(/^\.\//, ""));

/**
 * The package lists dist in `files` but its tarball holds nothing from it: it was packed before it was built.
 * Every dist target and file would be missing for that one reason, so it is said once, with the cause.
 */
function unbuilt(pkg: WorkspacePackage, files: TarballFiles): boolean {
  const listsDist = (pkg.json.files ?? []).some((f) => clean(f).replace(/\/+$/, "") === "dist");
  return listsDist && ![...files.keys()].some((p) => p.startsWith("dist/"));
}

const notBuilt = (pkg: WorkspacePackage): string =>
  `the tarball holds nothing from dist: ${pkg.json.name} is not built; run the build (pnpm build) before pnpm check:toolkit`;

/** The npm package a bare specifier names: `@scope/name/sub` is `@scope/name`, `name/sub` is `name`. */
export function packageNameOf(specifier: string): string | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#"))
    return undefined;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  return name === undefined || name === "" ? undefined : name;
}

/** The DefinitelyTyped package of a package: `pg` is `@types/pg`, `@scope/name` is `@types/scope__name`. */
export const typesPackageOf = (name: string): string =>
  `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;

/** A `types` condition anywhere in an exports value. */
function exportsTypes(value: unknown): boolean {
  if (!isRecord(value)) return Array.isArray(value) && value.some(exportsTypes);
  return Object.entries(value).some(([key, v]) => key === "types" || exportsTypes(v));
}

/**
 * Whether the installed package `name`, as `pkgDir` resolves it, ships its own declarations; undefined when it is
 * not installed, so nothing can be said.
 */
function shipsTypes(pkgDir: string, name: string, specifier: string): boolean | undefined {
  for (let dir = pkgDir; ; dir = dirname(dir)) {
    const home = join(dir, "node_modules", name);
    const manifestPath = join(home, "package.json");
    if (existsSync(manifestPath)) {
      const manifest = parseJson(readFileSync(manifestPath, "utf8"));
      if (!isRecord(manifest)) return undefined;
      return (
        typeof manifest["types"] === "string" ||
        typeof manifest["typings"] === "string" ||
        exportsTypes(manifest["exports"]) ||
        existsSync(join(home, "index.d.ts")) ||
        // TypeScript can resolve a declaration beside the imported JS entry without a types field.
        exportEntries(manifest["exports"]).some(
          ({ subpath, value }) =>
            subpath === "." + specifier.slice(name.length) &&
            targetsOf(value).some((target) => {
              const declaration = target.replace(/\.([cm]?)js$/, ".d.$1ts");
              return declaration !== target && existsSync(join(home, declaration));
            }),
        )
      );
    }
    if (dirname(dir) === dir) return undefined;
  }
}

const REFERENCE_TYPES = /^\/\/\/\s*<reference\s+types\s*=\s*["']([^"']+)["']/gm;

/**
 * Every bare module a packed declaration file imports reaches a consumer through the package's own manifest: it is
 * the package itself, a Node built-in, or a dependency, peer or optional dependency; and a module that ships no
 * declarations of its own has its `@types` package listed as well. Otherwise a TypeScript app that installs only
 * what the manifest names stops with TS7016 or TS2307 inside the package's `.d.ts`.
 */
function checkDeclarationImports(
  ctx: Context,
  pkg: WorkspacePackage,
  manifest: Record<string, unknown>,
  files: TarballFiles,
): void {
  const where = `${pkg.dir} (packed)`;
  const listed = new Set<string>();
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = manifest[field];
    if (isRecord(deps)) for (const name of Object.keys(deps)) listed.add(name);
  }
  const pkgDir = join(ctx.ws.root, pkg.dir);
  const said = new Set<string>();
  const say = (message: string): void => {
    if (said.has(message)) return;
    said.add(message);
    ctx.find("packed-exports", where, message);
  };
  for (const [path, bytes] of [...files].toSorted(([a], [b]) => a.localeCompare(b))) {
    if (!DECLARATION.test(path)) continue;
    const source = text(bytes);
    const specifiers: string[] = [];
    const imports = importsOf({ path, text: source });
    if (!imports.ok) {
      say(`${path} cannot be parsed, so its imports were not checked`);
      continue;
    }
    for (const ref of imports.value) specifiers.push(ref.specifier);
    for (const match of source.matchAll(REFERENCE_TYPES))
      if (match[1] !== undefined && match[1] !== "node") specifiers.push(match[1]);
    for (const specifier of specifiers) {
      if (isNodeBuiltin(specifier)) continue;
      const name = packageNameOf(specifier);
      if (name === undefined || name === pkg.json.name) continue;
      const types = typesPackageOf(name);
      if (!listed.has(name) && !listed.has(types)) {
        say(
          `${path} imports ${specifier}, but ${name} is not among the dependencies or peers, so a consumer's tsc cannot resolve it`,
        );
        continue;
      }
      if (name.startsWith("@types/") || listed.has(types)) continue;
      if (shipsTypes(pkgDir, name, specifier) === false)
        say(
          `${path} imports ${specifier}, and ${name} ships no declarations; list ${types} as a peer, or a consumer's tsc stops with TS7016`,
        );
    }
  }
}

/** The packed manifest has no source condition and every export and bin target is in the tarball. */
function checkPackedManifest(ctx: Context, pkg: WorkspacePackage, files: TarballFiles): void {
  const where = `${pkg.dir} (packed)`;
  const manifest = parseJson(text(files.get("package.json")));
  if (!isRecord(manifest)) {
    ctx.find("packed-exports", where, "the packed package.json is not JSON");
    return;
  }
  checkDeclarationImports(ctx, pkg, manifest, files);
  const exportsField = manifest["exports"];
  if (hasSourceCondition(exportsField))
    ctx.find("packed-exports", where, 'the packed exports still carry the "keel-source" condition');
  const missingBuild = unbuilt(pkg, files);
  if (missingBuild) ctx.find("packed-exports", where, notBuilt(pkg));
  const targets = exportEntries(exportsField).flatMap((e) =>
    targetsOf(e.value).map((t) => ({ subpath: e.subpath, target: t })),
  );
  for (const { name, target } of binEntries(pkg)) targets.push({ subpath: `bin ${name}`, target });
  const paths = [...files.keys()];
  const sources = [...ctx.sources(pkg).files.keys()];
  for (const { subpath, target } of targets) {
    const path = clean(target);
    if (missingBuild && path.startsWith("dist/")) continue;
    if (!path.includes("*")) {
      if (!files.has(path))
        ctx.find(
          "packed-exports",
          where,
          `${subpath} points at ${target}, which is not in the tarball`,
        );
      continue;
    }
    // A pattern: it must match something, and each source its keel-source pattern matches must have shipped.
    if (!paths.some((p) => matchPattern(path, p) !== undefined)) {
      ctx.find(
        "packed-exports",
        where,
        `${subpath} points at ${target}, which matches nothing in the tarball`,
      );
      continue;
    }
    const source = sourceTarget(
      exportEntries(pkg.json.exports).find((e) => e.subpath === subpath)?.value,
    );
    if (source === undefined || !source.includes("*")) continue;
    for (const file of sources) {
      const stem = matchPattern(clean(source), file);
      if (stem === undefined) continue;
      if (!files.has(path.replace("*", stem)))
        ctx.find(
          "packed-exports",
          where,
          `${subpath.replace("*", stem)} points at ${target.replace("*", stem)}, which is not in the tarball though ${file} exists`,
        );
    }
  }
}

/** Each `files` entry shipped something, no test ships, and every declaration map resolves inside the tarball. */
function checkPackedFiles(ctx: Context, pkg: WorkspacePackage, files: TarballFiles): void {
  const where = `${pkg.dir} (packed)`;
  const paths = [...files.keys()];
  const missingBuild = unbuilt(pkg, files);
  if (missingBuild) ctx.find("files", where, notBuilt(pkg));
  for (const entry of pkg.json.files ?? []) {
    const e = clean(entry).replace(/\/+$/, "");
    if (missingBuild && e === "dist") continue;
    if (!paths.some((p) => p === e || p.startsWith(`${e}/`) || matchesGlob(p, e)))
      ctx.find("files", where, `"files" lists ${entry}, but the tarball holds nothing from it`);
  }
  for (const p of paths)
    if (/^(test|tests|__tests__)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p))
      ctx.find("files", where, `${p} is a test and ships in the tarball`);
  for (const p of paths) {
    if (!p.endsWith(".map")) continue;
    const map = parseJson(text(files.get(p)));
    const sources = isRecord(map) ? map["sources"] : undefined;
    if (!Array.isArray(sources)) {
      ctx.find("files", where, `${p} is not a source map with sources`);
      continue;
    }
    for (const source of sources) {
      if (typeof source !== "string") continue;
      const resolved = posix.normalize(posix.join(posix.dirname(p), source));
      if (files.has(resolved)) continue;
      // A map whose source is gone from the package too is output of a removed source left in dist.
      const stale = !existsSync(join(ctx.ws.root, pkg.dir, resolved));
      ctx.find(
        "files",
        where,
        stale
          ? `${p} maps to ${source}, which no longer exists: dist holds stale output of a removed source; delete dist and rebuild`
          : `${p} maps to ${source}, which is not in the tarball`,
      );
    }
  }
}

/** Runs packed-exports and files over the tarballs of every published package. */
export function checkTarballs(
  ctx: Context,
  tarballs: ReadonlyMap<string, TarballFiles>,
  run: TarballRun,
): void {
  const published = new Set<string>();
  for (const pkg of ctx.ws.packages) {
    if (pkg.private) continue; // never packed for release
    published.add(pkg.json.name);
    const files = tarballs.get(pkg.json.name);
    if (files === undefined) {
      for (const check of tarballChecks(run))
        ctx.find(
          check,
          `${pkg.dir}/package.json`,
          `no tarball of ${pkg.json.name} in the packed directory`,
        );
      continue;
    }
    if (run.packedExports) {
      ctx.examine("packed-exports");
      checkPackedManifest(ctx, pkg, files);
    }
    if (run.files) {
      ctx.examine("files");
      checkPackedFiles(ctx, pkg, files);
    }
  }
  if (run.packedExports)
    for (const name of tarballs.keys())
      if (!published.has(name) && !ctx.ws.packages.some((p) => p.json.name === name))
        ctx.find("packed-exports", name, "a tarball of a package that is not in the workspace");
}

const DECLARATION = /\.d\.[cm]?ts$/;

/** The declaration files of a tarball, without their source-map comment. */
function declarations(files: TarballFiles): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, bytes] of files)
    if (DECLARATION.test(path))
      out.set(
        path,
        text(bytes)
          .replace(/^\/\/# sourceMappingURL=.*$/gm, "")
          .trimEnd(),
      );
  return out;
}

/** The declaration files that differ between two tarballs: added, removed or changed. */
export function declarationDiff(local: TarballFiles, published: TarballFiles): string[] {
  const a = declarations(local);
  const b = declarations(published);
  const out: string[] = [];
  for (const [path, body] of a) if (b.get(path) !== body) out.push(b.has(path) ? path : `+${path}`);
  for (const path of b.keys()) if (!a.has(path)) out.push(`-${path}`);
  return out.toSorted();
}

/** The version a package carries in the checkout before its first release. */
const UNVERSIONED = "0.0.0";

/**
 * The packed `.d.ts` against the last published version: any difference needs a pending changeset, or a version of
 * its own that `changeset version` wrote and the registry does not have as its latest. A package
 * with nothing published has no baseline, which is a note, not a pass and not a finding.
 */
export async function checkApiDiff(
  ctx: Context,
  tarballs: ReadonlyMap<string, TarballFiles>,
  registry: RegistryRead,
): Promise<void> {
  const pending = pendingChangesets(ctx.ws.root);
  // One cause, such as an unreachable registry, fails every read the same way: it is one finding, at the first
  // package it hit, with the others counted.
  const failed = new Map<string, { where: string; message: string; names: string[] }>();
  for (const pkg of ctx.ws.packages) {
    if (pkg.private) continue; // never published, so there is no API to diff
    const local = tarballs.get(pkg.json.name);
    const where = `${pkg.dir}/package.json`;
    if (local === undefined) {
      ctx.find("api-diff", where, `no tarball of ${pkg.json.name}, so its API cannot be compared`);
      continue;
    }
    ctx.examine("api-diff");
    const latest = await registry.latest(pkg.json.name);
    if (!latest.ok) {
      const { error } = latest;
      const cause =
        error.kind === "unreachable"
          ? `${error.kind}:${error.reason}`
          : error.kind === "bad_response"
            ? `${error.kind}:${error.status}`
            : `${error.kind}:${pkg.json.name}`;
      const seen = failed.get(cause);
      if (seen === undefined)
        failed.set(cause, {
          where,
          message: `the registry read failed (${error.kind}): ${error.message}`,
          names: [],
        });
      else seen.names.push(pkg.json.name);
      continue;
    }
    if (latest.value === undefined) {
      ctx.note(
        "api-diff",
        where,
        `${pkg.json.name} has no published baseline; there is no API to compare yet`,
      );
      continue;
    }
    // `changeset version` consumed the changesets and gave this API a version that is not out yet.
    const { version } = pkg.json;
    if (version !== undefined && version !== UNVERSIONED && version !== latest.value.version)
      continue;
    const published = await packedFiles(
      latest.value.tarball,
      `${pkg.json.name}@${latest.value.version}`,
    );
    if (!published.ok) {
      ctx.find(
        "api-diff",
        where,
        `the published tarball of ${latest.value.version} cannot be read`,
      );
      continue;
    }
    const diff = declarationDiff(local, published.value);
    if (diff.length > 0 && !pending.named.has(pkg.json.name))
      ctx.find(
        "api-diff",
        where,
        `the API differs from ${latest.value.version} (${diff.slice(0, 3).join(", ")}${diff.length > 3 ? ", ..." : ""}) and no pending changeset names ${pkg.json.name}`,
      );
  }
  for (const { where, message, names } of failed.values())
    ctx.find(
      "api-diff",
      where,
      names.length === 0
        ? message
        : `${message}; the same failure stopped ${names.length} more package${names.length > 1 ? "s" : ""} (${listSome(names)}), so none of their APIs was compared`,
    );
}
