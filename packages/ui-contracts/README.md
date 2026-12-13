# @keel-kit/ui-contracts

## Purpose

The single owner of every primitive's typed contract: ids, closed variants, sizes and states, neutral props and the registry types that use copy's Label. Renderers implement these contracts and the theme fills them; neither defines its own. It also owns the seams a renderer reaches the platform through, with their conformance kits.

## Install

```sh
pnpm add @keel-kit/ui-contracts
```

Peers: `@keel-kit/tokens`, `@keel-kit/icons`, `@keel-kit/copy`, `@keel-kit/motion`, `@keel-kit/base`, `@keel-kit/result` and `zod`; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/ui-contracts` | neutral | Primitive ids, contracts, variants, sizes and states, recipe schemas, neutral props, the registry types, the reducers |
| `@keel-kit/ui-contracts/catalogue` | neutral | catalogue(): the contract catalogue as JSON for agents |
| `@keel-kit/ui-contracts/specimens` | neutral | SPECIMENS: every variant and state of every primitive |
| `@keel-kit/ui-contracts/testing` | neutral | the contracts of the seven seams and their describe functions |
| `@keel-kit/ui-contracts/testing/harness` | neutral | the renderer-harness types |
| `@keel-kit/ui-contracts/testing/viewport` | neutral | the fake viewport |
| `@keel-kit/ui-contracts/testing/preference-store` | neutral | memoryPreferenceStore |
| `@keel-kit/ui-contracts/testing/preference-source` | neutral | the fake preference source |
| `@keel-kit/ui-contracts/testing/material-host` | neutral | the fake material host |
| `@keel-kit/ui-contracts/testing/font-source` | neutral | the fake font source |
| `@keel-kit/ui-contracts/testing/scroll-memory` | neutral | the memory scroll memory |
| `@keel-kit/ui-contracts/testing/highlighter` | neutral | recordingHighlighter |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

- **ViewportSource** (`viewport`), **PreferenceStore** (`preference-store`), **PreferenceSource** (`preference-source`), **MaterialHost** (`material-host`), **FontSource** (`font-source`), **ScrollMemory** (`scroll-memory`) and **Highlighter** (`highlighter`), each with its contract and fake under `./testing`.
- The UiRegistry is passed to `createUi`; Formatter comes from copy and Clock from base.

## Testing

Type tests check that every closed set is a literal union and that the contract tables are total over the primitive ids. Registry, reducer and specimen fixtures cover the rules; each seam's contract holds its fake. The catalogue snapshot uses guards' snapshot comparison.

## Lessons

- Totality is checked by the compiler: every table is written `as const satisfies` over the id set.
