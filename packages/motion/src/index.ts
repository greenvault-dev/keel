// Platform-neutral root: it imports only result's import-free ./invariant, and has no clock, no
// timer and no DOM. Frames and haptics come in through the FrameScheduler and Haptics seams; side
// effects come back as return values.

export type { Basis, MorphKind, MorphTuning, SpringName, TableName } from "./calibration.ts";
export * as calibration from "./calibration.ts";
export {
  type DetentInput,
  detentOnRelease,
  peekPresentation,
  sheetDrag,
  sheetSettleSpring,
} from "./detents.ts";
export {
  type MorphChannels,
  type MorphPlan,
  type MorphVelocity,
  morphBox,
  morphPlan,
  type Rect,
  retargetAnchor,
} from "./morph.ts";
export {
  createVelocityTracker,
  projectRest,
  rubberBand,
  type Velocity,
  type VelocityTracker,
} from "./physics.ts";
export { bloomReach, PRESS_KINDS, type PressKind, pressFrame } from "./press.ts";
export {
  type FrameScheduler,
  HAPTIC_KINDS,
  type HapticKind,
  type Haptics,
  runSpring,
  type SpringRunner,
  type SpringToOptions,
} from "./seams.ts";
export {
  isSettled,
  SETTLE_EPS,
  type SpringParams,
  type SpringState,
  springEasing,
  stepSpring,
} from "./spring.ts";
export {
  SWIPE_IDLE,
  SWIPE_SIDES,
  type SwipeEffect,
  type SwipeEvent,
  type SwipeGeometry,
  type SwipePhase,
  type SwipeSide,
  type SwipeSideGeometry,
  type SwipeState,
  type SwipeStepResult,
  swipeStep,
} from "./swipe.ts";
