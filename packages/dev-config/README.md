# @keel-kit/dev-config

## Purpose

The compiler, lint, format and update presets that every keel package and every project built on keel extends,
the pnpm supply-chain settings they copy, and the one npm scope setting that keel's tools read. Files only, no
code.

## Install

```sh
pnpm add -D @keel-kit/dev-config typescript
pnpm add -D oxlint oxlint-tsgolint @biomejs/biome   # for the lint and format presets
```

Pin exact versions in applications. Available once keel's packages are published.

## API

| Export | What it is |
|---|---|
| `./tsconfig/base.json` | Strict core: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`, `erasableSyntaxOnly`, `noImplicitReturns`; target and lib ES2024 |
| `./tsconfig/lib.json` | Published libraries: `nodenext`, declarations with maps, `isolatedDeclarations`, `rewriteRelativeImportExtensions` |
| `./tsconfig/node-app.json` | Node programs run by type stripping: `nodenext`, `allowImportingTsExtensions`, `noEmit` |
| `./tsconfig/app.json` | Bundled front ends: `preserve` with `bundler` resolution, `allowImportingTsExtensions`, `noEmit` (see [an app inside a workspace](#an-app-inside-a-workspace)) |
| `./tsconfig/neutral.json` | Platform-neutral code: lib ES2024 plus DOM, `types: []` |
| `./oxlint.json` | correctness as errors, suspicious as warnings, type-aware promise rules, `no-explicit-any`, no default exports outside `*.config.ts`, `^_` for intentionally unused names |
| `./oxlint-neutral.json` | `./oxlint.json` plus bans on Node modules and on the `process`, `document`, `window` and `Buffer` globals |
| `./biome.json` | Formatter only: 2 spaces, line width 100, double quotes, organised imports; Markdown is left as written |
| `./renovate.json` | Self-run Renovate: exact pins, caret peer ranges widened on a new major, actions pinned by commit SHA, a one-day release age, and the versions of keel's reusable workflows read from the `@keel-kit/ci-workflows@x.y.z` tags |
| `./pnpm-settings.yaml` | Supply-chain settings for `pnpm-workspace.yaml` |
| `./keel.json` | The publisher, set once: `scope` (`@keel-kit`), `author` and `repository`. Every package manifest repeats `author` and `repository`, with its own `directory` |

Extend them like this:

```jsonc
// tsconfig.json of a library
{ "extends": ["@keel-kit/dev-config/tsconfig/lib.json", "@keel-kit/dev-config/tsconfig/neutral.json"] }

// .oxlintrc.json
{ "extends": ["./node_modules/@keel-kit/dev-config/oxlint.json"] }

// biome.json
{ "extends": ["@keel-kit/dev-config/biome.json"] }
```

Copy the block of `pnpm-settings.yaml` into `pnpm-workspace.yaml`. You may extend `allowBuilds` and the template exclusion list. To apply the full delay to every package, set `minimumReleaseAgeExclude: []` and keep `minimumReleaseAge: 1440`. Wait for new versions to mature before installing them. Run `keel-check` after installation to verify the configured policy.

Run lint as `oxlint --deny-warnings` and the format check as `biome ci .`.

### Package layout: a neutral root with Node subpaths

A foundation or core package has a platform-neutral root and may add thin Node subpaths. Two tsconfig files
and one oxlint config give it that split:

```jsonc
// tsconfig.json: the typecheck over src and test; Node types for the tests and the Node subpaths
{
  "extends": ["@keel-kit/dev-config/tsconfig/lib.json"],
  "compilerOptions": {
    "customConditions": ["keel-source"],
    "lib": ["es2024", "dom"],
    "types": ["node"],
    "noEmit": true
  },
  "include": ["src", "test"]
}

// tsconfig.build.json: src to dist, neutral; each Node subpath file starts with
// /// <reference types="node" />
// A package that imports another workspace package adds "customConditions": ["keel-source"] here too:
// the build program is type-checked before any dist exists, and builds run in parallel.
{
  "extends": ["@keel-kit/dev-config/tsconfig/lib.json", "@keel-kit/dev-config/tsconfig/neutral.json"],
  "compilerOptions": { "rootDir": "src", "outDir": "dist" },
  "include": ["src"]
}

// .oxlintrc.json in the package: neutral by default, Node allowed in the Node subpaths and tests
{
  "extends": ["./node_modules/@keel-kit/dev-config/oxlint-neutral.json"],
  "overrides": [
    {
      "files": ["src/node.ts", "test/**", "*.config.ts"],
      "rules": {
        "import/no-nodejs-modules": "off",
        "no-restricted-globals": "off",
        "no-restricted-properties": "off"
      }
    }
  ]
}
```

Scripts: `"typecheck": "tsc -p tsconfig.json && tsc -p tsconfig.build.json --noEmit"`, `"build": "tsc -p
tsconfig.build.json"`. oxlint-neutral is what keeps the root free of Node; tsc cannot:

- `lib` and `types` apply to a whole program, not to a file. A Node subpath in the neutral build program
  fails without Node types, and the `/// <reference types="node" />` that fixes it makes `process` and
  `node:*` imports type-check in the root as well.
- The workspace `oxlint` run picks up the package's `.oxlintrc.json` for the files below it, in place of the
  root config. A `node:*` import or `process` in the root entry fails lint; the same lines in a file listed in
  the override pass. Override blocks take no `extends`, so the package extends the neutral preset and the
  override switches its three platform rules off.
- New files under `src` are neutral until they are added to the override.
- Declaration files keep a relative `.ts` import specifier (`import type ... from "./index.ts"`);
  TypeScript resolves it to the shipped `.d.ts`, so consumers type-check.

### An app inside a workspace

An app beside its packages reads their TypeScript sources, so a change in a package shows at once and nothing is built first. The source condition is needed in two places. Without it in `tsconfig.json` the types come from `dist`, and without it in Vite the code does.

```jsonc
// tsconfig.json
{
  "extends": ["@keel-kit/dev-config/tsconfig/app.json"],
  "compilerOptions": {
    "customConditions": ["keel-source"],
    "jsx": "react-jsx",
    "lib": ["es2024", "dom", "dom.iterable"],
    "types": ["vite/client", "node"]
  },
  "include": ["src", "vite.config.ts"]
}
```

```ts
// vite.config.ts
import { defineConfig } from "vite";

export default defineConfig({
  resolve: {
    // This option replaces Vite's own list, so the last three repeat it.
    conditions: ["keel-source", "browser", "module", "development|production"],
    dedupe: ["react", "react-dom"], // one React for the app and every package
  },
});
```

Import each package by its name, list it as `workspace:*`, and import your own files with their extension. Server code that Vite's config loads runs in Node, which takes the condition as a flag: `node --conditions=keel-source ./node_modules/vite/bin/vite.js --configLoader native`. An app that installs the packages from npm leaves the condition out.

## Seams

None. The presets name no project path and no export condition; projects add DOM lib, `jsx`, `paths` and
their own conditions locally.

## Testing

`test/presets.test.ts` compiles and lints fixtures: an enum fails under `erasableSyntaxOnly`; an extensionless
relative import fails under `node-app.json` and passes under `app.json`; `node:fs` and `document` fail under
`oxlint-neutral.json`; a floating promise behind a `keel-source` import is reported, which proves type-aware
lint is on. The comparison of a workspace with `pnpm-settings.yaml` is owned by consumer-check; its test
holds keel's own `pnpm-workspace.yaml` to the template.

## Lessons

- oxlint's JSON `extends` takes a path, not a package specifier: extend
  `./node_modules/@keel-kit/dev-config/oxlint.json`. Ignore patterns in a preset are rooted at the preset, so
  they belong in your own root config or `.gitignore`; without a `.gitignore` listing `node_modules`, oxlint
  lints dependencies.
- Biome extends the preset by package specifier. The preset carries `"root": false`, or Biome reports a nested
  root configuration. Inside a workspace, Biome also applies the preset file as the configuration of its own
  folder, so settings meant for every file, such as leaving Markdown alone, belong in the preset.
- Biome replaces an array that comes from `extends` instead of merging it. A root `biome.json` that sets its own
  `files.includes` drops the preset's `"!**/*.md"`, so it repeats that exclusion, or Markdown is formatted.
- Type-aware rules need `options.typeAware`, which the preset sets. Without it the promise rules are skipped
  and the run passes. oxlint exits 0 on warnings alone, so CI runs `--deny-warnings`.
- Type-aware lint resolves imports through each package's own `tsconfig.json`. When workspace packages import
  each other through a source condition, every package `tsconfig.json` must set it in `customConditions`, or
  the rules go blind across packages without an error.
- In every export entry the source condition comes first, before `types`. With `types` first, tsc reads a
  stale `dist`.
- Switch the source condition on where it is used, never in a preset: `customConditions` in each package
  `tsconfig.json`, and `ssr.resolve.conditions` in the root Vitest config, listed together with Vite's
  defaults (`module`, `node`, `development|production`) because the option replaces them. Projects defined
  inline with `extends: true` inherit it; a `packages/*` projects glob does not.
- Vitest loads a `globalSetup` file in its own `__vitest__` environment, not in `ssr`, so a source condition
  set only in `ssr.resolve.conditions` does not reach it. A project with a global setup also sets
  `environments.__vitest__.resolve.conditions`.
- TypeScript 7 declares `AbortSignal`, `fetch` and `URL` only in the DOM lib, so neutral code uses
  `neutral.json`; `oxlint-neutral.json` keeps the DOM globals out of the code itself.
- `pnpm pack` replaces `exports` wholesale with `publishConfig.exports`; it does not merge. A subpath missing
  there disappears from the tarball.
- A peer written as `catalog:` packs as an exact version. Peers use a named catalog of caret ranges
  (`catalog:peers`).
- pnpm has no include for settings, so the template is copied and checked. `allowBuilds` takes booleans only;
  the reason is a trailing comment, which pnpm keeps when it rewrites the file.
- `extends` of a package-exported preset resolves from the tsconfig file's own folder, so every folder that
  extends a preset needs dev-config as its own dependency.
