# @keel-kit/guards

## 0.1.0

### Minor Changes

- f94b114: Add `./tarball` with `readTarball(source, o?)`: the regular files of a gzipped tarball, given as a path or as
  its bytes, read in memory with no program run and nothing unpacked to disk. It reads through `@keel-kit/base`'s
  `./tar`, now a peer of guards (errors' codes are read with base's `errorCode` too), so it handles ustar prefixes, pax paths and GNU long
  names, and fails `unreadable` for input that is not gzip, not a whole archive or one that base's reader refuses.
  It resolves to its Result, and `scanTarball`, which reads through it, now returns a promise.
- 0279e78: First release of guards, the one source-scanning engine: rules over a whole tree or in-memory files,
  shrink-only ledgers with closed reasons and checked due dates, a file floor and a planted offender per rule, the
  NUL-byte rule (also for source files that count as binary), the leak rule with tarball and commit-message
  scans and withheld paths and lines, the timing rules, owner rules and a scope-aware ambient-read rule, the
  snapshot gate that CI never updates and that returns unreadable and unwritable snapshots as failures, the
  `keel-guard` command with `--help`, and the `keel-leak-scan` command.
  
  The leak rule lives once, in a folder with no dependencies that Node runs from source; the engine, `./leak` and
  both commands build on it. `keel-leak-scan` scans a git repository's tracked files (or a commit's tree with
  `--rev`), the messages of a range or of the commits on no remote, and a pull request's title, body and branch
  from the GitHub Actions event; it takes `--terms-optional`, `--min-terms` over every class and `--min-files`, and
  exits 0 clean, 1 on a hit, 2 when misconfigured. A range is two revisions joined by `..` or `...`; anything else
  is a usage error. An unusable terms value prints its kind and what is wrong, with a line number or a count where
  one applies, and a missing `--root`, a directory outside any git repository and an unknown revision each print
  their own line naming the flag, never its value or git's output. Its compiled folder imports nothing outside
  itself, so another repository can run it from the published tarball before installing.
  
  Rules may be scoped by path (`Rule.paths`); the timing rules read test files only by default
  (`TIMING_TEST_PATHS`) and also catch a timer that calls a test's `done` callback and `waitForTimeout(N)`. The
  credential class covers GitHub, GitLab, npm, AWS, Slack, Stripe live, Google, Anthropic and OpenAI token shapes,
  and a `leak-ok` comment never silences a credential or a private key. `loadLeakTerms` merges its sources,
  treats a missing untracked file as not given, reports a missing or malformed end line as `end_line` and a
  malformed term line with its line number before a count mismatch, and takes `minTerms` beside `minBrandTerms`;
  its failure kinds are the command's. `scanCommitMessages` also reads the commits on no remote, and git never
  sees the terms variable.
  `snapshotFlags` treats any `CI` value but empty, `0` or `false` as CI. `keel-guard` prints why the config failed
  to load, names a missing `--tarballs` directory, and gives the line of a parse failure.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.

### Patch Changes

- cda4090: The leak scan no longer reads words into the positions of a source map. Paths, names and embedded sources are still scanned.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/result@0.1.0
