# @keel-kit/dev-config

## 0.1.0

### Minor Changes

- 1296e7b: First release: the tsconfig presets (base, lib, node-app, app, neutral), the oxlint and oxlint-neutral presets, the Biome formatter preset, the Renovate preset, the pnpm supply-chain template and the npm scope setting.

### Patch Changes

- 5f98b55: `tsconfig/app.json` allows imports with a `.ts` extension. An app that reads workspace packages from their sources needs this. The README shows how to set up such an app.
- 0279e78: The package layout says where the source condition goes in `tsconfig.build.json`: a package that imports
  another workspace package switches it on there too, because the build program is type-checked before any
  `dist` exists.
- a221445: README: the package layout for a neutral root with Node subpaths. The oxlint preset no longer flags a
  leading underscore on a name, which marks it as intentionally unused.
- f94b114: README: a root `biome.json` that sets its own `files.includes` must repeat the preset's Markdown exclusion,
  because Biome replaces arrays from `extends` instead of merging them. Vitest loads a `globalSetup` file in its own
  `__vitest__` environment, so a source condition set only in `ssr.resolve.conditions` does not reach it.
- 5469af0: `renovate.json` reads the version of keel's reusable workflows from the tags of `@keel-kit/ci-workflows`, so
  Renovate can update a pinned call whose version comment is the full tag.
- 22e283b: Explain version retention in Theme Studio with an optional save notice. Accept an explicit empty release age exclusion list while enforcing the installed delay. Refresh adoption and export guidance.
- cda4090: Add npm keywords and describe the published package in the README.
- f38e2bf: Package manifests name the publisher and the repository; `keel.json` in dev-config owns both.
