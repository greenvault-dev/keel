---
"@keel-kit/motion": minor
---

First release: the pure motion kernel. Springs stepped exactly, the rubber band, fling projection, one
velocity tracker, detent releases, drags and settle springs, peek presentation, the swipe-row reducer with
effects as values, press frames and the press bloom's reach, morph plans, boxes and mid-flight retargets, with
the calibration labelled measured or tuned.

`./layout` holds the neutral layout maths: sheet frames, swipe action layouts, the morph stretch, content
paint and hand-off, and the control lenses. `./fixtures` replays the golden traces of both through
`kernelContract`; `./testing` holds the `frame-scheduler` and `haptics` contracts and their fakes.

An unknown event kind or closed-set value, and a non-finite number the kernel would carry forward, are bugs
and throw `InvariantError` naming them. `@keel-kit/result` is a peer: the root's only import is its
import-free `./invariant`. `@keel-kit/contract-kit` is an optional peer, needed only by `./fixtures` and
`./testing`.

The closed sets `PRESS_KINDS`, `SWIPE_ACTION_SHAPES`, `MORPH_KINDS`, `HAPTIC_KINDS` and `SHEET_DETENTS` are frozen at load.

The root exports `SWIPE_SIDES`, the frozen list `SwipeSide` is derived from, so a caller can check a side from
untyped input without copying the list.
