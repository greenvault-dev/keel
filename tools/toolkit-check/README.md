# @keel-kit/toolkit-check

## Purpose

keel's own package checks. It owns the `keel` field of every package.json and the package map
(`keel-map.json` at the repository root), and holds every package under `packages/*` and `tools/*` to them:
layers and per-subpath platforms, cycles, unique names, map dependencies and waves, the `./testing` shape and
seam ownership, the packed manifests and files, the API against the last published version, changesets,
catalog and peer specs, engines floors, action pins, fixed groups, the source condition and the publisher
fields. Every check proves it cannot pass vacuously: a check that examined nothing is itself a finding.

It is a private tooling package of the keel workspace and is never published: only keel follows these
conventions. Projects that consume keel run consumer-check instead.

## Install

Nothing to install: it lives in the workspace. Run it as the last step of the gate, after the build, because
the packed checks read real tarballs:

```sh
pnpm build
pnpm check:toolkit                    # packs every published package into a temp folder, then checks
pnpm check:toolkit --check cycles     # one check; repeatable
pnpm check:toolkit --packed-dir out   # tarballs packed already (pnpm -r pack --pack-destination out)
pnpm check:toolkit --base HEAD^1      # the ref changes are measured from
```

The script runs the source with `node --conditions=keel-source`, on Node 22.18 or newer. Exit codes: 0
clean, 1 findings, 2 not judged (no workspace, an unreadable or invalid `keel-map.json` or
`packages/dev-config/keel.json`, a failed pack, or a usage error). Notes, such as a package with no published
baseline, print on stdout and never fail the run.

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/toolkit-check` | node | the vocabulary, the schemas, `checkToolkit` and the registry read |
| `pnpm check:toolkit` (root script) | node | packs, runs every check, prints findings and notes |

## API

```ts
const LAYERS = ["foundation", "core", "adapter", "kit", "surface", "tooling"] as const;   // type Layer
function layerRank(layer: Layer): number;     // foundation 0 ... surface 4; tooling, beside the order, -1
const PLATFORMS = ["neutral", "node", "browser", "react-native"] as const;                 // type Platform
interface KeelManifest {                       // package.json "keel"
  readonly layer: Layer;
  readonly platforms: Readonly<Record<string, Platform>>;   // per export subpath; "." when the root is exported
  readonly seams?: readonly string[];                       // kebab-case; each needs ./testing and ./testing/<seam>
  readonly fixedGroup?: string;                             // must match .changeset/config.json
}
const keelManifestSchema: z.ZodType<KeelManifest>;          // strict: an unknown key is invalid
interface MapDependency { readonly name: string; readonly only?: string; readonly dev?: true; readonly optional?: true }
interface MapEntry { readonly name: string; readonly domain: string; readonly layer: Layer; readonly purpose: string;
  readonly wave: number; readonly home: string; readonly dependsOn: readonly MapDependency[] }
const keelMapSchema: z.ZodType<readonly MapEntry[]>;        // keel-map.json; KEEL_MAP_FILE = "keel-map.json"

const TOOLKIT_CHECKS = ["manifest", "layering", "platform", "cycles", "unique-names", "map-deps", "waves",
  "testing-subpath", "fake-owner", "packed-exports", "files", "readme-sections", "catalog-only", "peer-foundation",
  "engines-floor", "api-diff", "changeset-present", "action-pins", "fixed-groups", "source-condition",
  "publisher"] as const;                                    // type ToolkitCheckId
interface CheckFinding { readonly check: ToolkitCheckId; readonly where: string; readonly message: string }
interface CheckNote { readonly check: ToolkitCheckId; readonly where: string; readonly message: string }
interface ToolkitReport { readonly findings: readonly CheckFinding[]; readonly notes: readonly CheckNote[];
  readonly examined: Readonly<Partial<Record<ToolkitCheckId, number>>> }   // what each check looked at

interface ToolkitCheckOptions {
  readonly base: string;            // git ref for changeset-present
  readonly packedDir: string;       // one pnpm pack tarball per published package
  readonly registry: RegistryRead;  // api-diff's baseline
  readonly checks?: readonly ToolkitCheckId[];   // default: all
}
function checkToolkit(root: string, o: ToolkitCheckOptions): Promise<Result<ToolkitReport, ToolkitCheckFailure>>;
const ToolkitCheckFailures: Failures<{ not_workspace: { root: string }; unreadable: { path: string; reason: string };
  invalid: { path: string; issues: string[] } }>;          // the workspace could not be judged at all

interface PublishedPackage { readonly version: string; readonly tarball: Uint8Array }
interface RegistryRead { latest(name: string): Promise<Result<PublishedPackage | undefined, RegistryFailure>> }
function npmRegistry(o: { fetch: RegistryFetch; url?: string /* DEFAULT_REGISTRY */; signal?: AbortSignal }): RegistryRead;
const RegistryFailures: Failures<{ unreachable: { name: string; reason: string };
  bad_response: { name: string; status: number }; bad_document: { name: string; issues: string[] } }>;
```

What each check holds. A finding's `where` is a repo-relative path, with `:line` when a line is at fault.

| Check | Rule |
|---|---|
| manifest | every package.json parses and carries a valid `keel` field; a broken package is left out of the other checks |
| layering | a runtime package imports, type-only imports included, nothing above its layer and no tooling package; tooling is only a dev dependency of a runtime package; the map's runtime edges obey the same order |
| platform | every export subpath has a platform and every platform an export; a foundation or core root is neutral; a code entry or bin whose sources cannot be found (no `keel-source`, a target outside src, a pattern matching nothing, a bin outside dist) is a finding, never skipped; each subpath's imports (and a bin's, which is node) match its platform: no Node module outside node, no keel subpath of another platform; in a package with a neutral root, the `.oxlintrc.json` override that switches the platform rules off lists every non-neutral entry, matches no file a neutral subpath reaches and has no stale glob, and a file that carries `/// <reference types="node" />` or imports a Node module is reached by no neutral subpath and is listed in the override (a file the override lists need not carry the reference: tsc fails one that uses Node types without it) |
| cycles | the graph of map and manifest edges, dev and optional ones included, is acyclic |
| unique-names | names are unique and kebab-case in the workspace and the map, the folder is the name, each package has a map entry with its layer and home |
| map-deps | the keel packages in dependencies, peerDependencies and devDependencies equal the map's `dependsOn`, dev and optional edges matched both ways (an optional peer is an optional edge or one limited by `only`); dev-config as a dev dependency is implied for every package |
| waves | wave(dependency) <= wave(package) for every non-optional map edge |
| testing-subpath | each declared seam exports `./testing` and `./testing/<seam>`, and `./testing` exports `<seam>Contract` and `describe<Seam>Conformance`; a `./testing` that imports contract-kit has it as an optional peer; a `./testing` subpath whose sources cannot be found is a finding |
| fake-owner | a seam has one owner; no package defines a fake of a seam another package declares, found by place (`./testing/<seam>`, `src/testing/<seam>.ts`) and by name (a top-level `fake<Seam>`, `Fake<Seam>` or `create<Seam>Fake` in any source); only a tooling kit may re-export the owner's fake |
| packed-exports | publishConfig.exports equals exports without `keel-source`, key order included; the packed manifest has no `keel-source` and every export and bin target is in the tarball |
| files | `files` lists dist and src; a missing or unreadable tarball is a finding; in the tarball every `files` entry shipped something, no test ships, and every source map resolves |
| readme-sections | Purpose, Install, API, Seams, Testing and Lessons, in order, none empty |
| catalog-only | third-party specs are `catalog:`, peers `catalog:peers`, keel packages `workspace:*` or, as peers, `workspace:^`; the catalog holds the name |
| peer-foundation | result, base, log and zod, when listed or imported, are caret peers and never dependencies |
| engines-floor | every package declares engines.node, and each floor of it has a CI leg on exactly that version |
| api-diff | the packed `.d.ts` files against the latest published tarball; any difference needs a pending changeset |
| changeset-present | a package whose shipped files changed since the base ref is named by a pending changeset; a changeset names only workspace packages; an empty changeset (`changeset --empty`) names none and is valid |
| action-pins | consumer-check's rule (`checkActionPins`) over the workflows and local actions: every remote `uses:` is pinned by a full commit SHA, here also with a version comment, one SHA per action |
| fixed-groups | `.changeset/config.json` "fixed" equals the groups `keel.fixedGroup` declares |
| source-condition | `keel-source` is the first key of every entry that exports code (plain-file entries such as `./package.json` or a JSON preset carry none) and its target is a source under src; a pattern target matches at least one source; the package `tsconfig.json` sets it, and `tsconfig.build.json` too once the package imports another keel package |
| publisher | `packages/dev-config/keel.json` holds an npm scope, an author and a plain https repository; every name uses the scope and every manifest repeats author and repository with its own directory |

Private packages are never packed or published, so these checks skip them: packed-exports' tarball half,
files, api-diff, changeset-present and peer-foundation (nobody installs a private package, so it has no peers
to share). Every other check, including the static half of packed-exports, holds private packages too.

## Seams

- **The repository root**, the **git base ref** and the **packed-tarball directory** are arguments.
- **RegistryRead** is api-diff's only seam. `npmRegistry` reads the npm registry protocol (packument, then the
  latest tarball) with the fetch it is given; the root script passes the platform's. A name the registry does
  not know (404, or no `latest` tag) has no baseline: api-diff writes a note and no finding, so a workspace
  with nothing published reports that plainly instead of passing silently. A failed read is a finding.

The package ships no `./testing`: it is private, and contract-kit is not one of its dependencies. Its tests
run the in-memory registry they use and `npmRegistry` against a loopback HTTP server through the same cases.

## Testing

`test/fixtures/clean` is a small workspace that passes every check. Each other folder there is an overlay
with the finding its check must produce: an upward type-only import, a `./testing` subpath importing a
tooling package, a Node import in a neutral root, a lint override that disagrees with `keel.platforms`, a
cycle through a dev edge, a duplicate map name, a manifest dependency missing from the map, a non-optional
dependency in a later wave (and the same edge optional, which passes), an optional peer against a
required map edge (and one limited by `only`, which passes), a declared seam without its kit, a
`./testing/clock` outside its owner (and a tooling re-export, which passes), a `fakeClock` declared in a
non-owner's other file, a leftover source condition, an export target missing from the tarball, a
`files` list without src, a missing README section, a range outside the catalog, result as a regular
dependency, a floor without a CI leg, two SHAs for one action, a fixed group the config lacks, a misplaced
source condition, code entries without one (whose subpaths platform and testing-subpath then report), a foreign author, a changed source without a changeset, and an API that differs from the
published one. A fixture file replaces the clean file at its path; `<file>.merge.json` is a JSON merge patch.
Lint configs are stored as `oxlintrc.json`, because oxlint loads every nested `.oxlintrc.json`.

The tests write each workspace to a temp folder as a git repository, pack it the way pnpm would, and assert
the exact list of findings. Other tests hold the anti-vacuity rule (an empty workspace is a finding for every
check that saw nothing, and an import rule that misses its planted offender stops the run), the fake-owner
layer and name rules, pattern exports and unresolved bins, tarball reads under `--check files`, empty
changesets, the workspaces
that cannot be judged, the import reader, the floors and the schemas.

## Lessons

- A check that scanned nothing passes anything. Each check counts what it examined, and zero is a finding;
  each import rule must also catch a planted offender on every run, through guards' engine.
- A pinned value that is checked across its repeats must first be shown to exist: no workflow `uses:` at all,
  or no CI leg naming a Node version, is a finding, not an empty pass. This holds for action SHAs and for
  engines floors alike.
- Check what ships on the real tarball, not on the source tree (read in memory through guards' `./tarball`): pnpm replaces `exports` with
  `publishConfig.exports` when it packs, and a `files` list can silently drop the folder a source map needs.
- Two copies of one pin drift. One action gets one SHA across every workflow, and the version comment beside
  it is required so a reader can tell what the SHA is.
- A source a check cannot find is not a source that passed. An export entry without its source condition, or a
  bin outside dist, is reported by every check that reads sources instead of dropping out of the scan.
- A rule found only by place misses the same thing under another name: fakes are found by file and by name.
- A lint override and the manifest that declares platforms are two statements of one fact; the check holds them
  to each other instead of trusting either.
- With isolatedDeclarations the packed `.d.ts` is the API, so no API snapshot is committed: the published
  tarball is the baseline, and its absence is said out loud.
