---
"@keel-kit/consumer-check": minor
---

First release: `keel-check`, the check every repository that consumes keel runs (no local links, exact pins,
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
