// The motion kernel's calibration. These are kernel constants, not theme values: every theme and
// every form factor runs them. Units are px (pt on iOS), ms and px/s unless a name says otherwise.
// Each value is labelled in BASIS, SPRING_BASIS or TABLE_BASIS: "measured" on a phone (fitted to screen
// recordings of the platform's own controls) or "tuned" by eye against those recordings.

import type { SpringParams } from "./spring.ts";

/** How a calibration value was found. */
export type Basis = "measured" | "tuned";

/** Finger travel (px) before a gesture decides its axis. */
export const GESTURE_SLOP = 10;
/** Swipe row: px of finger travel from rest that are ignored before the row follows. */
export const SWIPE_DEAD_ZONE = 25;
/** Swipe row: the finger locks to the horizontal axis within this many degrees of it. */
export const SWIPE_LOCK_DEG = 20;
/** Swipe row: arms at this share of the row's width. */
export const SWIPE_ARM = 0.62;
/** Swipe row: an armed row disarms this many px below its arm point. */
export const SWIPE_DISARM = 12;
/** Swipe row: an armed row sits this many px short of its full width. */
export const SWIPE_ARMED_GAP = 23;
/** Swipe row: a fling at or over this speed (px/s) commits, after travel of SWIPE_FLING_FROM. */
export const SWIPE_FLING_V = 1000;
/** Swipe row: share of the row's width the finger must have travelled for a fling to commit. */
export const SWIPE_FLING_FROM = 0.4;
/** Swipe row: a reverse fling over this speed (px/s) closes the row. */
export const SWIPE_CLOSE_V = 300;
/** Swipe row: a release with the row shown less than this far (px) open closes it. */
export const SWIPE_OPEN_MIN = 2;
/** Swipe row: rubber-band dimension for a side with no actions. */
export const SWIPE_RUBBER_BARE = 30;
/** Swipe row: rubber-band dimension past the armed offset. */
export const SWIPE_RUBBER_PAST = 24;
/** Sheet: px of finger travel before the sheet decides between drag and scroll. */
export const SHEET_SLOP = 10;
/** Sheet: a fling at or over this speed (px/s) moves one detent per flick. */
export const SHEET_FLING_V = 800;
/** Sheet: a slow release dismisses past this share of the space below the lowest detent. */
export const SHEET_DISMISS_FRAC = 0.35;
/** Where a fling comes to rest: v · τ seconds (the platform scroll view's normal deceleration). */
export const DECELERATION_TAU = 0.499;
/** The platform rubber band's stiffness. */
export const RUBBER_STIFFNESS = 0.55;
/** A press held this long (ms) deepens its highlight and arms its long-press action. */
export const LONG_PRESS_MS = 370;
/** A long press that armed swallows the click that follows its lift for this long (ms). */
export const LONG_PRESS_CLICK_EAT_MS = 450;
/** A drag that just ended swallows the click that follows for this long (ms). */
export const JUST_DRAGGED_MS = 60;
/** A press that moves farther than this (px) is not a press. */
export const PRESS_CANCEL_SLOP = 10;
/** Two-finger trackpad swipe: a pause this long (ms) settles the row like a release. */
export const WHEEL_SETTLE_MS = 140;
/** Peek: on a phone it becomes a sheet once its content is taller than this share of the screen. */
export const PEEK_SHEET_FRAC: number = 1 / 3;
/** Velocity: the window (ms) of samples the slope is fitted over. */
export const VELOCITY_WINDOW_MS = 100;
/** Velocity: a finger that has not moved for this long (ms) is at rest. */
export const VELOCITY_REST_MS = 80;
/** Velocity: how many samples a tracker keeps. */
export const VELOCITY_MAX_SAMPLES = 20;

export const BASIS = {
  GESTURE_SLOP: "measured",
  SWIPE_DEAD_ZONE: "measured",
  SWIPE_LOCK_DEG: "measured",
  SWIPE_ARM: "measured",
  SWIPE_DISARM: "tuned",
  SWIPE_ARMED_GAP: "tuned",
  SWIPE_FLING_V: "measured",
  SWIPE_FLING_FROM: "measured",
  SWIPE_CLOSE_V: "tuned",
  SWIPE_OPEN_MIN: "tuned",
  SWIPE_RUBBER_BARE: "tuned",
  SWIPE_RUBBER_PAST: "tuned",
  SHEET_SLOP: "measured",
  SHEET_FLING_V: "tuned",
  SHEET_DISMISS_FRAC: "tuned",
  DECELERATION_TAU: "measured",
  RUBBER_STIFFNESS: "measured",
  LONG_PRESS_MS: "tuned",
  LONG_PRESS_CLICK_EAT_MS: "tuned",
  JUST_DRAGGED_MS: "tuned",
  PRESS_CANCEL_SLOP: "tuned",
  WHEEL_SETTLE_MS: "tuned",
  PEEK_SHEET_FRAC: "tuned",
  MORPH_HANDOFF: "tuned",
  VELOCITY_WINDOW_MS: "tuned",
  VELOCITY_REST_MS: "tuned",
  VELOCITY_MAX_SAMPLES: "tuned",
} as const;
const _basisChecked: Readonly<Record<string, Basis>> = BASIS;

/** The named springs, as (response in seconds, damping as a fraction of critical). */
export const SPRINGS = {
  /** Anything glued to the finger. */
  interactive: [0.15, 0.86],
  standard: [0.5, 0.825],
  bouncy: [0.5, 0.7],
  /** A swiped row trails the finger slightly and catches up. */
  rowTrack: [0.15, 0.86],
  /** An armed row jumps ahead of the finger. */
  rowJump: [0.3, 0.8],
  /** Released into its open rest, even from a short drag. */
  rowOpen: [0.49, 1],
  /** Dragged back and released: a small overshoot. */
  rowClose: [0.3, 0.8],
  /** Closed by a tap elsewhere. */
  rowTapClose: [0.28, 1],
  /** The row flies out on commit. */
  rowCommit: [0.28, 1],
  /** Side drawer toggles and tracked releases. */
  drawer: [0.31, 0.95],
  /** A sheet released toward a taller detent. */
  sheetUp: [0.38, 0.95],
  /** A sheet released back to the same or a lower detent. */
  sheetBack: [0.35, 1],
  /** A sheet carried off the screen by its fling. */
  sheetDismiss: [0.35, 1],
  /** A sheet folded into a bar. */
  sheetMinimize: [0.34, 0.8],
  /** Segmented control: the thumb's centre, then its width. */
  segment: [0.35, 0.91],
  segmentWidth: [0.3, 0.86],
  /** Switch: the knob, then the track fill. */
  knob: [0.35, 0.91],
  fill: [0.2, 1],
  /** A control turning into a lens, and back. */
  lensIn: [0.12, 1],
  lensOut: [0.22, 1],
  /** A pressed control swells, then releases with an undershoot. */
  pressIn: [0.26, 0.64],
  pressOut: [0.4, 0.38],
  /** A press highlight fades in, fades out, and deepens on a long press. */
  highlightIn: [0.2, 1],
  highlightOut: [0.42, 1],
  highlightHold: [0.3, 1],
  /** A press bloom grows out of the finger, keeps spreading a little as it fades, and its centre
   * glides after the finger. */
  bloomGrow: [0.32, 0.92],
  bloomSpread: [0.6, 1],
  bloomFollow: [0.1, 1],
  /** A column of tiles sliding into place on a wide screen. */
  column: [0.42, 0.86],
} as const;
const _springsChecked: Readonly<Record<string, SpringParams>> = SPRINGS;

export type SpringName = keyof typeof SPRINGS;

export const SPRING_BASIS = {
  interactive: "tuned",
  standard: "tuned",
  bouncy: "tuned",
  rowTrack: "measured",
  rowJump: "tuned",
  rowOpen: "measured",
  rowClose: "measured",
  rowTapClose: "measured",
  rowCommit: "tuned",
  drawer: "tuned",
  sheetUp: "measured",
  sheetBack: "measured",
  sheetDismiss: "measured",
  sheetMinimize: "measured",
  segment: "measured",
  segmentWidth: "tuned",
  knob: "measured",
  fill: "measured",
  lensIn: "measured",
  lensOut: "measured",
  pressIn: "measured",
  pressOut: "measured",
  highlightIn: "measured",
  highlightOut: "measured",
  highlightHold: "tuned",
  bloomGrow: "tuned",
  bloomSpread: "tuned",
  bloomFollow: "tuned",
  column: "tuned",
} as const;
/** Total over the springs: a spring without a label fails to compile. */
const _springBasisTotal: Readonly<Record<SpringName, Basis>> = SPRING_BASIS;

/** How each press kind shows. Rows and controls highlight; a lens draws its own effect. */
export const PRESS = {
  /** A control swells about its centre to min(maxScale, 1 + grow / long side). */
  control: { maxScale: 1.3, grow: 16.5, highlight: 0.9, minHoldMs: 100 },
  row: { maxScale: 1, grow: 0, highlight: 0.8, minHoldMs: 90 },
  lens: { maxScale: 1, grow: 0, highlight: 0, minHoldMs: 0 },
} as const;

/**
 * The press bloom of a row: a ripple that grows out of the finger from radiusStart of its reach to
 * the reach on bloomGrow, drifts on to radiusEnd of it on bloomSpread while it fades, and reaches
 * the farthest corner of the element times reachPad.
 */
export const BLOOM = { radiusStart: 0.28, radiusEnd: 1.12, reachPad: 1.05 } as const;

/**
 * A sheet against the visual viewport: corner radius of a floating sheet (and a large sheet's top
 * corners), the floating sheet's side inset and the floor of its bottom gap, a large sheet's gap
 * below the safe-area top, and the medium detent as a share of the viewport's height.
 */
export const SHEET_FRAME = {
  radius: 34,
  floatInset: 8,
  floatGapMin: 9,
  largeTopGap: 10,
  mediumRatio: 0.5,
} as const;

/**
 * Swipe actions. Circles: the least row height that holds the full, labelled circle, the circle's
 * diameter on such a row, the size range on a shorter row (its height less shortPad, within
 * shortMin..shortMax), the gap between circles and the inset from the row's edge; padWidth for the
 * pad shape. Blocks (the wide screen's full-height rectangles): blockWidth each.
 */
export const SWIPE_ACTIONS = {
  labelRow: 72,
  circle: 50,
  shortMin: 32,
  shortMax: 44,
  shortPad: 12,
  gap: 10,
  inset: 10,
  padWidth: 64,
  blockWidth: 72,
} as const;

/**
 * The liquid stretch of a moving surface along its direction of travel: s = min(max, speed · gain),
 * swelling in on its own spring; below minSpeed (px/s) the direction is not updated, below floor
 * the stretch is dropped.
 */
export const STRETCH = {
  gain: 1.5e-5,
  max: 0.05,
  spring: [0.12, 1] as SpringParams,
  minSpeed: 30,
  floor: 0.0005,
} as const;

/**
 * The share of its growth over which a morphing surface fades in from its source, and out as it
 * folds back.
 */
export const MORPH_HANDOFF = 0.3;

/** The segmented control's thumb, which turns into a lens while it moves or is held. */
export const SEGMENT_LENS = {
  /** Labels under the lens are magnified by this much. */
  magnify: 1.12,
  /** The lens grows taller by this share at full strength. */
  grow: 0.3,
  /** It widens with speed: at most widenMax of its width, widenGain per px/s. */
  widenMax: 0.18,
  widenGain: 2.2e-4,
  /** Held on the selected segment: this much wider and taller; the hold is clamped at holdMax. */
  holdWide: 0.3,
  holdTall: 0.5,
  holdMax: 1.2,
  /** The widening swells in on its own spring; the hold goes in and out without bounce. */
  stretchSpring: [0.1, 1] as SpringParams,
  holdIn: [0.22, 0.86] as SpringParams,
  holdOut: [0.37, 0.9] as SpringParams,
  /** The lens re-solidifies within settleNear px of its segment once slower than settleSpeed px/s. */
  settleNear: 2,
  settleSpeed: 60,
  /** Rest precision (px) of the thumb's x and width. */
  precision: 0.05,
} as const;

/** The switch: its track fill and knob start after a delay, and the knob stretches with speed. */
export const SWITCH_LENS = {
  fillDelayMs: 40,
  knobDelayMs: 70,
  /** The lens re-solidifies within settleNear of the knob's end (0..1), or releaseMs after a lift. */
  settleNear: 0.12,
  releaseMs: 140,
  /** The knob's horizontal stretch: 1 + min(stretchMax, |speed| · stretchGain). */
  stretchGain: 0.035,
  stretchMax: 0.25,
  precision: { knob: 0.001, lens: 0.002 },
} as const;

/** Selection chips: the new chip's fill grows leftward while the old one fades. */
export const CHIP_SELECT = {
  grow: [0.3, 1] as SpringParams,
  fade: [0.24, 1] as SpringParams,
  precision: 0.002,
} as const;

/** One morph direction: a spring per channel, and how content enters or leaves. */
export interface MorphTuning {
  /** Anchor x and y, width, height, corner radius and content. */
  readonly ax: SpringParams;
  readonly ay: SpringParams;
  readonly w: SpringParams;
  readonly h: SpringParams;
  readonly r: SpringParams;
  readonly content: SpringParams;
  /** ms before the first content node starts, and between content nodes. */
  readonly contentDelayMs: number;
  readonly staggerMs: number;
  /** px of blur, and the scale, a hidden content node carries. */
  readonly blur: number;
  readonly contentScale: number;
  /** ms every channel waits before it starts. */
  readonly delayMs: number;
}

export const MORPH_KINDS = ["menu", "sheet", "pill", "blob", "search", "minimize"] as const;
export type MorphKind = (typeof MORPH_KINDS)[number];
Object.freeze(MORPH_KINDS); // a closed set no importer may change

function tuning(
  ax: SpringParams,
  ay: SpringParams,
  w: SpringParams,
  h: SpringParams,
  r: SpringParams,
  content: SpringParams,
  contentDelayMs: number,
  staggerMs: number,
  blur: number,
  contentScale: number,
  delayMs = 0,
): MorphTuning {
  return { ax, ay, w, h, r, content, contentDelayMs, staggerMs, blur, contentScale, delayMs };
}

/** Open and close tuned separately: a close is not an open played backwards. Labelled in TABLE_BASIS. */
export const MORPHS: Readonly<
  Record<MorphKind, { readonly open: MorphTuning; readonly close: MorphTuning }>
> = {
  menu: {
    open: tuning(
      [0.3, 0.78],
      [0.3, 0.74],
      [0.22, 0.8],
      [0.26, 0.8],
      [0.3, 1],
      [0.24, 1],
      50,
      14,
      8,
      0.94,
    ),
    close: tuning([0.24, 1], [0.24, 1], [0.24, 1], [0.2, 1], [0.24, 1], [0.12, 1], 0, 0, 6, 0.96),
  },
  sheet: {
    open: tuning(
      [0.3, 0.9],
      [0.46, 1],
      [0.24, 0.76],
      [0.42, 0.8],
      [0.36, 1],
      [0.28, 1],
      40,
      12,
      10,
      0.96,
    ),
    close: tuning([0.3, 1], [0.3, 1], [0.3, 0.95], [0.28, 1], [0.28, 1], [0.14, 1], 0, 0, 8, 0.97),
  },
  pill: {
    open: tuning(
      [0.3, 0.9],
      [0.3, 0.9],
      [0.34, 0.7],
      [0.3, 0.62],
      [0.3, 1],
      [0.26, 1],
      90,
      20,
      6,
      0.92,
    ),
    close: tuning([0.3, 1], [0.3, 1], [0.3, 0.86], [0.3, 0.8], [0.3, 1], [0.12, 1], 0, 0, 5, 0.94),
  },
  blob: {
    open: tuning(
      [0.36, 0.86],
      [0.36, 0.86],
      [0.3, 0.8],
      [0.34, 0.7],
      [0.3, 1],
      [0.2, 1],
      120,
      0,
      6,
      0.9,
      70,
    ),
    close: tuning(
      [0.34, 0.86],
      [0.34, 0.86],
      [0.34, 0.72],
      [0.3, 0.8],
      [0.3, 1],
      [0.22, 1],
      100,
      0,
      6,
      0.9,
      40,
    ),
  },
  search: {
    open: tuning(
      [0.36, 0.72],
      [0.27, 1],
      [0.36, 0.72],
      [0.3, 0.9],
      [0.3, 1],
      [0.24, 1],
      60,
      16,
      6,
      0.97,
    ),
    close: tuning(
      [0.34, 0.86],
      [0.3, 1],
      [0.32, 0.86],
      [0.3, 1],
      [0.3, 1],
      [0.14, 1],
      0,
      0,
      5,
      0.98,
    ),
  },
  minimize: {
    open: tuning(
      [0.34, 0.8],
      [0.34, 0.8],
      [0.3, 0.86],
      [0.36, 0.78],
      [0.3, 1],
      [0.14, 1],
      0,
      0,
      6,
      0.97,
    ),
    close: tuning(
      [0.38, 0.95],
      [0.38, 0.95],
      [0.26, 0.8],
      [0.4, 0.92],
      [0.32, 1],
      [0.26, 1],
      60,
      12,
      8,
      0.97,
    ),
  },
};

/** The calibration tables. */
export type TableName =
  | "PRESS"
  | "BLOOM"
  | "MORPHS"
  | "SHEET_FRAME"
  | "SWIPE_ACTIONS"
  | "STRETCH"
  | "SEGMENT_LENS"
  | "SWITCH_LENS"
  | "CHIP_SELECT";

/** How each table was found, as BASIS labels the single thresholds. Total over the tables. */
export const TABLE_BASIS: Readonly<Record<TableName, Basis>> = {
  PRESS: "measured",
  BLOOM: "tuned",
  MORPHS: "measured",
  SHEET_FRAME: "tuned",
  SWIPE_ACTIONS: "tuned",
  STRETCH: "tuned",
  SEGMENT_LENS: "measured",
  SWITCH_LENS: "tuned",
  CHIP_SELECT: "tuned",
};
