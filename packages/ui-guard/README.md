# @keel-kit/ui-guard

## Purpose

Enforce use of primitives in app source. Use the same rule ids with guards and the ESLint-compatible plugin.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges. Install the guard with its tooling peers in the project that runs lint.

```sh
pnpm add -D --save-exact "@keel-kit/ui-guard@$UI_GUARD_VERSION" "@keel-kit/dev-config@$DEV_CONFIG_VERSION" "@keel-kit/guards@$GUARDS_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION"
```

For `./stylelint`, also install `stylelint@^16.26.1` as a development dependency.

## API

```ts
import { scanSources } from "@keel-kit/guards";
import { uiRules } from "@keel-kit/ui-guard";

const report = scanSources({
  files: new Map([["page.tsx", "<Button>Save</Button>"]]),
  rules: uiRules("app", { renderer: "ui-web" }),
});
```

Block on a transient report or any violations. For a tree scan pass `uiPlants` alongside the rules to `runGuard`. The guards package owns file discovery and the shrink-only ledger.

### Profiles

- `app` checks intrinsic JSX and element factories, style props, look literals, foreign UI imports, deep imports, theme branches, CSS imports, literal live roles, state words and literal copy. Import the selected renderer's own stylesheet through its public export.
- `app-placement` permits CSS imports. Pair it with `styleRules("app-placement")` for placement-only CSS. Record remaining copy debt with the ledger reason `migration`.
- `renderer` permits implementation details such as raw elements and live roles. It checks look literals, theme branches, deep imports and state words. Its CSS profile checks primitive selectors, token values and layers.

Set `renderer` to `ui-web` or `ui-native`. Use `contentScopes` for repo-relative globs of dedicated content modules and `allowImports` for approved package names or subpaths. Set `registryModule` to the registry path. The registry may define state words. The guard reads direct TypeScript property signatures typed as Label from this file. For in-memory use pass `registrySource: { path, text }`. The primitive catalogue supplies built-in Label props. Use `<Button label={labels.save} />` for messages and `<Row title={{ data: item.name }} />` for data.

These are syntax checks. Indirect values, computed imports and component aliases can require review. The foreign UI check recognizes common UI libraries and the other renderer. Use the project's import policy for other boundaries.

### Lint hosts

For ESLint flat config include `eslintPlugin.configs.app({ renderer: "ui-web" })` or `eslintPlugin.configs.renderer` and configure the parser for the project's syntax. For oxlint extend the dev-config preset and register the default JS plugin.

```json
{
  "jsPlugins": [{ "name": "keel-ui", "specifier": "@keel-kit/ui-guard" }],
  "rules": { "keel-ui/no-literal-copy": ["error", { "renderer": "ui-web" }] }
}
```

Install the optional Stylelint peer for `./stylelint`. Use its `styleRules` with `stylePlants` for guards or pass the plugins to Stylelint directly.

```ts
import { stylelintPlugins, styleRules } from "@keel-kit/ui-guard/stylelint";

export default {
  plugins: [...stylelintPlugins],
  rules: Object.fromEntries(styleRules("renderer").map(({ id }) => ["keel-ui/" + id, true])),
};
```

Renderer selectors start with a primitive class such as `.ui-button` or a `data-primitive` attribute. Contract states, sizes, axes and recipe choices come from ui-contracts. Put declarations inside cascade layers and read paint values from `--ui-*` tokens.

## Seams

The app provides the renderer choice, content globs, import exceptions and registry. Pass the ledger to guards. For an in-memory scan the registry source can travel with the generated page without loading application code.

## Testing

Use `expectCaught` from `@keel-kit/guards/testing` with each selected rule and its `uiPlants[rule.id]` or `stylePlants[rule.id]` fixture. Scan a clean page alongside it. The example above should flag `no-literal-copy`. Replacing the child text with `label={labels.save}` should clear it.

## Lessons

A parser failure can produce no findings. Check the transient flag before accepting a page. Keep content exemptions narrow so that a permitted canvas does not also exempt its surrounding controls.
