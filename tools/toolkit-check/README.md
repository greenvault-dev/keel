# @keel-kit/toolkit-check

## Purpose

keel's own package checks. It owns the `keel` field of every package.json and the package map
(`keel-map.json` at the repository root), and holds every package under `packages/*` and `tools/*` to them:
layers and per-subpath platforms, cycles, unique names, map dependencies and waves, the `./testing` shape and
seam ownership, the packed manifests and files, the API against the last published version, changesets,
catalog and peer specs, engines floors, action pins, fixed groups, the source condition and the publisher
fields. Every check proves it cannot pass vacuously: a check that examined nothing is itself a finding.

It also runs keel's gate, `pnpm check`: the steps in order, and with `--changed` the typecheck and the tests
of only the packages a change can reach.

It is a private tooling package of the keel workspace and is never published: only keel follows these
conventions. Projects that consume keel run consumer-check instead.

## Install

Nothing to install: it lives in the workspace. Run it as the last step of the gate, after the build, because
the packed checks read real tarballs. `check:toolkit` is a script of the workspace root: run it there, or from
a package folder as `pnpm -w check:toolkit`.

```sh
pnpm build
pnpm check:toolkit                    # packs every published package into a temp folder, then checks
pnpm check:toolkit --check cycles     # one check; repeatable; nothing is packed unless a selected check reads tarballs
pnpm check:toolkit --packed-dir out   # tarballs packed already (pnpm -r pack --pack-destination out)
pnpm check:toolkit --base HEAD^1      # the ref changes are measured from
pnpm check:toolkit --help             # the flags and every check id
```

The script runs the source with `node --conditions=keel-source`, on Node 22.18 or newer. The check ids are
those of `TOOLKIT_CHECKS` below; `--help` lists them, and so does the error for an unknown one. `--registry`
takes an http or https URL. Without `--base`, changes are measured from the merge base with `origin/main`,
else with a local `main`, else from `HEAD^1`; a clean run says which ref it used and how it was chosen.

Only packed-exports, files and api-diff read tarballs, so only a run that selects one of them packs. When
`pnpm pack` fails, the run prints pnpm's own error, still runs and reports every check that needs no tarball
(the static halves of packed-exports and files included), and exits 2; it says to run the build first only
when a published package has no `dist` folder. A package packed before its build is one finding per tarball
check that says so, not a finding per missing file, and a source map into a source that no longer exists is
reported as stale `dist` output.

Exit codes: 0 clean, 1 findings, 2 not judged (no workspace, an unreadable or invalid `keel-map.json` or
`packages/dev-config/keel.json`, a failed pack, or a usage error). Notes, such as a package with no published
baseline, print on stdout and never fail the run. A failed registry read names the address it tried and the
reason (`ENOTFOUND`, `ECONNREFUSED`).

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/toolkit-check` | node | the vocabulary, the schemas, `checkToolkit` and the registry read |
| `pnpm check:toolkit` (root script) | node | packs, runs every check, prints findings and notes |
| `pnpm check` (root script) | node | the gate: dedupe, typecheck, lint, format, test, build, toolkit, keel-guard, keel-check; stops at the first failure |

### The gate

```sh
pnpm check                          # every step over every package
pnpm check --changed                # typecheck and test only what changed since the base, and its dependents
pnpm check --changed --base HEAD^1  # another base; check:toolkit measures from it too
pnpm check --step test --step lint  # only these steps, in gate order
pnpm check --help                   # the flags and every step id
```

`--changed` reads the changed paths the way changeset-present does: the diff from the base to the working
tree, untracked files included, from the same default base. A rename counts as both of its paths. A package is covered when it holds a changed
path or depends, through any dependency field and transitively, on a package that does. A changed path
outside the packages covers every package, except the paths no typecheck or test reads: `docs/`, pending
changesets, root Markdown and the licence. The run prints what it covers and why before the first step.

Only typecheck and test are narrowed. Dedupe, lint and format are repository-wide, the build stays whole
because toolkit packs every published package, and toolkit, keel-guard and keel-check always run. With no
package covered, the test step is skipped and typecheck runs the root config alone.

keel-guard and keel-check are the guards steps CI runs after this gate, in the same order and with the same
commands, `pnpm exec keel-guard` and `pnpm exec keel-check`, so a red guards step shows before a push. Both run
the built bins, so they follow the build; a lone `--step keel-check` reads the last build. keel-guard needs no
secret: CI passes it no leak terms, and without them `guard.config.ts` runs the generic rules. A `.leak-terms`
file at the root or a `KEEL_LEAK_TERMS` value in the environment adds its terms to a local run.

The scope follows declared dependencies, not imports, so a test that spawns a bin or reads a fixture of its
own package or of a dependency is covered. A test that reads a file of a package it does not depend on is
not; CI's merge queue runs every package and catches that.

Exit codes: 0 passed, 1 a step failed, 2 a usage error, or a workspace or base ref that cannot be read.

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

What each check holds. A finding's `where` is a repo-relative path, with `:line` when a line is at fault; a
finding about a `keel-map.json` entry carries the line of its `"name"`.

| Check | Rule |
|---|---|
| manifest | every package.json parses and carries a valid `keel` field; a broken package is left out of the other checks |
| layering | a runtime package imports, type-only imports included, nothing above its layer and no tooling package; tooling is only a dev dependency of a runtime package; the map's runtime edges obey the same order |
| platform | every export subpath has a platform and every platform an export; a foundation or core root is neutral; a code entry or bin whose sources cannot be found (no `keel-source`, a target outside src, a pattern matching nothing, a bin outside dist) is a finding, never skipped; each subpath's imports (and a bin's, which is node) match its platform: no Node module outside node, no keel subpath of another platform, and no relative import of the entry of a subpath or bin of another platform (reported once, at that import; the subpath's reach stops there); a finding in a reached file names the subpath and the chain of files that reach it; in a package with a neutral root, the `.oxlintrc.json` override that switches the platform rules off lists the entry of every subpath declared non-neutral and of every bin, matches no file a neutral subpath reaches and has no stale glob (a subpath with no platform is left to the finding that says so), and a file that carries `/// <reference types="node" />` or imports a Node module is reached by no neutral subpath and is listed in the override (a file the override lists need not carry the reference: tsc fails one that uses Node types without it) |
| cycles | the graph of map and manifest edges, dev and optional ones included, is acyclic |
| unique-names | names are unique and kebab-case in the workspace and the map, the folder is the name, each package has a map entry with its layer and the home `keel` (a wrong home is reported at the map entry, naming both values) |
| map-deps | the keel packages in dependencies, peerDependencies and devDependencies equal the map's `dependsOn`, dev and optional edges matched both ways (an optional peer is an optional edge or one limited by `only`); dev-config as a dev dependency is implied for every package; an edge's `only` is held to the sources: when it names subpaths of the package itself (contract-kit limited to `./testing`, which covers `./testing/<seam>`), no other subpath or bin reaches a file that imports the dependency (the finding names the chain from that subpath's entry, and stands at the import to change: the import that leads into the entry of a limited subpath, else the import of the dependency); when it names subpaths of the dependency (base limited to `./paths`), only those are imported; a subpath neither package exports is a finding; an `only` that names no subpath (a JSON artifact) is not held to imports |
| waves | wave(dependency) <= wave(package) for every non-optional map edge |
| testing-subpath | each declared seam exports `./testing` and `./testing/<seam>`, and `./testing` exports `<seam>Contract` and `describe<Seam>Conformance`; a `./testing` that imports contract-kit has it as an optional peer; a `./testing` subpath whose sources cannot be found is a finding |
| fake-owner | a seam has one owner; no package defines a fake of a seam another package declares, found by place (`./testing/<seam>`, `src/testing/<seam>.ts`) and by name (a top-level `fake<Seam>`, `Fake<Seam>` or `create<Seam>Fake` in any source); only a tooling kit may re-export the owner's fake |
| packed-exports | publishConfig.exports equals exports without `keel-source`, key order included (a finding says, per subpath, which side lacks it or the value it should have); the packed manifest has no `keel-source` and every export and bin target is in the tarball; a pattern target (`./dist/utils/*.js`) matches something in the tarball, and for each source its `keel-source` pattern matches, the matching target shipped; every bare module a packed `.d.ts` imports (or names in `/// <reference types>`) is the package itself, a Node built-in, or a dependency, peer or optional dependency, and one that ships no declarations (`pg`) has its `@types` package listed too, so a TypeScript consumer never stops with TS7016 or TS2307 inside the package |
| files | `files` lists dist and src; a missing or unreadable tarball is a finding; in the tarball every `files` entry shipped something, no test ships, and every source map resolves |
| readme-sections | Purpose, Install, API, Seams, Testing and Lessons, in order, none empty; an HTML comment such as a placeholder is not content |
| catalog-only | third-party specs are `catalog:`, peers `catalog:peers`, keel packages `workspace:*` or, as peers, `workspace:^`; the catalog holds the name |
| peer-foundation | result, base, log and zod, when listed or imported, are caret peers and never dependencies |
| engines-floor | every package declares engines.node, and each floor of it has a CI leg on exactly that version. A leg is a Node version that a job selects for a step that runs the tests: a command (not quoted text or a comment) that runs a package manager's test or check script, `vitest` or `node --test`, or a local action that has one. It is selected by the latest setup step before it (`node-version` as a full version or `${{ matrix.<key> }}`, or `node-version-file`, read as the root `devEngines.runtime`) or by `pnpm_config_node_version` of the step, the job or the workflow. A matrix value counts only through such a reference (its list, `include` and single-key `exclude` entries); a step or job whose `if:` is a literal false runs nothing. A floor no leg covers is one finding, at the package, or at `.github/workflows` with a count when several packages share it; no leg at all, or no workflow, is one finding |
| api-diff | the packed `.d.ts` files against the latest published tarball; any difference needs a pending changeset, or a version that is not out yet; a registry read that fails the same way for several packages (unreachable, one status) is one finding with the others counted |
| changeset-present | a package whose shipped files changed since the base ref is named by a pending changeset; a commit that only applies changesets (`changeset version`) needs none; a changeset names only workspace packages; an empty changeset (`changeset --empty`) names none and is valid |
| action-pins | consumer-check's rule (`checkActionPins`) over the workflows and local actions: every remote `uses:` is pinned by a full commit SHA, here also with a version comment, one SHA per action |
| fixed-groups | `.changeset/config.json` "fixed" equals the groups `keel.fixedGroup` declares; each package out of step is one finding at its package.json that leads with the fix (add `keel.fixedGroup "<name>"` or take it out of "fixed"; add it to its group or drop its `keel.fixedGroup`); a declared group "fixed" lacks entirely is one finding at the config |
| source-condition | `keel-source` is the first key of every entry that exports code (plain-file entries such as `./package.json` or a JSON preset carry none) and its target is a source under src; a pattern target matches at least one source; the package `tsconfig.json` sets it, and `tsconfig.build.json` too once the package imports another keel package |
| publisher | `packages/dev-config/keel.json` holds an npm scope, an author and a plain https repository; every name uses the scope and every manifest repeats author and repository with its own directory |

A reusable workflow called by local path (`uses: ./.github/workflows/x.yml`) is followed one level, with the
call's inputs (`with`, else the declared default): a `${{ inputs.X }}` Node takes the call's value; a step that runs
`pnpm run` over the lines of an input (`env: LINES: ${{ inputs.scripts }}`, node-gate's line runner) runs the tests
when one of the call's lines is a test command as `pnpm run <line>`; and in a workflow with node-gate's floor
contract (inputs `floor-nodes` and `floor-scripts`), a computed matrix key that the job passes to pnpm as
`pnpm_config_node_version` takes each full version of the call's `floor-nodes`.

engines-floor reads the workflows without running them, so it cannot see: an expression other than a literal
`${{ matrix.<key> }}` or a full version (`fromJSON`, a computed matrix outside that floor contract, `env.X`,
`${{ inputs.X }}` of a workflow that is not called by local path; an action's own `${{ inputs.X }}` is read from
the calling step's `with`), an `if:` other than a literal false, a reusable workflow called from another
repository or from a called workflow (not followed, so no leg), a container image's Node, a test command hidden in
a script file or a command substitution, and whether a step that selects Node fails before the tests run. Such a
version gives no leg, so the check errs towards a finding.

Private packages are never packed or published, so these checks skip them: packed-exports' tarball half,
files, api-diff, changeset-present and peer-foundation (nobody installs a private package, so it has no peers
to share). Every other check, including the static half of packed-exports, holds private packages too.

## Seams

- **The repository root**, the **git base ref** and the **packed-tarball directory** are arguments.
- **RegistryRead** is api-diff's only seam. `npmRegistry` reads the npm registry protocol (packument, then the
  latest tarball) with the fetch it is given; the root script passes the platform's. A name the registry does
  not know (404, or no `latest` tag) has no baseline: api-diff writes a note and no finding, so a workspace
  with nothing published reports that plainly instead of passing silently. A failed read is a finding.
- **The bin** (`main` in `src/cli.ts`) takes the fetch and the pack (default `pnpm pack`) through its deps, so
  its tests judge a failed pack without a registry and without a broken workspace.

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
layer and name rules, pattern exports and unresolved bins, pattern targets missing from the tarball, a package
packed before its build, a source map into a deleted source, the map's `only` on both sides of an edge, an
import that crosses into another platform's entry, entries without a platform and bins in the lint override,
floors named only by a job that runs no tests, a matrix no step uses, test steps disabled by a literal false or
only quoted inside another command, one finding for a floor many packages share and for missing workflows, the
chain and edit point of a map `only` crossed through a limited subpath's entry, fixed-groups and home messages that
name the fix, one finding for a registry that fails every read, tarball reads under `--check files`, empty changesets, the
workspaces that cannot be judged, the import reader, the floors and the schemas. The bin's tests cover a
failed pack (the static checks still report, pnpm's error is shown, the build is blamed only when a dist
folder is missing), a run that needs no tarball packing nothing, and `pnpm pack`'s own error coming through.
The gate's tests hold its scope (a leaf alone, dependents through dev edges, every package for a path outside
the packages, none for documents), the commands of a narrowed run, and the stop at the first failing step.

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
- A tool that failed says its own error: a failed pack prints pnpm's words and still runs every check that
  needs no tarball. A fixed guess at the cause ("run the build first") hides the real one.
- A pattern target is checked against the tarball like any other; skipping it lets a wildcard export ship
  pointing at nothing.
- One wrong import is one finding, at its line. A subpath's reach stops at the entry of another platform, so the
  rules that entry's files then break are not reported again under other names.
- A source a check cannot find is not a source that passed. An export entry without its source condition, or a
  bin outside dist, is reported by every check that reads sources instead of dropping out of the scan.
- One cause is one finding. A missing workflow folder, an unreachable registry or a floor no leg covers, told once
  per package, buries the fix; the finding leads with what to change and counts the rest.
- A value that is named is not a value that is used: a matrix version counts only where a step selects Node from
  it, and a test command counts only when it runs.
- A rule found only by place misses the same thing under another name: fakes are found by file and by name.
- A lint override and the manifest that declares platforms are two statements of one fact; the check holds them
  to each other instead of trusting either.
- With isolatedDeclarations the packed `.d.ts` is the API, so no API snapshot is committed: the published
  tarball is the baseline, and its absence is said out loud.
- A narrowed run follows the declared package graph, not the import graph: tests spawn bins and read fixtures
  that no import names. What the narrowing cannot see, a full run on the way to main has to catch.
