# @keel-kit/guards

## Purpose

The one source-scanning engine. A rule finds hits in a file; the engine runs rules over a whole tree
(`runGuard`) or over in-memory files (`scanSources`, for editor and agent hooks), holds the hits to a
shrink-only ledger with a closed reason set per rule, and refuses to pass vacuously: a scan must see a minimum
number of files, and every rule must catch a planted offender on every run. Built-in rules cover NUL bytes,
brand and vocabulary leaks, fixed sleeps and wall-clock bounds in tests, ambient reads of time, randomness,
timers, fetch and the environment, and copies of facts that have one owner. `./snapshot` is the snapshot gate
that CI never updates.

## Install

```sh
pnpm add -D @keel-kit/guards @keel-kit/base @keel-kit/result zod
```

A tooling package: install it as a dev dependency only. Pin exact versions in applications. Available once
keel's packages are published. Node 22.18 or newer on 22.x, or 24.11 or newer (Babel 8's range).

The `keel-guard` bin imports `guard.config.ts` as an ES module through Node's type stripping, so the package
that holds the config needs `"type": "module"` in its `package.json`. Without it, Node reads every `.ts` file
as CommonJS, so name the config `guard.config.mts` and pass `--config guard.config.mts`, and also give every
local TypeScript module the config imports the `.mts` extension, such as `./timing.ledger.mts` for the ledger
in the example below.

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/guards` | node | the engine, `parseSource`, `blankComments`, `nulByteRule` |
| `@keel-kit/guards/leak` | node | terms, `leakRule`, tarball and commit-message scans |
| `@keel-kit/guards/timing` | node | `fixedSleepRule`, `wallClockBoundRule`, `TIMING_REASONS` |
| `@keel-kit/guards/owners` | node | `ownerRule`, `ambientRule` |
| `@keel-kit/guards/snapshot` | node | `compareSnapshot`, `snapshotFlags` |
| `@keel-kit/guards/tarball` | node | `readTarball`: the regular files of a packed `.tgz`, read in memory |
| `@keel-kit/guards/testing` | node | `guardFixtures`, `expectCaught` |
| `keel-guard` (bin) | node | runs `guard.config.ts` |
| `keel-leak-scan` (bin) | node | the leak scan of a git repository, with no dependencies |

## API

```ts
interface SourceFile { readonly path: string; readonly text: string }      // repo-relative, '/'
interface Hit { readonly line: number; readonly snippet: string;
  readonly withholdPath?: boolean;   // the path matched a leak term: the file's findings show path#N
  readonly withholdLine?: boolean }  // the line matched a leak term: other findings on it show no snippet
interface Finding extends Hit { readonly rule: string; readonly path: string }
interface Rule {
  readonly id: string;
  readonly extensions: readonly string[];       // endings such as ".ts" or ".d.ts"; "*" reads every text file
  readonly reasons?: readonly string[];         // the closed ledger reasons; none = no ledger rows allowed
  readonly hint?: string;                       // what to do instead, shown on a new hit
  readonly paths?: readonly string[];           // globs; when given, the rule reads only matching paths
  scan(file: SourceFile): readonly Hit[];
  scanBinary?(path: string, bytes: Uint8Array): readonly Hit[];  // raw bytes of binary files
}
interface LedgerRow { path; rule; count; reason; issue?; due? }  // due: ISO date
interface GuardConfig {
  root: string;                                // absolute for runGuard; the bin resolves it against the config's folder
  include: readonly string[]; exclude?: readonly string[];  // globs; dotfiles match like other files
  files: "git" | "glob";                       // git: tracked + untracked, not ignored; glob: the file system
  rules: readonly Rule[];                      // nulByteRule is always added
  ledger?: readonly LedgerRow[]; minFiles: number;
  plants: Readonly<Record<string, SourceFile>>; // one offender per rule id; nulByteRule brings its own
  binaryExtensions?: readonly string[]; today?: string;
}
interface GuardReport { scanned: number; findings: readonly Finding[]; violations: readonly string[]; transient: boolean }
function runGuard(config: GuardConfig): GuardReport;
function scanSources(o: { files: ReadonlyMap<string, string>; rules; ledger?; changed?: readonly string[]; today?: string }): GuardReport;
function blankComments(text: string, extension: string, path?: string): string;  // comments become spaces; positions kept;
                                                                                 // a parse failure names `path`
const GuardFailures: Failures<{ parse: { path; line }; unreadable: { path } }>;
function parseSource(file: SourceFile): Result<BabelFile, GuardFailure>;
const nulByteRule: Rule; const NUL_BYTE_RULE_ID = "nul-byte";
function isBinary(bytes: Uint8Array): boolean;  // invalid UTF-8, or > 16 NULs that are also > 1 percent
// For rule packs that read the syntax tree:
type BabelFile; function walk(node, visit): void; function childNodes(node): Node[]; function isNode(value): value is Node;
function lineOfNode(node): number; function extensionOf(path): string; const SCRIPT_EXTENSION_LIST: readonly string[];

// ./leak
function loadLeakTerms(from: { env?; file?; vocabularyFile? }, o: { required; minBrandTerms; minTerms? }): Result<LeakTerms, LeakTermFailure>;
                                                // the sources are merged; a `file` that does not exist counts as not given;
                                                // minBrandTerms counts brand terms, minTerms the terms of every class
function leakRule(terms: LeakTerms, o?: { minTermLength?: number; exempt?: readonly string[] }): LeakRule;
function leakPlant(): SourceFile;
function scanTarball(tgz: string, terms, o?: { exempt? }): Promise<GuardReport>;
function scanCommitMessages(root: string, range: string | { sinceRemotes: string }, terms, o?: { exempt?; env? }): GuardReport;
                                                // git never sees the terms variable
const LEAK_TERM_FAILURE_KINDS: readonly LeakTermFailureKind[];  // the kinds of LeakTermFailures
const LEAK_TERMS_ENV = "KEEL_LEAK_TERMS"; const LEAK_RULE_ID = "leak";
type LeakTerms = { brand; vocabulary; token }; type LeakRule = Rule & { terms; exempt }; type TermSource;

// ./timing
const TIMING_REASONS = ["behaviour-under-test", "fixture-latency", "poll-interval"] as const;  // type TimingReason
const TIMING_TEST_PATHS: readonly string[];   // "**/test/**", "**/tests/**", "**/__tests__/**", "**/*.test.*", "**/*.spec.*"
const fixedSleepRule: Rule; const wallClockBoundRule: Rule;  // paths: TIMING_TEST_PATHS

// ./owners
function ownerRule(o: { id; pattern /* g flag */; scope; allow; owner; hint; issue?; extensions?; reasons? }): Rule;
function ambientRule(o: { allow: readonly string[]; reasons?: readonly string[] }): Rule;  // id AMBIENT_RULE_ID = "ambient"

// ./snapshot
function compareSnapshot(o: { path; actual; update: boolean; ci: boolean }): Result<{ written: boolean }, SnapshotFailure>;
// kinds: drift { path; diff }, missing { path }, update_in_ci { path }, unreadable { path; reason }, unwritable { path; reason }
function snapshotFlags(env): SnapshotFlags;  // { update; ci }: KEEL_SNAPSHOT_UPDATE=1 updates;
                                             // CI set to anything but empty, 0 or false refuses updates
const SNAPSHOT_UPDATE_ENV = "KEEL_SNAPSHOT_UPDATE";

// ./tarball
interface TarEntry { readonly path: string; readonly bytes: Uint8Array }  // path normalised by base's readTar ("package/...")
function readTarball(source: string | Uint8Array, o?: { label?: string }): Promise<Result<readonly TarEntry[], GuardFailure>>;
                                             // a path or the bytes of a gzipped tarball, read through @keel-kit/base/tar;
                                             // regular files only, in archive order (ustar prefixes, pax paths, GNU long
                                             // names); nothing touches disk; not gzip, not a whole archive or one readTar
                                             // refuses (a path or link leaving it): unreadable { path: label }

// ./testing
const guardFixtures: Record<BuiltInRuleId, { offender: SourceFile; clean: SourceFile }>;
function expectCaught(rule: Rule, plant: SourceFile): readonly Hit[];  // InvariantError when missed
```

A report passes when `violations` is empty and `transient` is false. `transient` means the scan itself failed
(a file could not be read or parsed): block, and never store it as a verdict. A ledger `due` (and `today`) must
be a calendar date written `YYYY-MM-DD`; any other value is a violation, so a malformed date never keeps a row
alive.

`git` mode lists files with `git ls-files -co --exclude-standard`; `glob` mode walks the file system and lists
symbolic links without following them. In both modes a symbolic link is scanned as its target path, by the rules
that read every file (`"*"`), such as the leak rule.

A whole-tree guard, as a test or through the bin. Developers keep the terms in an untracked `.leak-terms`
file next to the config; CI has no such file and passes the same envelope, base64-encoded, in
`KEEL_LEAK_TERMS`:

```ts
// guard.config.ts (the package.json beside it has "type": "module")
import { fileURLToPath } from "node:url";
import type { GuardConfig } from "@keel-kit/guards";
import { LEAK_TERMS_ENV, leakPlant, leakRule, loadLeakTerms } from "@keel-kit/guards/leak";
import { guardFixtures } from "@keel-kit/guards/testing";
import { fixedSleepRule, wallClockBoundRule } from "@keel-kit/guards/timing";
import { TIMING_LEDGER } from "./timing.ledger.ts";

// Built from the config's own folder, so the bin finds the file from any working directory.
const termsFile = fileURLToPath(new URL(".leak-terms", import.meta.url));
const terms = loadLeakTerms(
  { env: process.env[LEAK_TERMS_ENV], file: termsFile },
  { required: true, minBrandTerms: 1 },
);
if (!terms.ok) throw new Error(`leak terms unusable: ${terms.error.kind}`);

export default {
  root: ".",
  include: ["**/*"],
  exclude: ["**/fixtures/**", ".leak-terms"],
  files: "git",
  rules: [
    leakRule(terms.value, { exempt: ["@scope", "Publisher", "https://example.com/repo"] }),
    fixedSleepRule,
    wallClockBoundRule,
  ],
  ledger: TIMING_LEDGER,
  minFiles: 100,
  plants: {
    leak: leakPlant(),
    "fixed-sleep": guardFixtures["fixed-sleep"].offender,
    "wall-clock-bound": guardFixtures["wall-clock-bound"].offender,
  },
} satisfies GuardConfig;
```

```sh
# .leak-terms: untracked, listed in .gitignore (git mode skips ignored files; the exclude above covers glob mode)
keel-leak-terms/1
b quuxcorp
v zorblax
end 2

# the value to store as a CI secret, exposed to the guard's step as KEEL_LEAK_TERMS
base64 < .leak-terms | tr -d '\n'
```

`keel-guard [--config guard.config.ts] [--tarballs <dir>] [--commits <range>]` runs it, scans every `.tgz` in a
directory and the commit messages of a range with the configured leak rule, and exits 0 clean, 1 on
violations, 2 when misconfigured or transient. A relative `root` is resolved against the config file's folder.
It passes the system date as `today`. When the config fails to load, it prints the error's name, the first line
of its message and its code, so the `leak terms unusable: absent` thrown above reaches the user; when Node read
the config, or a local module it imports, as CommonJS, it adds the `"type": "module"` hint. It also says when the `--tarballs` directory
cannot be read, apart from one that holds no `.tgz`. A file that does not parse is reported as
`scan failed: parse <path>:<line>`. `keel-guard --help` prints the usage and exits 0.

The terms envelope is `keel-leak-terms/1`, then one term per line as `b <brand>` (case-insensitive substring,
never exempt), `v <vocabulary>` (token prefix after normalisation) or `t <token>` (whole token, the only class
allowed under 4 characters), then `end <n>`, where n counts the non-blank lines between the header and `end`. The
envelope has no comment lines. A missing or malformed end line is `end_line`, which also catches a list cut
short. A malformed term line is reported (`bad_line` or `short_term`, with its line number) before a count
mismatch; line numbers count every line of the decoded text, the header as line 1. `KEEL_LEAK_TERMS` holds the
envelope as one base64 line; the untracked `file` holds it as plain text; a committed `vocabularyFile` holds `v`
and `t` lines only, and may have `#` comment lines.

The three sources are merged, not alternatives. The `file` is optional: when nothing is at its path it counts
as not given, so the config above works with the file and no variable on a laptop, and with the variable and no
file in CI. A source that is there but cannot be read or is malformed fails closed, even when terms are
optional, and a missing `vocabularyFile` fails `unreadable`. With neither the variable nor the file, the load
fails `absent` when `required`. Relative paths are read from the current directory, so build them from
`import.meta.url` as above. Failure kinds are snake_case: `absent`, `unreadable`, `not_base64`, `not_utf8`,
`header`, `end_line`, `count`, `bad_line`, `short_term`, `below_minimum`, `self_check`. Each failure's
`message` says what is wrong and names a source, a line number or a count, never a term. `below_minimum` says what it
`counted`: `brand` for `minBrandTerms`, `terms` for `minTerms`; both apply only when a source is there.

A line with a comment `// leak-ok: <reason>` (also `#`, `/*` or `<!--`) is exempt from the vocabulary, token,
home-path and email classes. Brand terms, private keys and credentials are never exempt: no comment makes a
pasted secret safe to publish. The opener must sit outside every string, template and regex literal on the
line, `#` counts only at the start of a line or after a space, and `//` after a colon is a URL: the words in a
string, or a comment opener inside one, exempt nothing. Vocabulary matching splits camelCase and acronyms, so
`APIWord` reads as `api word`. The leak rule allows no ledger rows: fix each hit, or `exclude` a file that may
hold one.

The generic classes run with or without terms: home paths (`/Users/<name>`, `/home/<name>`,
`C:\Users\<name>`, with placeholders such as `<name>`, `$HOME` and `runner` allowed), emails (the reserved
example domains, the no-reply commit domain and `git@` remotes allowed), private keys (a `-----BEGIN ... PRIVATE
KEY-----` line) and credentials. The credential class is a list of well-known token shapes, each a fixed prefix
with a fixed or minimum length, anchored so it is not part of a longer word (a hyphen beside a token counts as
a boundary, as in `token-<value>`, except after a shape whose own characters include hyphens):

| Shape | Covers |
|---|---|
| `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` + 36 | GitHub classic, OAuth, app and refresh tokens |
| `github_pat_` + 60 or more | GitHub fine-grained tokens |
| `glpat-` + 20 or more | GitLab personal access tokens |
| `npm_` + 36 | npm access tokens |
| `AKIA` or `ASIA` + 16 | AWS access key ids |
| `xoxa-`, `xoxb-`, `xoxp-`, `xoxr-` + 10 or more | Slack tokens |
| `sk_live_`, `rk_live_` + 24 or more | Stripe live secret and restricted keys |
| `AIza` + 35 | Google API keys |
| `sk-ant-<kind><nn>-` + 80 or more | Anthropic API and admin keys |
| `sk-proj-`, `sk-svcacct-`, `sk-admin-` + 40 or more | OpenAI project, service-account and admin keys |

It is not a secret scanner: a false hit blocks a push, so it holds only shapes precise enough to never match
ordinary text. Test-mode keys, JWTs, bare `sk-` keys, passwords and connection strings are not detected. Cover
another shape with your own `Rule` and plant, or run a dedicated secret scanner beside the guard.

A leak hit names its class, never the matched text. Any other rule's finding on a line the leak rule hit shows
`(line withheld)` instead of its snippet. A path that itself matches prints as `path#N`, where N is its line in
`git ls-files -co --exclude-standard` (git mode) or its position among the sorted files scanned, after include
and exclude (glob mode and in-memory scans); a file that cannot be read is still checked by path.

`keel-guard --version` and `keel-leak-scan --version` print the installed guards package version. A standalone copy of the scanner folder has no package manifest. Help and scans still work there.

## The leak scan command

`keel-leak-scan` scans a git repository with the leak rule and needs nothing but Node: it is the compiled form of
`src/leak-scan/`, a folder that imports only `node:` built-ins and its own files. The matcher, the terms envelope
and its failure kinds, the binary test and every git read live there, and the rest of the package builds on them,
so the command and `keel-guard` give the same verdicts and the same failure kinds.

```sh
keel-leak-scan [--root <dir>] [--rev <commit>] [--range <a..b> | --since-remotes <commit>]
               [--terms-optional] [--min-terms <n>] [--min-files <n>] [--help]
```

- It scans the tracked files of the working tree (`git ls-files`), or of a commit's tree with `--rev`, their
  paths included; untracked files are not scanned.
- `--range` adds the messages of a revision range, written as two revisions joined by `..` or `...`; a single
  revision, an empty end or a third set of dots is a usage error. `--since-remotes` adds the messages of the
  commits reachable from a revision and on no remote, as a pre-push hook needs for a new branch.
- `KEEL_LEAK_TERMS` carries the terms as one base64 line. Without it the scan fails, unless `--terms-optional`
  lets it run the generic classes only (pull requests from forks, which receive no secrets). `--min-terms`
  (default 1) counts the terms of every class; `--min-files` (default 1) is the file floor.
- In GitHub Actions, `GITHUB_EVENT_NAME` and `GITHUB_EVENT_PATH` add a pull request's commit range, title, body
  and head branch, or a merge group's range. `--range` or `--since-remotes` wins over the event's range.
- Every run first checks each term and each class against an in-memory plant, and a NUL byte in a text file is
  its own class, `nul`.
- Each finding prints as `<location>:<line> <class>`, never the matched text; a path that matches prints as
  `path#N`, its position in `git ls-files`. An unusable terms value prints as
  `KEEL_LEAK_TERMS unusable: <kind>: <what is wrong>`, with the kinds of `loadLeakTerms` and a line number or
  count where one applies, never a term.
- A `--root` that names no directory, a directory outside any git repository, and a revision the repository does
  not have (for `--rev`, `--range`, `--since-remotes` or the event's range) each print their own line naming the
  flag, never its value or git's own output.
- Exit codes: 0 clean, 1 a hit, 2 misconfigured or the scan itself failed.

To scan before any install, run the folder with plain `node`. In this package's own repository that is
`node packages/guards/src/leak-scan/main.ts`, because Node strips the types. Node does not strip types under
`node_modules`, so another repository runs the compiled folder from the package's tarball instead, once the
package is published (before a release, add `--registry` with the address of a local registry that holds it):

```sh
npm pack @keel-kit/guards@<version> && tar -xzf keel-kit-guards-<version>.tgz
node package/dist/leak-scan/main.js --terms-optional
```

## Seams

- The terms sources, merged: the environment value, an optional untracked file, and a committed vocabulary file.
  The package holds no term.
- The file source: `git ls-files` or a walk of the file system (skipping `.git` and `node_modules`).
- The rules, ledgers, plants and `today` from the consumer's config.
- `compareSnapshot` takes `update` and `ci` as values; `snapshotFlags(env)` reads them from the environment the
  caller passes.

## Testing

`./testing` holds an offender and a clean file per built-in rule (`guardFixtures`) and `expectCaught`, which a
custom rule's own tests use the same way. The package's contract test runs every built-in rule against its pair.
The unit tests cover the ledger (new hit, stale row, zero row, duplicate, unknown rule, foreign reason,
unledgerable rule, past due, malformed dates), the anti-vacuity checks, withheld lines and paths, NUL bytes in
binary-classed source, symlinks, exclude and dotfile globs, a stray NUL next to a brand word giving two findings, a
parse failure reporting `transient`, withheld paths, the leak loader's fail-closed kinds, merged sources and
classes, each credential shape, the tarball reader on base's fixtures (ustar prefixes, pax and GNU long names, regular files only, a path leaving the archive,
unreadable input), tarball and commit-message scans, the leak scan command end to end on a fixture
repository (working tree, `--rev`, ranges, commits on no remote, pull-request and merge-group events, optional
terms, and a failure line of its own for a malformed list, a missing root, a non-repository and an unknown
revision), one failure vocabulary across both entries, the timing and owner rules and their path
scope, the snapshot gate, and the bin's load-failure messages. Two tests prove that the leak folder needs no
dependency: one walks its import graph and fails on anything but `node:` built-ins and its own files, and one
copies the folder alone into an empty directory and runs a real scan there. All terms and token-shaped data in the tests are
invented and assembled at run time.

## Lessons

- A guard that matched nothing passes everything. Every run checks a file floor and a planted offender per rule,
  in memory, before it trusts a clean result.
- A NUL byte makes grep and ripgrep treat a text file as binary and skip it without a word. Never call a file
  binary because of a NUL in its first bytes: binary is invalid UTF-8, or many NULs that are also a real share of
  the file. A stray NUL is its own finding, and the rest of the file is still scanned. A source or text file
  that is binary by that measure still has every NUL reported.
- A leak scan that needs an install cannot run before one, and two copies of the rule drift. The rule lives once,
  in a folder with no dependencies, and everything else builds on it.
- Brand terms are searched in the raw bytes of binary files too, and in packed tarballs and commit messages: a
  published name cannot be taken back.
- Terms come from outside the repository, and a guard without them fails closed. A malformed value fails even
  when terms are optional. Findings never print the matched text, nor the line it is on, nor the path of a
  file whose path matched, even when that file cannot be read.
- Exemptions are not a list of folders written into the guard. The only exempt strings are the publisher fields,
  passed in.
- A ledger only shrinks: more hits than a row allows fails, and so does a row above the tree's count, so every
  fix lowers its row in the same change. Reasons are a closed set per rule; a rule without reasons allows no rows.
- Timing scans read the syntax tree: a delay sits lines below its `new Promise`, and a helper hides it behind a
  name. A sleep helper counts at each call site with the call's delay. `fixedSleepRule` counts `setTimeout`
  resolving an enclosing `new Promise` or calling a test's `done` callback (a parameter of the function passed
  to `it`, `test` or a `before`/`after` hook), `setTimeout` from `timers/promises` (named or namespace import),
  `<x>.waitForTimeout(N)`, and a file-local helper whose whole body is one of these. A delay of 0 is a yield.
  `setInterval` and other timer callbacks are not counted.
- The timing rules guard tests, not production code: by default they read only `TIMING_TEST_PATHS`. Give a rule
  other `paths` to move it, for example `{ ...fixedSleepRule, paths: ["e2e/**"] }`; its plant must match them.
- Comments are blanked through the parser, which tells comments from strings, templates and regular expressions,
  so prose may name a pattern while code may not. Line numbers survive.
- A file that does not parse is a failed scan, never a clean one.
- An ambient read is found by scope, not by name: a parameter called `fetch` hides the global only inside its
  function, and `process` imported from `node:process` is still the process.
- Globs match dotfiles like other files, so `**/*` covers `.github` and `**/*.env` covers `a/.env`.
- Snapshot updates are explicit, and CI refuses them, so the run that finds a drift cannot accept it. CI
  services set `CI` to `true`, `1` or their own name, so any value but empty, `0` or `false` counts. A snapshot
  that cannot be read or written is its own failure, never `missing`.
