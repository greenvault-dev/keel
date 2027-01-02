# @keel-kit/toolkit-check

## 0.1.0

### Minor Changes

- cda4090: Find packages by what they are for. Search answers a newcomer's words and returns nothing when Keel has no answer. The package index in llms.txt, the README, the plugin and the npm keywords comes from the package map.
- 0712e63: toolkit-check now runs keel's gate, `pnpm check`, and adds `--changed`: typecheck and test cover only the
  packages changed since the base ref and the packages that depend on them, while dedupe, lint, format, build and
  toolkit still run over the repository. A change outside the packages covers every package, except documents,
  pending changesets and root Markdown. `--step` runs single steps and `--base` names the ref, which
  check:toolkit then measures from too. Pull requests run the gate with `--changed`; the merge queue and `main`
  cover every package.
  
  A renamed file now counts as a change at both of its paths, for the gate's scope and for changeset-present: a
  file moved out of a package used to count only where it arrived.
- 5469af0: keel's gate, `pnpm check`, now ends with keel-guard and keel-check, the guards steps CI runs after it, in the
  same order. Both are repository-wide, so they run with `--changed` too, and `--step keel-guard` and
  `--step keel-check` run them alone. keel-guard needs no secret: without leak terms it runs the generic rules,
  as in CI.
- 5469af0: engines-floor follows a reusable workflow called by local path, one level, with the call's inputs: a Node input
  takes the call's value, a step that runs `pnpm run` over an input's lines runs the tests when one of those lines is
  a test command, and in a workflow with node-gate's floor contract the call's `floor-nodes` give one leg each. A
  reusable workflow from another repository is still not followed.
- f94b114: First release of toolkit-check, keel's own package checks, run as `pnpm check:toolkit` after the build. It owns
  the `keel` package.json field and the `keel-map.json` schema, and holds every package to layers and per-subpath
  platforms (with the neutral-root lint override), cycles, unique names, map dependencies and waves, the
  `./testing` shape and seam ownership, packed exports and files on the real tarballs, the API against the last
  published version, changesets, catalog and peer specs, engines floors, action pins, fixed groups, the source
  condition and the publisher fields. A check that examined nothing is a finding, and a package with no published
  baseline is reported as a note. It replaces the workspace script that checked exports, conditions, scope,
  publisher fields and fixed groups.
  
  The bin packs only when a selected check reads tarballs. A failed pack prints pnpm's own error, the checks that
  need no tarball still run and report, and the build is blamed only when a dist folder is missing. Pattern export
  targets are checked against the tarball, the map's `only` is held to the imports, engines-floor counts a Node
  version only when a step selects it for an enabled step that runs the tests, and an import that crosses into
  another platform's entry is one finding at that import. map-deps names the chain that reaches a limited
  dependency and reports at the import to change; fixed-groups reports each package out of step, leading with the
  fix; and one cause, such as an unreachable registry, a missing workflow folder or a floor no leg covers, is one
  finding.

### Patch Changes

- 65e10cf: Recognize declarations beside exported JavaScript entries when checking packed imports.
- 943a6d7: Rehearse the first release in a disposable checkout, verify the full install plan and accept intermediate half waves in the dependency graph.
- 398d667: Version commits pass the changeset and API checks. They consume the changesets and change only versions and changelogs.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [f94b114]
- Updated dependencies [0279e78]
- Updated dependencies [22e283b]
- Updated dependencies [cda4090]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [68a0f80]
  - @keel-kit/base@0.1.0
  - @keel-kit/consumer-check@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/guards@0.1.0
