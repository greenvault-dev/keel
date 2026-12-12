// Loading a keel workspace: the package list from pnpm-workspace.yaml, the publisher file, the package map, the
// Changesets config and every package manifest. Root files every check needs fail the whole run; a broken
// package manifest is a finding of the `manifest` check and leaves the package out of the other checks.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { err, ok, type Result } from "@keel-kit/result";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { type ToolkitCheckFailure, ToolkitCheckFailures } from "./failures.ts";
import {
  type CheckFinding,
  KEEL_MAP_FILE,
  type KeelManifest,
  keelManifestSchema,
  keelMapSchema,
  type MapEntry,
} from "./vocabulary.ts";

/** The export condition that points workspace imports at TypeScript sources. */
export const SOURCE_CONDITION = "keel-source";

/** Where the publisher is set once. */
export const PUBLISHER_FILE = "packages/dev-config/keel.json";

/** The package that every package extends for its presets; a dev edge to it is implied, not mapped. */
export const PRESETS_PACKAGE = "dev-config";

const stringRecord = z.record(z.string(), z.string());

/** The parts of package.json the checks read; other fields pass through. */
export interface PackageJson {
  readonly name: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly author?: unknown;
  readonly repository?: unknown;
  readonly exports?: unknown;
  readonly publishConfig?: { readonly exports?: unknown };
  readonly files?: readonly string[];
  readonly bin?: string | Readonly<Record<string, string>>;
  readonly engines?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean }>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly keel?: unknown;
}

export const packageJsonSchema: z.ZodType<PackageJson> = z.looseObject({
  name: z.string().min(1),
  version: z.string().exactOptional(),
  private: z.boolean().exactOptional(),
  author: z.unknown().exactOptional(),
  repository: z.unknown().exactOptional(),
  exports: z.unknown().exactOptional(),
  publishConfig: z.looseObject({ exports: z.unknown().exactOptional() }).exactOptional(),
  files: z.array(z.string()).readonly().exactOptional(),
  bin: z.union([z.string(), stringRecord]).exactOptional(),
  engines: stringRecord.exactOptional(),
  dependencies: stringRecord.exactOptional(),
  peerDependencies: stringRecord.exactOptional(),
  peerDependenciesMeta: z
    .record(z.string(), z.looseObject({ optional: z.boolean().exactOptional() }))
    .exactOptional(),
  devDependencies: stringRecord.exactOptional(),
  optionalDependencies: stringRecord.exactOptional(),
  keel: z.unknown().exactOptional(),
});

/** One workspace package whose manifest parsed. */
export interface WorkspacePackage {
  /** Repo-relative directory, '/' separated. */
  readonly dir: string;
  readonly json: PackageJson;
  /** The name without the scope. */
  readonly shortName: string;
  /** The parsed `keel` field, or undefined when it is missing or invalid (a `manifest` finding). */
  readonly keel: KeelManifest | undefined;
  readonly private: boolean;
}

export interface Publisher {
  readonly scope: string;
  readonly author: string;
  readonly repository: string;
}

const publisherSchema = z.looseObject({
  scope: z.string().exactOptional(),
  author: z.string().exactOptional(),
  repository: z.string().exactOptional(),
});

export interface ChangesetConfig {
  readonly fixed?: unknown;
  readonly changedFilePatterns?: readonly string[];
}

export interface Workspace {
  /** Absolute. */
  readonly root: string;
  readonly packages: readonly WorkspacePackage[];
  readonly publisher: Publisher;
  readonly map: readonly MapEntry[];
  /** `.changeset/config.json`, or undefined when absent or unreadable (a `fixed-groups` finding). */
  readonly changeset: ChangesetConfig | undefined;
  /** pnpm-workspace.yaml `catalog` and `catalogs`, by catalog name ("default" for `catalog`). */
  readonly catalogs: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Findings made while loading: unreadable or invalid package manifests and changeset config. */
  readonly loadFindings: readonly CheckFinding[];
}

const workspaceFileSchema = z.looseObject({
  packages: z.array(z.string()).exactOptional(),
  catalog: stringRecord.exactOptional(),
  catalogs: z.record(z.string(), stringRecord).exactOptional(),
});

const reasonOf = (error: unknown): string => {
  const code: unknown =
    typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : error instanceof Error ? error.name : "error";
};

/** Reads a text file; `undefined` when it does not exist. */
export function readText(path: string): Result<string | undefined, ToolkitCheckFailure> {
  if (!existsSync(path)) return ok(undefined);
  try {
    return ok(readFileSync(path, "utf8"));
  } catch (error) {
    return err(
      ToolkitCheckFailures.make("unreadable", `cannot read ${path}`, {
        path,
        reason: reasonOf(error),
      }),
    );
  }
}

const issuesOf = (error: z.ZodError): string[] =>
  error.issues.map((i) => `${i.path.length > 0 ? `${i.path.join(".")}: ` : ""}${i.message}`);

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Reads and validates a root file every check needs. */
function rootFile<T>(
  root: string,
  rel: string,
  schema: z.ZodType<T>,
  read: (text: string) => { ok: true; value: unknown } | { ok: false },
): Result<T, ToolkitCheckFailure> {
  const text = readText(join(root, rel));
  if (!text.ok)
    return err(
      ToolkitCheckFailures.make("unreadable", `cannot read ${rel}`, {
        path: rel,
        reason: text.error.kind === "unreadable" ? text.error.reason : text.error.kind,
      }),
    );
  if (text.value === undefined)
    return err(
      ToolkitCheckFailures.make("unreadable", `${rel} is missing`, { path: rel, reason: "ENOENT" }),
    );
  const raw = read(text.value);
  if (!raw.ok)
    return err(
      ToolkitCheckFailures.make("invalid", `${rel} does not parse`, {
        path: rel,
        issues: ["not parseable"],
      }),
    );
  const parsed = schema.safeParse(raw.value);
  if (!parsed.success)
    return err(
      ToolkitCheckFailures.make("invalid", `${rel} is invalid`, {
        path: rel,
        issues: issuesOf(parsed.error),
      }),
    );
  return ok(parsed.data);
}

function parseYamlText(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: parseYaml(text) ?? {} };
  } catch {
    return { ok: false };
  }
}

/** Expands the workspace patterns; `dir/*` and plain directories are supported, `!` patterns exclude. */
function expandPatterns(root: string, patterns: readonly string[]): string[] | string {
  const dirs = new Set<string>();
  const excluded = new Set<string>();
  for (const raw of patterns) {
    const negate = raw.startsWith("!");
    const pattern = (negate ? raw.slice(1) : raw).replace(/\/+$/, "");
    const into = negate ? excluded : dirs;
    if (pattern.endsWith("/*") && !pattern.slice(0, -2).includes("*")) {
      const base = pattern.slice(0, -2);
      const abs = join(root, base);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
      for (const name of readdirSync(abs).toSorted()) {
        if (name.startsWith(".") || name === "node_modules") continue;
        const dir = `${base}/${name}`;
        if (statSync(join(root, dir)).isDirectory() && existsSync(join(root, dir, "package.json")))
          into.add(dir);
      }
    } else if (!pattern.includes("*")) {
      if (existsSync(join(root, pattern, "package.json"))) into.add(pattern);
    } else {
      return pattern;
    }
  }
  return [...dirs].filter((d) => !excluded.has(d)).toSorted();
}

/** Loads a workspace. Fails only when no check could run; package-level problems become findings. */
export function loadWorkspace(rootArg: string): Result<Workspace, ToolkitCheckFailure> {
  const root = resolve(rootArg);
  if (!existsSync(join(root, "pnpm-workspace.yaml")))
    return err(
      ToolkitCheckFailures.make("not_workspace", "no pnpm-workspace.yaml at the root", { root }),
    );
  const workspaceFile = rootFile(root, "pnpm-workspace.yaml", workspaceFileSchema, parseYamlText);
  if (!workspaceFile.ok) return workspaceFile;
  const publisherFile = rootFile(root, PUBLISHER_FILE, publisherSchema, parseJson);
  if (!publisherFile.ok) return publisherFile;
  const map = rootFile(root, KEEL_MAP_FILE, keelMapSchema, parseJson);
  if (!map.ok) return map;

  const loadFindings: CheckFinding[] = [];
  const dirs = expandPatterns(root, workspaceFile.value.packages ?? []);
  if (typeof dirs === "string")
    return err(
      ToolkitCheckFailures.make("invalid", "unsupported workspace pattern", {
        path: "pnpm-workspace.yaml",
        issues: [`unsupported pattern ${dirs}: only dir/* and plain directories`],
      }),
    );

  const scope = publisherFile.value.scope ?? "";
  const packages: WorkspacePackage[] = [];
  for (const dir of dirs) {
    const where = `${dir}/package.json`;
    const text = readText(join(root, where));
    if (!text.ok || text.value === undefined) {
      loadFindings.push({ check: "manifest", where, message: "package.json cannot be read" });
      continue;
    }
    const raw = parseJson(text.value);
    const parsed = raw.ok ? packageJsonSchema.safeParse(raw.value) : undefined;
    if (parsed === undefined || !parsed.success) {
      loadFindings.push({
        check: "manifest",
        where,
        message:
          parsed === undefined
            ? "package.json is not JSON"
            : `package.json is invalid: ${issuesOf(parsed.error).join("; ")}`,
      });
      continue;
    }
    const json = parsed.data;
    let keel: KeelManifest | undefined;
    if (json.keel === undefined) {
      loadFindings.push({ check: "manifest", where, message: 'package.json has no "keel" field' });
    } else {
      const k = keelManifestSchema.safeParse(json.keel);
      if (k.success) keel = k.data;
      else
        loadFindings.push({
          check: "manifest",
          where,
          message: `"keel" is invalid: ${issuesOf(k.error).join("; ")}`,
        });
    }
    const shortName =
      scope !== "" && json.name.startsWith(`${scope}/`)
        ? json.name.slice(scope.length + 1)
        : json.name.slice(json.name.lastIndexOf("/") + 1);
    packages.push({ dir, json, shortName, keel, private: json.private === true });
  }

  let changeset: ChangesetConfig | undefined;
  const changesetText = readText(join(root, ".changeset/config.json"));
  const changesetRaw =
    changesetText.ok && changesetText.value !== undefined
      ? parseJson(changesetText.value)
      : undefined;
  const changesetParsed =
    changesetRaw?.ok === true
      ? z
          .looseObject({
            fixed: z.unknown().exactOptional(),
            changedFilePatterns: z.array(z.string()).readonly().exactOptional(),
          })
          .safeParse(changesetRaw.value)
      : undefined;
  if (changesetParsed?.success === true) changeset = changesetParsed.data;

  const catalogs = new Map<string, ReadonlyMap<string, string>>();
  if (workspaceFile.value.catalog !== undefined)
    catalogs.set("default", new Map(Object.entries(workspaceFile.value.catalog)));
  for (const [name, entries] of Object.entries(workspaceFile.value.catalogs ?? {}))
    catalogs.set(name, new Map(Object.entries(entries)));

  return ok({
    root,
    packages,
    publisher: {
      scope,
      author: publisherFile.value.author ?? "",
      repository: publisherFile.value.repository ?? "",
    },
    map: map.value,
    changeset,
    catalogs,
    loadFindings,
  });
}

/** Repo-relative, '/' separated. */
export const rel = (root: string, abs: string): string => relative(root, abs).split("\\").join("/");

/** The scope prefix of keel package names, with the slash. */
export const scopePrefix = (ws: Workspace): string => `${ws.publisher.scope}/`;

/** The short name of a keel package specifier or name (`@scope/name/sub` -> name), or undefined. */
export function keelNameOf(ws: Workspace, specifier: string): string | undefined {
  const prefix = scopePrefix(ws);
  if (ws.publisher.scope === "" || !specifier.startsWith(prefix)) return undefined;
  const rest = specifier.slice(prefix.length);
  const slash = rest.indexOf("/");
  return slash === -1 ? rest : rest.slice(0, slash);
}

/** The export subpath a keel specifier names (`@scope/name/sub` -> `./sub`, `@scope/name` -> `.`). */
export function subpathOf(ws: Workspace, specifier: string): string {
  const rest = specifier.slice(scopePrefix(ws).length);
  const slash = rest.indexOf("/");
  return slash === -1 ? "." : `./${rest.slice(slash + 1)}`;
}

/** A plain JSON object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const DEPENDENCY_FIELDS = [
  "dependencies",
  "peerDependencies",
  "devDependencies",
  "optionalDependencies",
] as const;
export type DependencyField = (typeof DEPENDENCY_FIELDS)[number];

/** How a package depends on another keel package, from its manifest. */
export interface ManifestEdge {
  readonly name: string;
  /** In dependencies, peerDependencies or optionalDependencies. */
  readonly runtime: boolean;
  /** An optional peer or an optional dependency. */
  readonly optional: boolean;
  readonly fields: readonly DependencyField[];
}

/** The keel packages a manifest depends on, by short name. */
export function manifestEdges(ws: Workspace, pkg: WorkspacePackage): ManifestEdge[] {
  const byName = new Map<string, DependencyField[]>();
  for (const field of DEPENDENCY_FIELDS) {
    for (const dep of Object.keys(pkg.json[field] ?? {})) {
      const name = keelNameOf(ws, dep);
      if (name === undefined) continue;
      byName.set(name, [...(byName.get(name) ?? []), field]);
    }
  }
  return [...byName].map(([name, fields]) => {
    const full = `${scopePrefix(ws)}${name}`;
    return {
      name,
      runtime: fields.some((f) => f !== "devDependencies"),
      optional:
        fields.includes("optionalDependencies") ||
        (fields.includes("peerDependencies") &&
          pkg.json.peerDependenciesMeta?.[full]?.optional === true),
      fields,
    };
  });
}
