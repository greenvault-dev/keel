# @keel-kit/tokens

## 0.1.0

### Minor Changes

- e4f6a43: Create two-mode palettes and accessible three-line charts from a seed, combine preset sections, and project independent popover materials. Theme documents now use version 2. Parsing upgrades version 1 with a solid popover. Add `material.surfaces.popover` to TypeScript literals and exhaustive material tables.
- 0279e78: First release: colour maths (OKLCH, WCAG contrast, compositing, OKLab distance, legibility), 12-step ramps
  in OKLCH and cubehelix on one lightness curve per mode, categorical series, the closed token vocabulary,
  `resolveTokens` with one contrast-floor table, pinnable colours and scrim opacity, and washes and raised
  grounds that follow a pinned page ground: each keeps at least its separation from the ground, never below
  1.03, black, white and mid-tone grounds included, and takes the ground's tint, the neutral ones its hue and
  chroma and the accent and status ones its chroma in their own hue. Lines and text follow the neutral seed. The
  root never loads zod; the seeds schema, which accepts either-case hex, stores it lowercase and converts to JSON
  Schema, is the `./schema` subpath. The CSS-variable and native projections come from one resolved value. Bugs
  throw `InvariantError` from `@keel-kit/result`.
  
  The closed sets of the vocabulary (`MODES`, `COLOR_ROLES`, `SHAPE_ROLES`, `TEXT_ROLES` and the rest) are frozen at load.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
  - @keel-kit/result@0.1.0
