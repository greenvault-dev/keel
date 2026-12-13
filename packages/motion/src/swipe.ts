// The swipe-row reducer as a pure function. The caller feeds pointer events; swipeStep returns the
// next state and the effects to perform: claim the gesture, move the row on a spring, play a
// haptic, commit an action. Pointer capture and the spring driver stay in the renderer. A side
// whose edge does not arm (an action that needs confirmation) tracks like any side but never arms
// or commits, and a release settles at rest.

import { InvariantError } from "@keel-kit/result/invariant";
import {
  GESTURE_SLOP,
  SPRINGS,
  SWIPE_ARM,
  SWIPE_ARMED_GAP,
  SWIPE_CLOSE_V,
  SWIPE_DEAD_ZONE,
  SWIPE_DISARM,
  SWIPE_FLING_FROM,
  SWIPE_FLING_V,
  SWIPE_LOCK_DEG,
  SWIPE_OPEN_MIN,
  SWIPE_RUBBER_BARE,
  SWIPE_RUBBER_PAST,
} from "./calibration.ts";
import { finite, known } from "./closed.ts";
import { rubberBand } from "./physics.ts";
import { round4 } from "./round.ts";
import type { HapticKind } from "./seams.ts";
import type { SpringParams } from "./spring.ts";

/** The sides a row swipes open on. lead: the row moves toward positive x; trail: toward negative x. */
export const SWIPE_SIDES = ["lead", "trail"] as const;
export type SwipeSide = (typeof SWIPE_SIDES)[number];
Object.freeze(SWIPE_SIDES); // a closed set no importer may change

export type SwipePhase =
  | "idle"
  | "undecided"
  | "tracking"
  | "armed"
  | "open"
  | "settling"
  | "committed";

/** One side's actions, as plain numbers and booleans. */
export interface SwipeSideGeometry {
  /** Offset (px) at which the open actions rest. */
  readonly rest: number;
  /**
   * Whether a full swipe arms and commits the edge action. Either way the row tracks 1:1 up to
   * SWIPE_ARMED_GAP short of the width and rubber-bands past it; false never arms or commits, so a
   * release settles at rest (an action that needs confirmation).
   */
  readonly edge: boolean;
}

export interface SwipeGeometry {
  /**
   * The row's width (px). Until it is measured (0, negative or not finite) no edge arms or commits:
   * the row only tracks, rubber-bands and opens.
   */
  readonly width: number;
  /** A side without actions is omitted; it only rubber-bands. */
  readonly lead?: SwipeSideGeometry;
  readonly trail?: SwipeSideGeometry;
}

export interface SwipeState {
  readonly phase: SwipePhase;
  /** The side that is open, being dragged or settling. */
  readonly side: SwipeSide | null;
  /** Signed offset the row rests at, or settles toward. */
  readonly offset: number;
  /** The phase a gesture returns to when it turns out not to be a swipe. */
  readonly from: "idle" | "open" | "settling";
  readonly startX: number;
  readonly startY: number;
  /** The offset the drag grew from: 0 from rest, the shown offset for an open or moving row. */
  readonly base: number;
  /** The finger-driven offset before it is constrained. */
  readonly raw: number;
  /** The finger's horizontal travel since it went down. */
  readonly travel: number;
  /** The row is still catching up with an arm jump. */
  readonly jumping: boolean;
}

export const SWIPE_IDLE: SwipeState = {
  phase: "idle",
  side: null,
  offset: 0,
  from: "idle",
  startX: 0,
  startY: 0,
  base: 0,
  raw: 0,
  travel: 0,
  jumping: false,
};

const SWIPE_EVENT_KINDS = [
  "down",
  "move",
  "up",
  "cancel",
  "close",
  "settled",
  "reset",
] as const satisfies readonly SwipeEvent["kind"][];

/** `shown` is the row's displayed offset right now (its spring's value). */
export type SwipeEvent =
  | { readonly kind: "down"; readonly x: number; readonly y: number }
  | { readonly kind: "move"; readonly x: number; readonly y: number; readonly shown: number }
  | { readonly kind: "up"; readonly vx: number; readonly shown: number }
  /** The pointer was taken away (scroll, system gesture). */
  | { readonly kind: "cancel" }
  /** Close from outside: a tap elsewhere, another row opening. */
  | { readonly kind: "close" }
  /** The settle spring came to rest. */
  | { readonly kind: "settled" }
  /** The committed action is done; the row returns to rest at 0. */
  | { readonly kind: "reset" };

export type SwipeEffect =
  /** The gesture is a swipe: capture the pointer, cancel the press, close other rows. */
  | { readonly kind: "claim" }
  /** Move the row toward `to` on the spring while the finger is down. */
  | { readonly kind: "follow"; readonly to: number; readonly spring: SpringParams }
  /** Settle the row at `to` on the spring, starting at the release velocity. */
  | {
      readonly kind: "settle";
      readonly to: number;
      readonly spring: SpringParams;
      readonly velocity: number;
    }
  | { readonly kind: "haptic"; readonly haptic: HapticKind }
  /** Run the side's edge action. */
  | { readonly kind: "commit"; readonly side: SwipeSide };

export interface SwipeStepResult {
  readonly state: SwipeState;
  readonly effects: readonly SwipeEffect[];
}

const sideOf = (x: number): SwipeSide | null => (x > 0 ? "lead" : x < 0 ? "trail" : null);

/** A width the arm point and the fling travel can be measured against. */
const measured = (width: number): boolean => Number.isFinite(width) && width > 0;

/** The offset a row shows for a finger-driven abs: 1:1 up to the armed offset, then banded. */
function constrain(abs: number, has: boolean, width: number): number {
  if (!has) return Math.abs(rubberBand(abs, SWIPE_RUBBER_BARE));
  if (!measured(width)) return abs;
  const max = Math.max(0, width - SWIPE_ARMED_GAP);
  return abs > max ? max + Math.abs(rubberBand(abs - max, SWIPE_RUBBER_PAST)) : abs;
}

const none = (state: SwipeState): SwipeStepResult => ({ state, effects: [] });

function settleTo(
  s: SwipeState,
  phase: "settling" | "committed",
  side: SwipeSide | null,
  to: number,
  spring: SpringParams,
  velocity: number,
  extra: readonly SwipeEffect[] = [],
): SwipeStepResult {
  return {
    state: { ...s, phase, side, offset: to, from: "idle", jumping: false },
    effects: [...extra, { kind: "settle", to, spring, velocity }],
  };
}

function move(
  s: SwipeState,
  e: { readonly x: number; readonly y: number; readonly shown: number },
  g: SwipeGeometry,
): SwipeStepResult {
  const dx = e.x - s.startX;
  const dy = e.y - s.startY;
  let next = s;
  const effects: SwipeEffect[] = [];
  if (s.phase === "undecided") {
    if (Math.hypot(dx, dy) < GESTURE_SLOP) return none(s);
    const deg = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
    if (deg > SWIPE_LOCK_DEG) return none({ ...s, phase: s.from });
    effects.push({ kind: "claim" });
    // Grabbing an open or moving row: the drag grows from where it is shown.
    next = { ...s, phase: "tracking", base: Math.abs(e.shown) < 0.5 ? 0 : e.shown };
  }
  // From rest the row waits out the dead zone, then tracks 1:1; an open row tracks at once.
  const raw =
    (next.base !== 0
      ? next.base + dx
      : Math.sign(dx) * Math.max(0, Math.abs(dx) - SWIPE_DEAD_ZONE)) + 0;
  const side = sideOf(raw) ?? next.side;
  const abs = Math.abs(raw);
  const spec = side === null ? undefined : g[side];
  const was = next.phase === "armed";
  let armed = false;
  if (spec?.edge === true && measured(g.width)) {
    const armAt = SWIPE_ARM * g.width;
    if (!was && abs >= armAt) armed = true;
    else if (was && !(abs < armAt - SWIPE_DISARM || side !== next.side)) armed = true;
  }
  const tick = armed !== was;
  let shown = constrain(abs, spec !== undefined, g.width);
  if (armed) shown = Math.max(shown, g.width - SWIPE_ARMED_GAP);
  const to = round4(shown * (raw >= 0 ? 1 : -1));
  const jump = tick || next.jumping;
  if (tick) effects.push({ kind: "haptic", haptic: "arm" });
  effects.push({ kind: "follow", to, spring: jump ? SPRINGS.rowJump : SPRINGS.rowTrack });
  return {
    state: {
      ...next,
      phase: armed ? "armed" : "tracking",
      side,
      raw,
      travel: dx,
      jumping: tick || (next.jumping && Math.abs(e.shown - to) > 4),
    },
    effects,
  };
}

function release(s: SwipeState, vx: number, shown: number, g: SwipeGeometry): SwipeStepResult {
  const x = s.raw;
  const side = sideOf(x) ?? s.side;
  const dir = Math.sign(x);
  const spec = side === null ? undefined : g[side];
  if (spec === undefined || side === null || Math.abs(shown) < SWIPE_OPEN_MIN) {
    return settleTo(s, "settling", null, 0, SPRINGS.rowClose, vx);
  }
  const edge = spec.edge && measured(g.width);
  const fling =
    edge &&
    Math.abs(vx) >= SWIPE_FLING_V &&
    Math.sign(vx) === dir &&
    Math.sign(s.travel) === dir &&
    Math.abs(s.travel) >= SWIPE_FLING_FROM * g.width;
  if ((s.phase === "armed" && edge) || fling) {
    return settleTo(s, "committed", side, dir * g.width, SPRINGS.rowCommit, vx, [
      { kind: "haptic", haptic: "commit" },
      { kind: "commit", side },
    ]);
  }
  if ((Math.sign(vx) === -dir && Math.abs(vx) > SWIPE_CLOSE_V) || Math.abs(x) < SWIPE_OPEN_MIN) {
    return settleTo(s, "settling", null, 0, SPRINGS.rowClose, vx);
  }
  return settleTo(s, "settling", side, dir * spec.rest, SPRINGS.rowOpen, vx);
}

/**
 * The event, checked before any state is read: an unknown kind, or a coordinate, offset or velocity
 * that is not finite, throws InvariantError naming it rather than reaching the row's state and effects.
 */
function check(e: SwipeEvent): void {
  known(SWIPE_EVENT_KINDS, e.kind, "swipe event kind");
  if (e.kind === "down" || e.kind === "move") {
    finite(e.x, `swipe ${e.kind} x`);
    finite(e.y, `swipe ${e.kind} y`);
  }
  if (e.kind === "move" || e.kind === "up") finite(e.shown, `swipe ${e.kind} shown`);
  if (e.kind === "up") finite(e.vx, "swipe up vx");
}

/**
 * Advances a swipe row by one event. Events that do not apply to the phase change nothing. An
 * unknown event kind or a non-finite number in the event throws InvariantError.
 */
export function swipeStep(s: SwipeState, e: SwipeEvent, g: SwipeGeometry): SwipeStepResult {
  check(e);
  switch (e.kind) {
    case "down":
      if (s.phase !== "idle" && s.phase !== "open" && s.phase !== "settling") return none(s);
      return none({
        ...s,
        phase: "undecided",
        from: s.phase,
        startX: e.x,
        startY: e.y,
        base: 0,
        raw: 0,
        travel: 0,
        jumping: false,
      });
    case "move":
      if (s.phase !== "undecided" && s.phase !== "tracking" && s.phase !== "armed") return none(s);
      return move(s, e, g);
    case "up":
      if (s.phase === "undecided") return none({ ...s, phase: s.from });
      if (s.phase !== "tracking" && s.phase !== "armed") return none(s);
      return release(s, e.vx, e.shown, g);
    case "cancel":
      if (s.phase === "undecided") return none({ ...s, phase: s.from });
      if (s.phase !== "tracking" && s.phase !== "armed") return none(s);
      return settleTo(s, "settling", null, 0, SPRINGS.rowClose, 0);
    case "close":
      if (s.phase !== "open" && s.phase !== "settling") return none(s);
      if (s.offset === 0) return none(s);
      return settleTo(s, "settling", null, 0, SPRINGS.rowTapClose, 0);
    case "settled":
      if (s.phase !== "settling") return none(s);
      return none({ ...s, phase: s.offset === 0 ? "idle" : "open" });
    case "reset":
      return s.phase === "committed" ? none(SWIPE_IDLE) : none(s);
    default: {
      const unknown: never = e;
      throw new InvariantError(`unknown swipe event kind ${JSON.stringify(unknown)}`);
    }
  }
}
