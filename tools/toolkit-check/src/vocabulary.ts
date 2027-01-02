// The vocabulary toolkit-check owns: layers, platforms, the `keel` package.json field, the package map
// (`keel-map.json`), the closed list of checks and the report they produce.
import { z } from "zod";

/** The closed layer set. foundation < core < adapter < kit < surface; tooling sits beside them. */
export const LAYERS = ["foundation", "core", "adapter", "kit", "surface", "tooling"] as const;
export type Layer = (typeof LAYERS)[number];

/** A layer's place in foundation < core < adapter < kit < surface; tooling, beside the order, is -1. */
export const layerRank = (layer: Layer): number =>
  layer === "tooling" ? -1 : LAYERS.indexOf(layer);

/** The closed platform set, declared per subpath in `keel.platforms`. */
export const PLATFORMS = ["neutral", "node", "browser", "react-native"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** package.json `"keel"`. */
export interface KeelManifest {
  readonly layer: Layer;
  /** Per export subpath. "." is required when the package exports a root. */
  readonly platforms: Readonly<Record<string, Platform>>;
  /** The seams the package owns; each requires `./testing` and `./testing/<seam>`. */
  readonly seams?: readonly string[];
  /** The Changesets fixed group; must match `.changeset/config.json`. */
  readonly fixedGroup?: string;
}

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SUBPATH = /^\.(?:\/[^\s]+)?$/;

export const keelManifestSchema: z.ZodType<KeelManifest> = z.strictObject({
  layer: z.enum(LAYERS),
  platforms: z.record(
    z.string().regex(SUBPATH, "must be a subpath such as . or ./node"),
    z.enum(PLATFORMS),
  ),
  seams: z
    .array(z.string().regex(KEBAB, "must be a kebab-case seam name"))
    .readonly()
    .exactOptional(),
  fixedGroup: z.string().min(1).exactOptional(),
});

/** One edge of the package map. `only` names the subpaths or artifacts the edge is limited to. */
export interface MapDependency {
  readonly name: string;
  readonly only?: string;
  readonly dev?: true;
  /** An optional, lazily loaded edge: excluded from the wave rule, counted for acyclicity. */
  readonly optional?: true;
}

/** One package of `keel-map.json`, which is `MapEntry[]`. */
export interface MapEntry {
  readonly name: string;
  readonly domain: string;
  readonly layer: Layer;
  readonly purpose: string;
  /** What someone would use it for, in plain words. Absent for what no application installs. */
  readonly use?: string;
  /** Other words people search with. */
  readonly words?: readonly string[];
  readonly wave: number;
  /** Where the package lives: "keel", or the repository that is its home. */
  readonly home: string;
  readonly dependsOn: readonly MapDependency[];
}

const mapDependencySchema: z.ZodType<MapDependency> = z.strictObject({
  name: z.string().min(1),
  only: z.string().min(1).exactOptional(),
  dev: z.literal(true).exactOptional(),
  optional: z.literal(true).exactOptional(),
});

export const keelMapSchema: z.ZodType<readonly MapEntry[]> = z
  .array(
    z.strictObject({
      name: z.string().min(1),
      domain: z.string().min(1),
      layer: z.enum(LAYERS),
      purpose: z.string(),
      use: z.string().min(1).exactOptional(),
      words: z.array(z.string().min(1)).min(1).readonly().exactOptional(),
      wave: z.number().min(1).multipleOf(0.5),
      home: z.string().min(1),
      dependsOn: z.array(mapDependencySchema).readonly(),
    }),
  )
  .readonly();

/** The map file at the repository root. */
export const KEEL_MAP_FILE = "keel-map.json";

export const TOOLKIT_CHECKS = [
  "manifest", //          every package.json is readable and its `keel` field is valid
  "layering", //          layer >= highest layer any subpath imports, type-only included; tooling only as a dev
  //                      dependency of runtime packages; published subpaths never import tooling
  "platform", //          foundation/core root neutral; each subpath's imports match its declared platform; the
  //                      lint override of a neutral-root package lists exactly its non-neutral sources
  "cycles",
  "unique-names", //      across the workspace and keel-map.json; map layer == manifest layer
  "map-deps", //          keel dependencies, peerDependencies and devDependencies equal the map's dependsOn
  "waves", //             wave(dep) <= wave(pkg), optional edges excluded
  "testing-subpath", //   declared seams export ./testing and ./testing/<seam>, and ./testing their kit
  "fake-owner", //        no package defines a fake of a seam it does not own
  "packed-exports", //    publishConfig.exports is exports without keel-source; the packed manifest has no
  //                      keel-source condition and every target exists; every module the packed .d.ts
  //                      imports is listed, with its @types package when it ships no declarations
  "files",
  "readme-sections",
  "catalog-only",
  "peer-foundation", //   result, base, log, zod are caret peers
  "engines-floor", //     each declared floor has a CI leg
  "api-diff", //          packed .d.ts vs last published; any diff needs a changeset
  "changeset-present",
  "action-pins",
  "fixed-groups",
  "source-condition", //  keel-source first in every export entry, set in the package tsconfig files
  "publisher", //         scope, author and repository from dev-config/keel.json, repeated by every manifest
] as const;
export type ToolkitCheckId = (typeof TOOLKIT_CHECKS)[number];

/** A broken rule. `where` is a repo-relative path, with `:line` when a line is at fault. */
export interface CheckFinding {
  readonly check: ToolkitCheckId;
  readonly where: string;
  readonly message: string;
}

/** Something a check could not hold to a rule that is not a failure either, such as no published baseline. */
export interface CheckNote {
  readonly check: ToolkitCheckId;
  readonly where: string;
  readonly message: string;
}

export interface ToolkitReport {
  readonly findings: readonly CheckFinding[];
  readonly notes: readonly CheckNote[];
  /** How many items each check examined. A check that ran and examined nothing is itself a finding. */
  readonly examined: Readonly<Partial<Record<ToolkitCheckId, number>>>;
}
