# @keel-kit/motion

## Purpose

The pure motion kernel and its calibration: springs, the rubber band, fling projection, finger velocity,
detents, the swipe-row reducer, press frames and morph plans, and in `./layout` the layout maths renderers draw
from: a sheet's frame, a swipe row's actions, a morph's stretch, content paint and hand-off, and the control
lenses. Every function is pure; renderers drive it with pointer events and frames, and side effects (haptics,
commits, springs) come back as return values. Each threshold and spring was either measured on a phone, by
fitting screen recordings of the platform's own controls, or tuned by eye against those recordings;
`calibration` labels each value `measured` or `tuned`, and none is themeable.

## Install

```sh
pnpm add @keel-kit/motion @keel-kit/result
pnpm add -D @keel-kit/contract-kit   # only for ./fixtures and ./testing
```

`@keel-kit/result` is a peer: the root and `./layout` import only its `./invariant`, which imports nothing,
for `InvariantError`. `@keel-kit/contract-kit` is an optional peer, needed only by `./fixtures` and
`./testing`. The two fakes import nothing.

Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/motion` | neutral | `@keel-kit/result/invariant` (peer) |
| `@keel-kit/motion/layout` | neutral | `@keel-kit/result/invariant` (peer) |
| `@keel-kit/motion/fixtures` | neutral | `@keel-kit/contract-kit`, `@keel-kit/result/invariant` (peers) |
| `@keel-kit/motion/testing` | neutral | `@keel-kit/contract-kit`, `@keel-kit/result/invariant` (peers) |
| `@keel-kit/motion/testing/frame-scheduler` | neutral | nothing |
| `@keel-kit/motion/testing/haptics` | neutral | nothing |

## API

```ts
type SpringParams = readonly [response: number, damping: number];   // seconds, fraction of critical
interface SpringState { readonly x: number; readonly v: number }
function stepSpring(s: SpringState, target: number, p: SpringParams, dtMs: number): SpringState;
function isSettled(s: SpringState, target: number, eps?: number): boolean;
function springEasing(p: SpringParams, samples?: number): { easing: string; durationMs: number };
function rubberBand(overshoot: number, dimension: number, stiffness?: number): number;
function projectRest(position: number, velocity: number, tau?: number): number;
function createVelocityTracker(windowMs?: number): VelocityTracker;  // add(x, y, tMs), reset(), velocity(tMs): { x, y } px/s
function detentOnRelease(i: DetentInput): { to: number } | { to: "dismiss" };
function sheetDrag(i: { start: number; delta: number; detents: readonly number[]; dimension: number }): number;
function sheetSettleSpring(from: number, to: number | "dismiss" | "minimize"): SpringParams;  // another string throws
function peekPresentation(phone: boolean, contentHeight: number, viewportHeight: number): "popover" | "sheet";
const SWIPE_SIDES: readonly ["lead", "trail"];   // frozen; SwipeSide is its member type
function swipeStep(s: SwipeState, e: SwipeEvent, g: SwipeGeometry): { state: SwipeState; effects: readonly SwipeEffect[] };
function pressFrame(kind: "control" | "row" | "lens", size: { w: number; h: number }, heldMs: number): { scale: number; highlight: number };
function bloomReach(w: number, h: number, x: number, y: number): number;
function morphPlan(from: Rect, to: Rect, dir: "open" | "close", kind?: MorphKind): MorphPlan;
function morphBox(plan: Pick<MorphPlan, "anchor">, c: MorphChannels): Required<Rect>;
function retargetAnchor(box: Rect, v: MorphVelocity, from: readonly [number, number], to: readonly [number, number]): { ax; ay; vax; vay };
function runSpring(scheduler: FrameScheduler, apply: (x: number) => void, x0: number): SpringRunner;  // does not apply x0
const SETTLE_EPS = 0.01;
namespace calibration { /* thresholds and BASIS, SPRINGS and SPRING_BASIS, tables and TABLE_BASIS */ }

// @keel-kit/motion/layout
const SHEET_DETENTS = ["medium", "large"] as const;  // type SheetDetent
const SWIPE_ACTION_SHAPES = ["circle", "capsule", "pad"] as const;  // type SwipeActionShape
function floatGap(vp: SheetViewport): number;           // also largeTop, mediumTop, detentTop(detent, vp)
function detentFrame(y: number, tops: SheetDetentTops, vp: SheetViewport): SheetFrame;
function scrimFor(y: number, low: number, viewportHeight: number): number;
function swipeActionSize(height: number, shape?: SwipeActionShape): number;
function swipeRest(count: number, c: number): number;
function swipeActionLayout(count: number, c: number, offset: number, armed: boolean): SwipeActionPlacement[];
function swipeBlockRest(count: number): number;
function swipeBlockLayout(count: number, offset: number, armed: boolean): SwipeActionPlacement[];
function stretchTarget(speed: number): number;
function stretchMatrix(dx: number, dy: number, s: number): Stretch;
function contentPaint(v: number, tuning: { blur: number; contentScale: number }): ContentPaint;
function morphHandoffOpacity(box: Rect, source: Rect, landed: Rect): number;
function segmentFrame(i: SegmentFrameInput): SegmentFrame;
function switchStretch(knobSpeed: number): number;
function chipSelectFrame(v: number): { insetLeftPct: number; opacity: number };
```

A value from an untyped caller outside a closed set is a bug and throws `InvariantError` naming it: a swipe
event kind, a morph kind or direction, a press kind, a sheet detent (`"medium"`, `"large"`), a swipe-action
shape, or a `sheetSettleSpring` target that is a string other than `"dismiss"` or `"minimize"`. A number that
is not finite throws `InvariantError` the same way where the kernel would carry it forward: a swipe event's
`x`, `y`, `shown` or `vx`, `sheetSettleSpring`'s `from` or numeric `to`, a velocity sample, and `runSpring`'s
`x0`, target, velocity, jump, response, damping or `eps`. `runSpring.to` also refuses a response or `eps` that
is not above 0 and a negative damping, before it changes anything. A row width that is not finite is not an
error: it counts as not yet measured.

- **Springs.** `stepSpring` is the exact solution of the damped oscillator, so any frame time is stable.
  `springEasing` samples a spring as a CSS `linear()` easing over its settle time. `runSpring` drives one value
  on a `FrameScheduler`: `to(target, params, { velocity?, eps?, onRest? })` keeps the velocity across a
  retarget, `jump(x)` places it, `stop()` halts. It does not call `apply` with `x0`: the first `apply` comes
  on the first frame after a `to`, or from a `jump`, so draw the starting value yourself. A frame after a
  stall steps at most 64 ms. `apply` may call `to`, `jump` or `stop` itself: there is never more than one
  frame chain, and an `onRest` stays with its own target.
- **Velocity.** `createVelocityTracker()` gives one tracker per gesture: `reset()` on pointer down,
  `add(x, y, t)` on down and every move with the pointer's position in px and the event's time in ms (any
  monotonic clock, such as the event's `timeStamp`), and `velocity(t)` on release, with the release's time,
  returns `{ x, y }` in px/s. It fits the last 100 ms and reads 0 once the finger has rested 80 ms, or with
  fewer than two samples. Its `x` is a swipe row's `vx`; a sheet's `y` is `detentOnRelease`'s `velocity`.

```ts
const tracker = createVelocityTracker();
tracker.reset();
for (const [y, t] of [[0, 0], [16, 16], [32, 32], [48, 48]]) tracker.add(0, y, t);
tracker.velocity(48); // { x: 0, y: 1000 }: 1,000 px/s downward
```
- **Detents.** Positions grow toward dismissal, as a sheet's top edge does. A fling of at least
  `SHEET_FLING_V` moves one detent per flick; a slow release dismisses past `SHEET_DISMISS_FRAC` of the space
  below the lowest detent, else snaps to the nearest. `sheetDrag` bands above the tallest detent over
  `dimension` (the viewport's height). `sheetSettleSpring(from, release.to)` gives the settle spring's
  parameters for detentOnRelease's answer. `peekPresentation` turns a phone peek taller than a third of the
  screen into a sheet.
- **Swipe rows.** Feed `down`, `move` and `up` with `shown`, the offset the row is drawn at; `cancel` when the
  pointer is taken away, `close` for a tap elsewhere, `settled` when the settle spring rests and `reset` after
  a committed action. Perform the effects in order: `claim` (capture the pointer, close other rows),
  `follow` and `settle` (move the row on the given spring), `haptic`, `commit`. Until the row's `width` is
  measured (0 before layout), no edge arms or commits.
  - Without `settled` a settling row never becomes `open` or `idle` again, and without `reset` a committed
    row ignores every later gesture. `reset` returns no effect: place the row back at 0 yourself.
  - A tap on an open row (down and up within the 10 px slop) leaves it open, so a tap can still reach its
    actions. To close the row on a tap instead, send `close` after that `up`, as below.
  - A side tracks the finger 1:1 up to 23 px short of `width`, then rubber-bands over 24 px. With
    `edge: true` it arms at 62 % of `width` and jumps to `width − 23`; with `edge: false` it never arms or
    commits, and a release settles at `rest` (or closes on a fling back). A side that is left out
    rubber-bands from 0 over 30 px and settles closed.

```ts
const g = (): SwipeGeometry => ({ width: el.offsetWidth, trail: { rest: 140, edge: true } });
const tracker = createVelocityTracker();
const spring = runSpring(scheduler, (x) => (el.style.transform = `translateX(${x}px)`), 0);
el.style.transform = "translateX(0px)"; // runSpring draws nothing until its first frame
let row = SWIPE_IDLE;

const step = (e: SwipeEvent): void => {
  const { state, effects } = swipeStep(row, e, g());
  row = state;
  for (const fx of effects) {
    if (fx.kind === "claim") el.setPointerCapture(pointerId);
    if (fx.kind === "haptic") haptics.play(fx.haptic);
    if (fx.kind === "follow") spring.to(fx.to, fx.spring);
    if (fx.kind === "settle") {
      spring.to(fx.to, fx.spring, { velocity: fx.velocity, onRest: () => step({ kind: "settled" }) });
    }
    if (fx.kind === "commit") {
      void runAction(fx.side).then(() => {
        step({ kind: "reset" });
        spring.jump(0);
      });
    }
  }
};

const down = (x: number, y: number, t: number): void => {
  tracker.reset();
  tracker.add(x, y, t);
  step({ kind: "down", x, y });
};
const move = (x: number, y: number, t: number): void => {
  tracker.add(x, y, t);
  step({ kind: "move", x, y, shown: spring.value });
};
const up = (t: number): void => {
  const tap = row.phase === "undecided";
  step({ kind: "up", vx: tracker.velocity(t).x, shown: spring.value });
  if (tap && row.phase === "open") step({ kind: "close" });
};
```

- **Press.** `pressFrame` gives the frame of a press held for `heldMs`: a control swells to
  `min(1.3, 1 + 16.5 / long side)` on the press-in spring, and a highlight fades in and deepens to full past
  `LONG_PRESS_MS`. A lens draws its own effect. Under reduced motion, renderers tint instead of calling it.
  A row's bloom grows out of the finger to `bloomReach`, from `BLOOM.radiusStart` of it, on the bloom springs.
- **Morphs.** `morphPlan` anchors the surface at the point under its source's centre and gives start and end
  channel values (anchor, width, height, concentric radius) with one spring per channel from `MORPHS`.
  `morphBox` turns channel values back into a box, and `retargetAnchor` re-anchors a morph retargeted
  mid-flight without a jump.
- **Layout.** `detentFrame` shapes a sheet between a floating card at the medium detent and the edge-to-edge
  large sheet, and slides and dims it below. `swipeActionLayout` and `swipeBlockLayout` place a swipe row's
  actions as it opens. `stretchMatrix`, `contentPaint` and `morphHandoffOpacity` paint a morph; `segmentFrame`,
  `switchStretch` and `chipSelectFrame` draw the control lenses.

## Seams

- `frame-scheduler`: `FrameScheduler` (`now`, `request` returning a cancel), rAF on the web, a frame callback
  on native.
- `haptics`: `Haptics` (`play(kind)`, never throws), for `HAPTIC_KINDS`: `arm`, `commit`, `longPress`,
  `selection`. How long a web vibration lasts is the web renderer's choice.

## Testing

`./testing` holds `frameSchedulerContract` and `hapticsContract` with `describeFrameSchedulerConformance` and
`describeHapticsConformance`. The scheduler contract's subject is `{ scheduler, nextFrame }`: a fake advances
its clock in `nextFrame`, and `liveFrames(scheduler)` builds the subject for a scheduler whose frames come on
their own.

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeFrameSchedulerConformance, liveFrames } from "@keel-kit/motion/testing";

describeFrameSchedulerConformance(() => liveFrames(createFrameScheduler()), vitestApi);
```

The fakes are `fakeScheduler({ now? })` with `advance(ms, frameMs?)` in `./testing/frame-scheduler` (frames
sit on a `frameMs` grid and time shorter than a frame carries over, so ten `advance(8)` fire five frames; a
cancel inside a frame reaches a later callback of that frame, as with rAF), and
`recordingHaptics()` with `played` in `./testing/haptics`. `./fixtures` holds the golden traces as plain JSON
data and `kernelContract`, which replays them against any implementation of the kernel (a port must pass the
same traces) to 4 decimals and fails on a fixture without a function or a function without a fixture.

The package's own tests run `kernelContract` on this kernel, both seam contracts on the fakes, and a few pins:
the binding thresholds, a label for every calibration value and table, planted coverage gaps, the fake
scheduler's grid and `runSpring` called back into from `apply`.

## Lessons

- Measured thresholds are kernel constants, not theme values, and a call cannot override them: a swipe arms at
  62 % of the row, a gesture decides its axis after 10 px within 20°, a row waits out a 25 px dead zone from
  rest but tracks an open row at once, a fling commits at 1,000 px/s only after 40 % of the width, a sheet
  moves one detent per flick at 800 px/s.
- An edge action that needs confirmation never arms or commits, even on a fling: its row opens to rest.
- An armed row disarms 12 px below its arm point, not at it, so it does not flicker; arming and disarming each
  tick the device once.
- A spring is stated as response and damping and stepped exactly, so frame rate never changes the motion. A
  retarget keeps the velocity, and a settle starts at the finger's release velocity.
- One velocity estimator serves every gesture, a least-squares fit over the last 100 ms that reads 0 once the
  finger has rested 80 ms, so a release carries the same speed everywhere.
- A close is not an open played backwards: each morph kind has its own open and close tuning, and the radius
  stays concentric as the box grows.
- Effects come back as values carrying spring parameters, never spring names, so kernel types name no
  component.
- A row that has not been measured yet has width 0; arming and fling travel are shares of the width, so they
  wait for a real one, or a few pixels of drag would run the edge action.
- A morph retargeted mid-flight re-anchors under the new fractions and keeps every edge's speed, so a close
  during an open never jumps.
- Layout maths that both renderers draw (sheet frames, swipe actions, stretch, lenses) lives in the neutral
  kernel with golden values, so web and native cannot drift apart.
- Golden traces are covered both ways, so adding a function without a trace, or a trace for a function that
  is gone, fails.
