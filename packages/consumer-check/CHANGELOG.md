# @keel-kit/consumer-check

## 0.1.0

### Minor Changes

- f94b114: Export `checkActionPins(files, o?)` from the root: the rule behind the `action-pins` check (every remote action
  pinned by a full commit SHA, one SHA per action) over workflow files a caller has read, with the number of
  remote references it examined and an option that also asks for a version comment after each SHA. The
  `action-pins` check itself reports exactly as before.
- 0279e78: First release: `keel-check`, the check every repository that consumes keel runs (no local links, exact pins,
  pnpm settings held to the installed dev-config template, coherent Node, action and image pins, deploy
  preconditions, the adoption file and a leftover link), and `keel-link` and `keel-unlink` for iterating against
  a local keel checkout. `keel-link` while a link stands adds packages to it, and a link or add that stops
  half-way leaves a state that lists exactly what it changed, with the earlier link still linked; running it again
  finishes it when the failing entry was not touched. Links and state name the checkout by its real path. Every
  bin answers `-h` and `--help` and refuses arguments it does not understand. The README shows how to try packages
  before a release by publishing snapshot versions to a registry on the loopback address, with every check as it
  is, and the `no-local-links` finding for a local spec points there.
  
  A bin whose installed dependencies cannot load (a local link of `@keel-kit/result`, say) exits 2 with what to
  do instead of crashing, and names the local links it loads through from wherever it is run. `--help` and
  `keel-unlink` load nothing a link can replace, so `keel-unlink` undoes a link of `@keel-kit/result` to a
  checkout that is not built. `keel-link` and `keel-unlink` act on the repository root from any workspace package,
  `link-state` finds a state file in a workspace package too, and an interrupted link names its reason and
  `keel-unlink`, which reports entries a link cut off mid-way never reached as untouched. `no-local-links` reads a
  pnpm lockfile's `overrides`, `snapshots` and `packages`. A declared but uninstalled dev-config is told apart from a missing one,
  an unset `minimumReleaseAgeExclude` is reported once, and an unknown option is named in keel's own words.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.

### Patch Changes

- 5469af0: `no-local-links` no longer reports an importer's `workspace:` dependency that pnpm links to a member inside the
  repository, so a workspace that holds scoped packages of its own passes. A `workspace:` dependency linked to a
  folder outside the repository, and every other `link:`, `file:` or `portal:` entry, is still a finding.
- 22e283b: Explain version retention in Theme Studio with an optional save notice. Accept an explicit empty release age exclusion list while enforcing the installed delay. Refresh adoption and export guidance.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
  - @keel-kit/result@0.1.0
