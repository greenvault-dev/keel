// The kernel's two injected seams, and the one spring driver built on the frame seam.

import { InvariantError } from "@keel-kit/result/invariant";
import { finite } from "./closed.ts";
import {
  isSettled,
  SETTLE_EPS,
  type SpringParams,
  type SpringState,
  stepSpring,
} from "./spring.ts";

/** Frames from the platform: rAF on the web, a frame callback on native. */
export interface FrameScheduler {
  /** ms on the same clock as the frame timestamps; never goes backwards. */
  now(): number;
  /** Runs cb once on the next frame with that frame's timestamp; returns a cancel. */
  request(cb: (tMs: number) => void): () => void;
}

export const HAPTIC_KINDS = ["arm", "commit", "longPress", "selection"] as const;
export type HapticKind = (typeof HAPTIC_KINDS)[number];
Object.freeze(HAPTIC_KINDS); // a closed set no importer may change

/** Device feedback. play never throws: a device without haptics plays nothing. */
export interface Haptics {
  play(kind: HapticKind): void;
}

export interface SpringToOptions {
  /** Starting velocity (units/s); by default the velocity the runner already carries. */
  readonly velocity?: number;
  /** Rest tolerance, as isSettled takes it. */
  readonly eps?: number;
  /** Called once when this target is reached, after the final apply; dropped by a later to, jump or stop. */
  readonly onRest?: () => void;
}

/** One value driven by a spring, one frame at a time. */
export interface SpringRunner {
  readonly value: number;
  readonly velocity: number;
  readonly target: number;
  readonly running: boolean;
  /** Retargets; the velocity carries over unless given. */
  to(target: number, p: SpringParams, o?: SpringToOptions): void;
  /** Places the value at once and stops. */
  jump(x: number): void;
  /** Stops where it is. */
  stop(): void;
}

/** The step of a frame after a stall is capped, so a stalled screen does not leap. */
const MAX_STEP_MS = 64;
/** The first frame after a start steps one 60 Hz frame. */
const FIRST_STEP_MS = 1000 / 60;

/**
 * Drives apply with a spring on the scheduler's frames. Snaps to the target at rest. It starts at x0
 * but does not call apply until the first frame after a to, or a jump: draw x0 yourself. A
 * non-finite x0, target, velocity, jump, response, damping or eps throws InvariantError, and so does a
 * response or eps that is not above 0 or a negative damping, all before anything changes.
 */
export function runSpring(
  scheduler: FrameScheduler,
  apply: (x: number) => void,
  x0: number,
): SpringRunner {
  let state: SpringState = { x: finite(x0, "spring x0"), v: 0 };
  let target = x0;
  let params: SpringParams = [1, 1];
  let eps = SETTLE_EPS;
  let onRest: (() => void) | undefined;
  let cancel: (() => void) | undefined;
  let last: number | undefined;

  const halt = (): void => {
    cancel?.();
    cancel = undefined;
    last = undefined;
  };
  const frame = (t: number): void => {
    cancel = undefined;
    const dt = last === undefined ? FIRST_STEP_MS : Math.min(MAX_STEP_MS, Math.max(0, t - last));
    last = t;
    state = stepSpring(state, target, params, dt);
    if (isSettled(state, target, eps)) {
      state = { x: target, v: 0 };
      last = undefined;
      // Taken before apply: an onRest given by a to() inside apply belongs to that new target.
      const done = onRest;
      onRest = undefined;
      apply(target);
      done?.();
      return;
    }
    // Requested before apply, so a stop or jump inside apply cancels it and a to() inside apply
    // finds the frame already requested instead of starting a second chain.
    cancel = scheduler.request(frame);
    apply(state.x);
  };

  return {
    get value() {
      return state.x;
    },
    get velocity() {
      return state.v;
    },
    get target() {
      return target;
    },
    get running() {
      return cancel !== undefined;
    },
    to(next, p, o) {
      finite(next, "spring target");
      if (o?.velocity !== undefined) finite(o.velocity, "spring velocity");
      const [response, damping] = p;
      if (finite(response, "spring response") <= 0) {
        throw new InvariantError(`spring response must be greater than 0, got ${response}`);
      }
      if (finite(damping, "spring damping") < 0) {
        throw new InvariantError(`spring damping must not be negative, got ${damping}`);
      }
      const nextEps = o?.eps ?? SETTLE_EPS;
      if (finite(nextEps, "spring eps") <= 0) {
        throw new InvariantError(`spring eps must be greater than 0, got ${nextEps}`);
      }
      target = next;
      params = p;
      eps = nextEps;
      onRest = o?.onRest;
      if (o?.velocity !== undefined) state = { x: state.x, v: o.velocity };
      cancel ??= scheduler.request(frame);
    },
    jump(x) {
      finite(x, "spring jump");
      halt();
      onRest = undefined;
      state = { x, v: 0 };
      target = x;
      apply(x);
    },
    stop() {
      halt();
      onRest = undefined;
      state = { x: state.x, v: 0 };
      target = state.x;
    },
  };
}
