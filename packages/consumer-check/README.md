# @keel-kit/consumer-check

## Purpose

The check every repository that consumes keel runs: keel packages pinned exactly and never linked from a local
folder, pnpm settings that keep dev-config's supply-chain template, Node, action and image pins that agree with each other, the preconditions of a deploy that does not
re-test, and the adoption file that records which keel packages a repository uses. It reads pnpm and npm
files, workflows and Dockerfiles, and needs no network. `keel-link` and `keel-unlink` point a repository at a
local keel checkout for iteration, and the check fails while such a link is left behind.

## Install

```sh
# pnpm: dev-config ships the settings template the pnpm-settings check compares with
pnpm add -D --save-exact @keel-kit/consumer-check @keel-kit/dev-config @keel-kit/result zod
# npm
npm install -D --save-exact @keel-kit/consumer-check @keel-kit/result zod
```

Pin exact versions in applications: `exact-pins` fails a range such as `^1.2.3`. pnpm saves exact versions by
itself only once dev-config's template (which sets `saveExact`) is in `pnpm-workspace.yaml`, so the first
install needs `--save-exact`. Available once keel's packages are published; until then, install them from a
registry on your own machine (see [Trying packages before a release](#trying-packages-before-a-release)).
Node 22.18 or newer.

Terms used below:

- **Scope**: the npm scope whose packages are held to keel's rules, `@keel-kit` by default. A *scoped package*
  is one whose name starts with a listed scope. `.keel/check.json` can list other scopes.
- **Adoption file**: `.keel/adoption.json`, the record of which keel packages the repository uses (`adopted`),
  means to use (`planned`) or has decided against (`declined`). Every scoped package the manifests depend on
  must be `adopted`, consumer-check and dev-config included.
- **Local link**: a dependency installed from a folder on this machine rather than from the registry: a
  `link:`, `file:` or `portal:` spec, or an entry `keel-link` made.
- **Link state**: `.keel/link-state.json`, where `keel-link` records what it replaced so `keel-unlink` can put
  it back.
- **Template**: `pnpm-settings.yaml` in the installed `@keel-kit/dev-config`, the supply-chain settings every
  pnpm workspace copies into its `pnpm-workspace.yaml`.
- **k3s-publish** and **node-gate**: keel's reusable workflows for the deploy and for the CI gate.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/consumer-check` | node | `@keel-kit/result`, `zod` (peers), `yaml` |
| `@keel-kit/consumer-check/adoption` | node | `zod` (peer) |
| `@keel-kit/consumer-check/link` | node | `@keel-kit/result`, `zod` (peers), `yaml` |

Bins: `keel-check [root]` (exit 0 clean, 1 findings, 2 the repository could not be judged),
`keel-link <keel-dir> <pkg...>` and `keel-unlink`. Each answers `-h` and `--help` with its usage and exit 0,
and refuses an unknown flag or a wrong number of arguments with its usage and exit 2, before it changes
anything:

```text
$ keel-check --json
keel-check: unknown option "--json"
usage: keel-check [root]
```

Add `.keel/link-state.json` to `.gitignore`. In a pnpm repository, run `keel-check` after the install: it
reads dev-config's template from `node_modules`. `pnpm exec` may refuse to start while `node_modules` is out
of step with the lockfile; `node_modules/.bin/keel-check` runs the check on the tree as it is.

The bins run on the `@keel-kit/result`, `zod` and `yaml` installed in the repository, the copies a local link
may have replaced. When those cannot load, the bin says so and exits 2, never 1, so CI does not read it as
findings:

```text
$ keel-check
keel-check: cannot load the packages it runs on (@keel-kit/result, zod and yaml, as installed in this repository): Cannot find module '…/node_modules/@keel-kit/result/dist/index.js' imported from …
  These entries are local links:
    node_modules/@keel-kit/result -> ../../../outside/result
  keel-check runs on the copies installed here. Install them from the registry: run keel-unlink if keel-link made a link, replace a link:, file: or portal: dependency with a version, run the install, then run keel-check again.
```

The local links listed are the ones the bin itself loads its packages through: for each name under
`node_modules/@keel-kit`, the nearest entry above the folder the bin is installed in, as Node finds it. The list
is the same when the bin runs from a workspace package or is given a root, with paths shown from the current
folder. `-h`, `--help` and argument errors are answered before anything loads, so they work in this state too.

## API

```ts
const CONSUMER_CHECKS = ["no-local-links", "exact-pins", "pnpm-settings", "node-pins",
  "action-pins", "image-pins", "deploy-preconditions", "adoption-file", "link-state"] as const;
type ConsumerCheckId = (typeof CONSUMER_CHECKS)[number];
interface CheckFinding { readonly check: ConsumerCheckId; readonly where: string; readonly message: string }

const KEEL_SCOPE: string;                         // "@keel-kit"
const CONSUMER_CONFIG_FILE = ".keel/check.json";
interface ConsumerConfig {
  readonly scopes: readonly string[];             // default [KEEL_SCOPE]
  readonly pinnedImages?: readonly { pattern: string; files: readonly string[] }[];
}
const consumerConfigSchema: z.ZodType<ConsumerConfig>;

const ConsumerCheckFailures: Failures<{
  missing_manifest: { path: string };             // no package.json at the root
  unreadable: { path: string; reason: string };   // a file or folder the checks need exists but cannot be read, listed or parsed
  invalid_config: { path: string; issues: string[] };
}>;
function checkConsumer(root: string): Promise<Result<readonly CheckFinding[], ConsumerCheckFailure>>;

// The rule behind action-pins, for a tool that reads its own workflow files:
interface TextFile { readonly path: string; readonly text: string }   // path repository-relative, with "/"
interface ActionPinFinding { readonly where: string; readonly message: string }
interface ActionPinsReport { readonly examined: number; readonly findings: readonly ActionPinFinding[] }
function checkActionPins(files: readonly TextFile[], o?: { requireVersionComment?: boolean }): ActionPinsReport;
                                                  // examined: remote `uses:` read (not ./ or docker://);
                                                  // requireVersionComment: a comment such as `# v4.2.1` after each SHA

// @keel-kit/consumer-check/adoption
const ADOPTION_FILE = ".keel/adoption.json";
const ADOPTION_STATUS = ["planned", "adopted", "declined"] as const;
interface AdoptionEntry { package: string; status: AdoptionStatus; issue?: string; reason?: string }
const adoptionSchema: z.ZodType<readonly AdoptionEntry[]>;

// @keel-kit/consumer-check/link
const LINK_STATE_FILE = ".keel/link-state.json";
function repositoryRoot(dir: string): string;     // the workspace root above a workspace package, else dir's repository
function keelLink(root: string, keelDir: string, packages: readonly string[]): Result<LinkReport, LinkFailure>;
interface LinkReport {
  state: LinkState;                               // the whole link, earlier entries first
  added: readonly LinkEntry[];                    // what this call linked; empty when all was linked already
}
interface UnlinkReport {
  restored: readonly string[];                    // put back as they were
  untouched: readonly string[];                   // a link that stopped half-way never reached them
  skipped: readonly string[];                     // an install replaced them since the link; left as they are
}
function keelUnlink(root: string): Result<UnlinkReport, LinkFailure>;
function readLinkState(root: string): Result<LinkState | undefined, LinkFailure>;
// LinkFailure kinds: not_a_keel_checkout, not_repository_root (root is a workspace package or a folder
// inside a repository), unknown_package, not_installed, already_linked (a standing link that cannot be added
// to: another checkout's, or one in a workspace package; payload path and keelDir), not_linked, unreadable, io
```

What each check holds, over the root `package.json` and every workspace package (`pnpm-workspace.yaml`
`packages`, or the npm `workspaces` field). Those patterns follow the package manager's rule: `*`, `**`, `?`,
`[ab]` and `{a,b}` match directory names that hold a `package.json`, case-sensitively on every platform, `!`
excludes, and a wildcard never enters dot folders, `node_modules` or `dist`. A dependency is the package it
installs, so an `npm:<name>@<range>` alias counts as `<name>`; an override targets the last package of its key (`a>b`, `a/b`
and `**/b` all target `b`).

| Check | Rule | What to do about a finding |
|---|---|---|
| `no-local-links` | No `link:`, `file:` or `portal:` dependency, override or lockfile entry for a scoped package. In `pnpm-lock.yaml` that is an importer's dependencies, the top-level `overrides`, and the `snapshots` and `packages` entries: their dependencies, a key that names a local spec, and a directory resolution. An importer's `workspace:` dependency that pnpm links to a member inside the repository is no local link; one linked to a folder outside the repository is | Depend on a published version, remove the override, and run the install so the lockfile drops the entry |
| `exact-pins` | `zod` and every scoped package have an exact version (`catalog:` specs are resolved); no override targets a listed scope | Write the exact version (`1.2.3`, not `^1.2.3`); pin a scoped package in the manifest instead of overriding it |
| `pnpm-settings` | pnpm only: `pnpm-workspace.yaml` keeps the template of the installed `@keel-kit/dev-config`. A template scalar must match; a template list or map must keep every entry and may gain more. Each `allowBuilds` value is `true` or `false` with its reason as a trailing comment, and `minimumReleaseAgeExclude` lists `<scope>/*` for every scope or is explicitly `[]` for the full delay. dev-config not installed is a finding | Copy the named setting from the template; give the build decision its reason as a comment. dev-config missing: add it as a dev dependency; declared but not installed: run `pnpm install` |
| `node-pins` | `.node-version`, `.nvmrc`, `devEngines.runtime` and every Dockerfile `FROM node:<x.y.z>` (ARG defaults substituted; `FROM <stage>` names the stage) agree, and every `engines.node` range admits that version. A pin that is not a full x.y.z, such as `node:22-alpine`, is a finding | Write one full x.y.z everywhere and widen the `engines.node` range that excludes it |
| `action-pins` | Every remote `uses:` in workflows and local actions is pinned by a full commit SHA, and one action has one SHA | Replace the tag with the 40-character commit SHA (keep the tag as a comment); use one SHA per action |
| `image-pins` | For each `pinnedImages` entry: the image appears in every listed file, every reference has an `@sha256` digest, and all carry the same one. A reference is the name with a digest anywhere; the name with a tag after `image:`, `container:`, `FROM` or in a Dockerfile `ARG` default; or the bare name after `image:`, `container:` or `FROM`. The same word as a service key, a value, part of a URL (a `host:port` too) or an argument (`postgres:5432`) is not one, so a tagged name without a digest in a shell line goes unseen | Add `@sha256:<digest>` to each reference, the same digest in every listed file; fix the pattern or the file list when the image does not appear |
| `deploy-preconditions` | A workflow that calls `k3s-publish` runs on `push` only, no job it needs has an `if:`, and some workflow calls `node-gate` and runs on `merge_group` (the merge queue's event). A call is a job's own `uses:` whose path ends in `k3s-publish.yml` or `node-gate.yml` (`.yaml` too), remote (`owner/repo/.github/workflows/k3s-publish.yml@<sha>`) or local (`./.github/workflows/k3s-publish.yml`). A step's `uses:` runs an action, not one of these workflows, and is not a call | Drop the other triggers from the deploy workflow; move the condition out of the jobs the publish needs; call `node-gate` from a workflow that runs on `merge_group` |
| `adoption-file` | `.keel/adoption.json` exists and is valid; every scoped dependency is `adopted`, and every adopted package is a dependency | Create the file, or mark the named package `adopted`; remove `adopted` from a package nothing depends on |
| `link-state` | No `.keel/link-state.json` in the root or in any workspace package | Run `keel-unlink` anywhere in the repository |

`.keel/check.json` is optional. `scopes` replaces the default rather than adding to it: list `@keel-kit` along
with your own scopes, or keel's packages are no longer checked.

```json
{
  "scopes": ["@keel-kit", "@your-scope"],
  "pinnedImages": [{ "pattern": "postgres", "files": ["compose.yaml", ".github/workflows/ci.yml"] }]
}
```

`.keel/adoption.json`:

```json
[
  { "package": "@keel-kit/result", "status": "adopted" },
  { "package": "@keel-kit/log", "status": "planned", "issue": "https://example.com/issues/12" },
  { "package": "@keel-kit/jobs", "status": "declined", "reason": "the queue stays in the database" }
]
```

`keel-link <keel-dir> result base` replaces the installed entries of those packages under `node_modules` (in the
root and in each workspace package) with symlinks to the package directories of the keel checkout. Build them
there in watch mode; the consumer runs their `dist`. keel-link does not build: a package whose `dist` is missing
links all the same, and the consumer fails to import it until the build has written it. No manifest, lockfile or
workspace file changes. In an npm repository, linking `result` that way replaces the copy the bins load
themselves, so `keel-check` and `keel-link` exit 2 until the build has written it; `keel-unlink` loads without
`@keel-kit/result` and `zod` and puts it back all the same.

Both helpers act on the repository root. Run from a workspace package, they work at the root of its workspace
and say so (`keel-link: working at the repository root ../..`). What was replaced is recorded in the root's
`.keel/link-state.json` before anything changes.

`keel-link` while a link stands adds the named packages to it, and one `keel-unlink` undoes all of it:

- An entry the link lists already is left as it is, so naming a linked package again changes nothing
  (`keel-link: already linked, nothing to add`). An entry an install has added since, in another workspace
  package say, is linked.
- A link to another keel checkout is refused (`already_linked`): add packages from the checkout the link
  points at, or run `keel-unlink`, then `keel-link` with all the packages from the other one. A checkout named by
  another path, through a symbolic link say, is the same checkout. The entries and the state name a checkout by
  its real path, every symbolic link resolved.
- A path that is no keel checkout is refused as `not_a_keel_checkout`, whether a link stands or not.
- A link state left in a workspace package is refused the same way: run `keel-unlink`, then `keel-link` with
  all the packages.

A link that stops half-way names the entry, the reason and the next step, and exits 2. The link state then lists
exactly what is on disk: the entries linked before, those linked so far, and the entry that failed if it was
already moved aside; a first link that changed nothing leaves no state. An add that stops leaves the earlier
link linked. When the failing entry was not touched, fixing the cause and running the same `keel-link` again
finishes the link; otherwise `keel-unlink` puts it back:

```text
$ keel-link ../keel result log
keel-link: cannot link apps/api/node_modules/@keel-kit/result: EACCES: permission denied, unlink '…'; fix that and run keel-link again to finish the link, or run keel-unlink to undo the partial link
$ keel-link ../keel base
keel-link: cannot link apps/api/node_modules/@keel-kit/base: EACCES: permission denied, unlink '…'; the earlier link stands; fix that and run keel-link again to add the rest, or run keel-unlink to undo all of it
```

`keel-unlink` puts back what was replaced and reports every entry the state lists: `restored <path>`,
`left <path>: as it was before the link` for one a link cut off mid-way (its process killed) never reached, and
`left <path>: replaced since the link` for one an install has replaced in the meantime, which stays as it is
while the copy moved aside for it is dropped. It also undoes a link state that an earlier link from inside a
workspace package left there.

When `keel-unlink` itself cannot load (its `yaml` is missing, say), it exits 2 and names the restore by hand
at the repository root: for each entry `.keel/link-state.json` lists, delete the symbolic link at its `path`,
then move the folder at its `stash` (under `node_modules/.keel-link/`) back to `path` for a `moved` entry, or
recreate the link to its `target` for a `symlink` entry; or reinstall instead. Then delete
`.keel/link-state.json`.

## Trying packages before a release

An application can adopt keel packages that are not on the public registry yet by installing them from a
registry on its own machine. A tarball installed by path needs a `file:` spec, which `no-local-links` rejects;
a package installed from a registry passes every check as it is. These steps ran twice against one registry
with Verdaccio 7.2.0, Changesets 3.1.0, pnpm 11.28.2 and npm 11.19.1, and each trial ended with `keel-check:
clean` on its own build.

Every trial publishes versions nothing on the machine has seen before. pnpm caches a version's metadata by the
registry's address and keeps its files in its store, so a new build published under a version pnpm knows
installs the old files: the install reports the packages as reused, the lockfile keeps the old integrity hash,
and the application runs old code. A registry also refuses to publish over a version it holds. A Changesets
snapshot gives every package a pending changeset names a version of its own, such as
`0.0.0-trial-20260101120000`.

Once, set up the registry:

1. In an empty folder `<registry>`, write `config.yaml`. The registry listens on the loopback address only,
   serves keel's scope, fetches nothing from another registry and takes publishes from a signed-in user:

   ```yaml
   storage: ./storage
   listen: 127.0.0.1:4873
   auth:
     htpasswd:
       file: ./htpasswd
   packages:
     "@keel-kit/*":
       access: $all
       publish: $authenticated
   ```

   Start it there and leave it running: `pnpm dlx verdaccio@7.2.0 --config ./config.yaml`.

2. In `<registry>`, from a second terminal, add a user and keep its token in `<registry>/publish.npmrc`, out of
   your own npm configuration. Any name and password do; they exist only in this registry. Unlike
   `npm adduser`, this needs no interactive terminal, so a script or an agent can run it:

   ```sh
   curl -s -X PUT -H 'content-type: application/json' \
     --data '{"name":"trial","password":"trial"}' \
     http://127.0.0.1:4873/-/user/org.couchdb.user:trial \
     | node -e 'process.stdin.on("data", (d) => console.log(`//127.0.0.1:4873/:_authToken=${JSON.parse(d).token}`))' \
     > ./publish.npmrc
   ```

3. In the application, send keel's scope to that registry with one line in `.npmrc`, and add `.npmrc` to
   `.gitignore`:

   ```ini
   @keel-kit:registry=http://127.0.0.1:4873/
   ```

   Copy `packages/dev-config/pnpm-settings.yaml` from the keel checkout into `pnpm-workspace.yaml`, and write
   `.keel/adoption.json` with each keel package the application installs as `adopted`.

For each trial:

4. Copy the keel checkout, uncommitted changes included, to a scratch folder `<copy>`, and version, build and
   pack there. `changeset version` rewrites the manifests, deletes the changesets and writes changelogs, so it
   runs in the copy and the checkout never changes. A package gets a new version only when a pending changeset
   names it: add one for each package you changed, as every change to keel needs anyway. `pnpm exec changeset`
   asks for it in a terminal; without one, write the file by hand: `.changeset/<any-name>.md` holding `---`,
   a line `"@keel-kit/<package>": patch` for each package, `---`, and a sentence that describes the change.
   `<tarballs>` must be an absolute path to a new, empty folder: the pack command runs inside each package
   folder, so a relative path writes a folder into every package.

   ```sh
   rsync -a --delete --exclude node_modules --exclude dist --exclude .git <keel-checkout>/ <copy>/
   cd <copy>
   pnpm install --frozen-lockfile
   pnpm exec changeset version --snapshot trial
   pnpm build
   pnpm -r --filter './packages/*' exec pnpm pack --pack-destination <tarballs>
   ```

   The tarball names carry the new `<version>`.

5. In `<registry>`, publish every tarball. npm asks for a dist-tag for a prerelease version:

   ```sh
   for f in <tarballs>/*.tgz; do
     npm publish "$f" --tag trial --registry http://127.0.0.1:4873/ --userconfig ./publish.npmrc
   done
   ```

6. In the application, install every keel package it uses at the new version, and run the check:

   ```sh
   pnpm add -D @keel-kit/consumer-check@<version> @keel-kit/dev-config@<version> @keel-kit/result@<version> zod
   pnpm exec keel-check
   ```

   Always name the version. The registry's `latest` tag stays on the first version it received, so an
   install without a version brings back the first trial. With the template in place, pnpm saves exact
   versions by itself. The packed manifests write a dependency
   on another keel package as `^<version>` of the same snapshot, which an earlier snapshot does not satisfy, so
   every keel package moves to the new version together.

What the runs showed:

- `exact-pins`, `adoption-file` and the other checks accept a snapshot version as they accept any exact
  version. On the second trial the lockfile's integrity hash for each package matched the registry's for the
  new version, no entry of the first remained, and the changed code ran.
- The registry line is the only setting to add, and no check reads `.npmrc`. It sends every install of the
  scope to this machine, which CI cannot reach, so it stays out of commits and comes out once the packages are
  released.
- pnpm's release-age delay refuses a package published moments before (`ERR_PNPM_NO_MATURE_MATCHING_VERSION`).
  The template exempts `@keel-kit/*`. To wait for every package, set `minimumReleaseAgeExclude: []` and keep `minimumReleaseAge: 1440`. If a version is too new, wait for it to mature and retry installation. After installation, `keel-check` compares the workspace policy with the installed template. It does not check publication times.
- `pnpm-lock.yaml` records each package's integrity hash, not the registry's address, and no check objects to
  it. Once keel releases, remove the registry line and install the released versions, which writes their
  lockfile entries anew.
- Stop the registry with Ctrl-C. `<registry>` keeps its user and what was published, so later trials can
  reuse it; delete it when you are done.

## Seams

The repository root only. Nothing is injected, so there is no `./testing` subpath.

## Testing

- `test/consumer.test.ts`: a clean pnpm repository and a clean npm repository pass; for every check, a pnpm and
  an npm repository, each the clean one with one change, give exactly the findings expected (the npm case of
  `pnpm-settings` gives none). The clean repositories name the pinned image as a service key, a password, a URL
  host and a `host:port` command argument too. Also: a missing adoption file, an image that matches nothing,
  appears bare or carries only a tag in an `ARG` default or a `container:`, a
  missing merge-queue gate, extra scopes from `.keel/check.json`, partial Docker tags and stage names, aliases
  and resolutions paths, each pnpm-settings rule against an invented template installed in the fixture, and the
  failures for a missing root manifest, an invalid configuration, a YAML alias bomb, files that exist but
  cannot be read and folders that exist but cannot be listed. Also: local links in a pnpm lockfile's
  `overrides`, `snapshots` and `packages`; a declared but uninstalled dev-config named apart from a missing
  one; an unset `minimumReleaseAgeExclude` reported once; a step that uses an action named `k3s-publish` is not
  a call; a local spec's finding names the registry and, before a release, the local one. The repositories are small invented ones, written to a temp folder.
- `test/pnpm-settings.test.ts`: keel's own `pnpm-workspace.yaml` against the dev-config installed at keel's root.
- `test/link.test.ts`: link and unlink on a pnpm-style (symlink) and an npm-style (directory) install, with the
  `link-state` finding while linked; an unknown or uninstalled package changes nothing; an unlink with nothing
  linked is refused; a package named twice is linked once; an interrupted link is undone; a link stopped by a
  folder it may not write names the reason, the same keel-link again and keel-unlink, leaves a state that lists
  only what it linked, and is finished by running it again; a first link that changed nothing leaves no state;
  a link killed after writing its state, before any change or after the first, in both install styles: the
  state keelLink wrote is put back over the entries the kill left, and the unlink restores the changed ones and
  reports the others untouched; a replaced entry is left and its stash dropped. Adding to a standing link, in both install styles: the add and one unlink of all of it, and an
  add stopped by a folder it may not write, which leaves the earlier link linked and its state as it was; a
  linked package named again changes nothing while a new install of it is linked; another checkout is refused
  and the same checkout by another path is accepted, with entries and state naming its real path; a path that
  is no keel checkout is told so with and without a link standing; the repository root of a
  workspace package, the refusal to link or unlink there, and a link state left in a workspace package, found
  by the check and undone. The bins, run from source: `-h` and `--help` print usage and change nothing, an
  unknown flag or argument is refused in keel's own words, keel-link and keel-unlink run from a workspace
  package act at the root, keel-link run again says nothing is left to add, and keel-check exits 2 with its next step when the `@keel-kit/result` installed
  beside it is a link that cannot load, naming that link also when run from a workspace package with the
  root as argument. In an npm-style install, keel-link of `result` to a checkout that is not built leaves
  every `--help` working and keel-unlink restoring it with exit 0; when keel-unlink itself cannot load, its
  message names the restore by hand instead of keel-unlink.
- `test/versions.test.ts`: the version ranges `engines` uses.

## Lessons

- A digest check that compares the copies of a pin passes when every copy is empty. An image pattern that
  matches nothing in a listed file fails.
- A deploy that does not re-test is safe only when the merged tree is the tested tree: a merge queue that lands
  exactly what it tested. A job behind an `if:` upstream of the deploy can skip it while the run stays green.
- A dependency on a sibling folder (`file:../`) works on one machine and nowhere else. Local iteration keeps its
  state in a gitignored file, and CI rejects the file. A package not released yet comes from a registry on the
  same machine instead, so no check needs an exception.
- Every unreleased build carries the same version, and a package manager that has seen a version once serves
  it from its cache and store: a new build under an old version installs old code while the check passes.
  Each local trial publishes a snapshot version of its own.
- A link state that lists entries a failed link never reached describes something that is not on disk. After a
  failure the state is written again with exactly what was changed, so an add that stops leaves the earlier link
  and its record intact.
- A Dockerfile often names its Node image once in an `ARG` and uses it in several `FROM` lines; the version is
  read after substitution.
- An image name is also an ordinary word: the service is called `postgres`, so is its user and its URL scheme.
  So is its host: `postgres:5432` reads like a tagged image. A digested name is an image anywhere; a tagged
  or bare name only where only an image can stand.
- A setting template copied into every repository drifts unless each repository compares itself with the
  template it installs, not with a copy of it.
- A checker that loads its runtime from the repository it judges fails on exactly the links it is meant to
  report. The bins load their body behind an entry that needs nothing but Node, so a failure to load is exit 2
  with its next step, never a stack trace that CI reads as findings.
- An undo command that loads what its command replaces cannot undo it. keel-unlink, the usage text and the
  argument rules load nothing a link can replace.
- An override or a link removed from the manifests stays in the lockfile until the next install, and a frozen
  install uses it: the lockfile is checked in every section that can hold one.
- A file that exists but cannot be read, or a folder that cannot be listed, is not a missing one: treating it as absent passes a repository the
  check never read.
