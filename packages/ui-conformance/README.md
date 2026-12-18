# @keel-kit/ui-conformance

## Purpose

Run the same behavioral contract against each renderer and compare the accessible tree across themes. This is a development dependency. Applications import their renderer directly.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges. In an app with the web renderer and its peers installed, add the suite and browser runner.

```sh
pnpm add -D --save-exact "@keel-kit/ui-conformance@$UI_CONFORMANCE_VERSION" "@keel-kit/contract-kit@$CONTRACT_KIT_VERSION" vitest@5.1.2 @vitest/browser-playwright@5.1.2 playwright@1.66.0 @testing-library/react@16.3.3 @testing-library/dom@10.4.2
pnpm exec playwright install chromium webkit
```

The neutral entry also peers on base, motion, copy, theme and ui-contracts. A renderer supplies the platform harness.

## API

In a Vitest browser test, register the suite once. Use the sample registry for the full matrix because the specimen props refer to its actions, states, icons and speakers.

```ts
import "@keel-kit/ui-web/styles.css";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes, describeRendererConformance } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { harnessThemes as themes, webHarness } from "@keel-kit/ui-web/testing/harness";

const formatter = createFormatter("en", createHarnessFakes().clock);
describeRendererConformance(() => webHarness({ registry, themes }), vitestApi, {
  registry, themes: themes.themes, formatter,
});
```

`rendererContract(options)` returns the contract for inspection or direct registration with contract-kit. `RendererSuiteOptions<R>` accepts a nonempty array of checked themes, the registry, formatter and optional `only` primitive ids. Use `only` for focused development. Pass every theme in the same suite so it can check parity.

## Seams

The root re-exports `RendererHarness`, `RenderedSpecimen`, `AccessibleNode`, `PointerTrace` and `HarnessContext` from ui-contracts. `createHarnessFakes()` assembles fresh clocks, frame scheduling, haptics, viewport, preferences, materials and scroll memory. Supply the theme id, form, mode, pointer and formatter for a render. Advancing the clock moves timers. Advancing the scheduler moves springs.

## Testing

Configure Vitest browser mode with the Playwright provider and both browser instances. Keep the harness viewport wide enough for a 360 px row. Use a fresh harness per case. The suite calls `drive(state)` before reading a specimen. A harness must reach transient states through input or seams and report actual dimensions, accessible names, actions and emitted events. List harnesses implement `drift(operation)` in pixels. The suite checks append, viewport shrink while pinned and away, prepend and repinning in a 2,000-item list.

`TRACES` provides swipe commit, rest, fling, disarm and confirmation-edge gestures, upward, downward and dismissal sheet drags, long press and cancellation. Times are milliseconds from the start. Pass each trace to the specimen's `pointer` method. The package self-test checks both a passing text renderer and a deliberately incorrect pressed state, plus theme projection digests.

## Lessons

A final scroll position can hide a one-frame jump. Sample during streaming as well as after layout settles. A screenshot cannot show that a new theme changed the announced action, so compare accessible trees too.
