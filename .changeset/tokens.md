---
"@keel-kit/tokens": minor
---

First release: colour maths (OKLCH, WCAG contrast, compositing, OKLab distance, legibility), 12-step ramps
in OKLCH and cubehelix on one lightness curve per mode, categorical series, the closed token vocabulary,
`resolveTokens` with one contrast-floor table, pinnable colours and scrim opacity, and washes and raised
grounds that follow a pinned page ground: they stay visibly off it, black and white included, and take its
tint, the neutral ones its hue and chroma and the accent and status ones its chroma in their own hue. The root
imports no zod; the seeds schema, which accepts either-case hex, stores it lowercase and converts to JSON
Schema, is the `./schema` subpath, and zod is an optional peer needed only there. The CSS-variable and native
projections come from one resolved value. Bugs throw `InvariantError` from `@keel-kit/result`.
