// Fixture workspaces for the tests: test/fixtures/clean plus one overlay per case, written to a temp folder that
// is a git repository. An overlay file replaces the clean file at its path; `<path>.merge.json` is a JSON merge
// patch (RFC 7386) applied to the clean file. `published/<package>/` in an overlay is not part of the workspace:
// it is the source of that package's last published version, for api-diff. Lint configs are stored as
// `oxlintrc.json` and written as `.oxlintrc.json`: oxlint loads every nested `.oxlintrc.json` it finds, ignored
// folders included, and a fixture's config extends a preset that only exists inside the fixture.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative } from "node:path";
import { ok } from "@keel-kit/result";
import type { PublishedPackage, RegistryRead } from "../src/registry.ts";

export const FIXTURES: string = join(import.meta.dirname, "fixtures");

const made: string[] = [];

/** Removes every folder the helpers made. Call from afterEach. */
export function cleanUp(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `toolkit-check-${prefix}-`));
  made.push(dir);
  return dir;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** RFC 7386: objects merge, null deletes, anything else replaces. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isRecord(patch)) return patch;
  const out: Record<string, unknown> = isRecord(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

function files(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, rel))) {
    const path = rel === "" ? name : `${rel}/${name}`;
    if (statSync(join(dir, path)).isDirectory()) out.push(...files(dir, path));
    else out.push(path);
  }
  return out;
}

/** The path a fixture file is written to. */
const target = (path: string): string => path.replace(/(^|\/)oxlintrc\.json$/, "$1.oxlintrc.json");

function copyTree(from: string, root: string): void {
  for (const path of files(from)) {
    mkdirSync(dirname(join(root, target(path))), { recursive: true });
    cpSync(join(from, path), join(root, target(path)));
  }
}

function applyOverlay(root: string, overlay: string): void {
  if (!existsSync(overlay)) throw new Error(`no fixture ${overlay}`);
  for (const path of files(overlay)) {
    if (path.startsWith("published/")) continue;
    const source = join(overlay, path);
    if (path.endsWith(".merge.json")) {
      const into = join(root, target(path.slice(0, -".merge.json".length)));
      const merged = mergePatch(
        JSON.parse(readFileSync(into, "utf8")),
        JSON.parse(readFileSync(source, "utf8")),
      );
      writeFileSync(into, `${JSON.stringify(merged, null, 2)}\n`);
    } else {
      mkdirSync(dirname(join(root, target(path))), { recursive: true });
      cpSync(source, join(root, target(path)));
    }
  }
}

const git = (root: string, ...args: string[]): void => {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: root, stdio: "ignore" },
  );
};

/**
 * The clean workspace with `before` applied, committed as the base, then `after` applied on top (uncommitted).
 */
export function fixtureWorkspace(
  o: { readonly before?: string; readonly after?: string } = {},
): string {
  const root = scratch("ws");
  copyTree(join(FIXTURES, "clean"), root);
  if (o.before !== undefined) applyOverlay(root, join(FIXTURES, o.before));
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "base");
  if (o.after !== undefined) applyOverlay(root, join(FIXTURES, o.after));
  return root;
}

/**
 * Packs one package folder the way pnpm and the lib preset would: exports replaced by publishConfig.exports,
 * `files` copied, and for `dist` one .js, .d.ts and .d.ts.map per source file (the .d.ts holds the source text).
 * With `built: false` the package is packed as if the build had not run: nothing from dist ships. `stale` names
 * sources (relative to src) that were deleted after the last build: their dist output still ships.
 */
export function packFolder(
  pkgDir: string,
  out: string,
  o: { readonly built?: boolean; readonly stale?: readonly string[] } = {},
): string {
  const manifest: unknown = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  if (!isRecord(manifest)) throw new Error("not a manifest");
  const staging = scratch("stage");
  const into = join(staging, "package");
  mkdirSync(into, { recursive: true });
  const packed: Record<string, unknown> = { ...manifest };
  const publishConfig = manifest["publishConfig"];
  if (isRecord(publishConfig) && publishConfig["exports"] !== undefined)
    packed["exports"] = publishConfig["exports"];
  delete packed["publishConfig"];
  writeFileSync(join(into, "package.json"), `${JSON.stringify(packed, null, 2)}\n`);
  if (existsSync(join(pkgDir, "README.md")))
    cpSync(join(pkgDir, "README.md"), join(into, "README.md"));
  const listed = Array.isArray(manifest["files"]) ? manifest["files"].map(String) : [];
  for (const entry of listed) {
    if (entry === "dist") {
      if (o.built === false || !existsSync(join(pkgDir, "src"))) continue;
      for (const source of [...files(join(pkgDir, "src")), ...(o.stale ?? [])]) {
        if (!source.endsWith(".ts")) continue;
        const stem = source.slice(0, -3);
        const base = posix.basename(stem);
        const dist = join(into, "dist", stem);
        mkdirSync(dirname(dist), { recursive: true });
        writeFileSync(`${dist}.js`, "export {};\n");
        const sourcePath = join(pkgDir, "src", source);
        const text = existsSync(sourcePath) ? readFileSync(sourcePath, "utf8") : "export {};\n";
        writeFileSync(`${dist}.d.ts`, `${text}//# sourceMappingURL=${base}.d.ts.map\n`);
        const mapSource = relative(dirname(`dist/${stem}`), `src/${source}`)
          .split("\\")
          .join("/");
        writeFileSync(
          `${dist}.d.ts.map`,
          JSON.stringify({ version: 3, file: `${base}.d.ts`, sources: [mapSource], mappings: "" }),
        );
      }
    } else if (existsSync(join(pkgDir, entry))) {
      cpSync(join(pkgDir, entry), join(into, entry), { recursive: true });
    }
  }
  const name = String(manifest["name"]).replace("@", "").replace("/", "-");
  const tgz = join(out, `${name}-${String(manifest["version"])}.tgz`);
  // COPYFILE_DISABLE keeps macOS tar from adding `._*` metadata entries, which pnpm pack never writes.
  execFileSync("tar", ["-czf", tgz, "-C", staging, "package"], {
    stdio: "ignore",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  return tgz;
}

/** Packs every published package of a fixture workspace into a new folder. */
export function packWorkspace(root: string): string {
  const out = scratch("packed");
  for (const name of readdirSync(join(root, "packages"))) {
    const dir = join(root, "packages", name);
    const manifest: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (isRecord(manifest) && manifest["private"] === true) continue;
    packFolder(dir, out);
  }
  return out;
}

/** The published version of a fixture package: the clean package with `published/<name>/` over it. */
export function publishedTarball(caseName: string, name: string): Uint8Array {
  const dir = scratch("published");
  cpSync(join(FIXTURES, "clean", "packages", name), dir, { recursive: true });
  cpSync(join(FIXTURES, caseName, "published", name), dir, { recursive: true });
  return readFileSync(packFolder(dir, scratch("published-out")));
}

/** A registry read over a fixed set of published packages; any other name is unpublished. */
export function fixedRegistry(
  published: ReadonlyMap<string, PublishedPackage> = new Map(),
): RegistryRead {
  return {
    latest: (name) => Promise.resolve(ok(published.get(name))),
  };
}
