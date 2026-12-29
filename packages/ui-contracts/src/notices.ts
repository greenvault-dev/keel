// The one toast on screen. A newer toast evicts the shown one, whose owner is told; a toast times out after
// NOTICE_MS, and its timer pauses while the pointer is over it, focus is inside or a layer covers it. Every exit the
// owner did not make itself (eviction, timeout, the person's dismissal) reaches the owner as a dismiss effect. Pure:
// (state, event) -> { state, effects }. The reducer reads no clock: events carry the renderer's clock reading as
// `now`, and timers are effects the renderer schedules on its Clock. Inline and banner notices have no timer and no slot.

import { InvariantError } from "@keel-kit/result/invariant";
import { freezeAll } from "./frozen.ts";
import { checkCount, checkFlag, checkSlot, checkStep } from "./reducer-input.ts";

/** How long a toast stays: 5 s, or 10 s with an action, which has to be found and reached (an Undo offer). */
export const NOTICE_MS = { standard: 5000, action: 10000 } as const;

/** What pauses a toast's timer: the pointer over it, focus inside it, or a layer that covers its place. */
export const NOTICE_HOLDS = ["hover", "focus", "covered"] as const;
export type NoticeHold = (typeof NOTICE_HOLDS)[number];

export interface ShownNotice {
  readonly id: string;
  /** How long it stays, or null: until it is dismissed. */
  readonly ms: number | null;
  /** The timer runs only while armed (an Undo may show before its action is ready). */
  readonly armed: boolean;
  readonly holds: readonly NoticeHold[];
  /** While the timer runs: when it fires. */
  readonly deadline: number | null;
  /** While the timer runs: its token, which its "timeout" event carries back. */
  readonly timer: number | null;
  /** The time left, kept while the timer is paused. */
  readonly remaining: number | null;
}

export interface NoticeState {
  readonly shown: ShownNotice | null;
  /** The last timer token handed out; each timer effect takes the next one. */
  readonly timers: number;
}

export const NOTICE_NONE: NoticeState = { shown: null, timers: 0 };

/** Every notice event names its toast. */
const NOTICE_EVENTS_WITH_ID = ["show", "arm", "hold", "timeout", "dismiss", "close"] as const;

export type NoticeEvent =
  /**
   * A toast asks for the slot. `ms`: its own duration, null to stay until dismissed; absent, NOTICE_MS by
   * `action`. Showing the shown id again restarts it without an eviction.
   */
  | {
      readonly type: "show";
      readonly id: string;
      readonly now: number;
      /** It offers something to press. */
      readonly action?: boolean;
      readonly ms?: number | null;
      readonly armed?: boolean;
    }
  /** The toast's timer may start. */
  | { readonly type: "arm"; readonly id: string; readonly now: number }
  /** The pointer entered or left it, focus moved in or out, or a layer covers its place. */
  | {
      readonly type: "hold";
      readonly id: string;
      readonly hold: NoticeHold;
      readonly on: boolean;
      readonly now: number;
    }
  /**
   * A timer the reducer asked for fired, with the token its effect carried. A timeout of an earlier timer (one
   * already cancelled or replaced, delivered late) is ignored.
   */
  | { readonly type: "timeout"; readonly id: string; readonly timer: number }
  /** The person dismissed the toast (its close control, a swipe, Escape): its owner is told. */
  | { readonly type: "dismiss"; readonly id: string }
  /** The toast's owner closed it; the owner is not told. */
  | { readonly type: "close"; readonly id: string };

export type NoticeEffect =
  /** Schedule (or reschedule) this toast's one timer; fire a "timeout" event with `timer` after ms. */
  | { readonly type: "timer"; readonly id: string; readonly ms: number; readonly timer: number }
  /** Cancel this toast's timer. */
  | { readonly type: "cancel-timer"; readonly id: string }
  /**
   * Tell this toast's owner it left (onDismiss): a newer toast evicted it, it timed out, or the person
   * dismissed it.
   */
  | {
      readonly type: "dismiss";
      readonly id: string;
      readonly reason: NoticeDismissReason;
    };

/** Why a toast's owner is told it left: a newer toast evicted it, it timed out, or the person dismissed it. */
export const NOTICE_DISMISS_REASONS = ["evicted", "timeout", "person"] as const;
export type NoticeDismissReason = (typeof NOTICE_DISMISS_REASONS)[number];

export interface NoticeStep {
  readonly state: NoticeState;
  readonly effects: readonly NoticeEffect[];
}

/** A value for an error message: a string quoted, so "3000" does not read as the number 3000. */
function quoted(value: unknown): string {
  return typeof value === "number" ? String(value) : (JSON.stringify(value) ?? String(value));
}

function checkTime(value: number, what: string): void {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new InvariantError(`noticeReducer: ${what} ${quoted(value)} is not a finite number`);
}

/** Starts or pauses the timer to match the notice's arming and holds; a new timer takes the next token. */
function settle(n: ShownNotice, now: number, timers: number): NoticeStep {
  const runs = n.ms !== null && n.armed && n.holds.length === 0;
  if (runs && n.deadline === null) {
    const left = n.remaining ?? n.ms ?? 0;
    const timer = timers + 1;
    return {
      state: { shown: { ...n, deadline: now + left, remaining: left, timer }, timers: timer },
      effects: [{ type: "timer", id: n.id, ms: left, timer }],
    };
  }
  if (!runs && n.deadline !== null) {
    // A clock that stepped back (a wall clock corrected by NTP) never leaves more than the timer started with.
    const started = n.remaining ?? n.ms ?? 0;
    const remaining = Math.min(started, Math.max(0, n.deadline - now));
    return {
      state: {
        shown: { ...n, deadline: null, remaining, timer: null },
        timers,
      },
      effects: [{ type: "cancel-timer", id: n.id }],
    };
  }
  return { state: { shown: n, timers }, effects: [] };
}

/** The slot emptied: the shown toast's timer cancelled, if it ran, then the owner told when asked. */
function leave(s: NoticeState, shown: ShownNotice, reason: NoticeDismissReason | null): NoticeStep {
  const effects: NoticeEffect[] = [];
  if (shown.deadline !== null) effects.push({ type: "cancel-timer", id: shown.id });
  if (reason !== null) effects.push({ type: "dismiss", id: shown.id, reason });
  return { state: { shown: null, timers: s.timers }, effects };
}

/**
 * One step of the toast slot. A state or event that is not an object, a state without its shown slot or timer
 * counter, an event of unknown type, an id that is not a non-empty string, an unknown hold, a time that is not a
 * finite number, a bad duration or a flag (action, armed, on) that is not a boolean, from an untyped
 * caller, throws InvariantError.
 */
export function noticeReducer(s: NoticeState, e: NoticeEvent): NoticeStep {
  checkStep("noticeReducer", s, e, NOTICE_EVENTS_WITH_ID);
  checkSlot("noticeReducer", "shown", s.shown);
  checkCount("noticeReducer", "timers", s.timers);
  const shown = s.shown;
  switch (e.type) {
    case "show": {
      checkTime(e.now, "now");
      checkFlag("noticeReducer", "action", e.action);
      checkFlag("noticeReducer", "armed", e.armed);
      const ms =
        e.ms === undefined ? (e.action === true ? NOTICE_MS.action : NOTICE_MS.standard) : e.ms;
      if (ms !== null && (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0))
        throw new InvariantError(
          `noticeReducer: duration ${quoted(ms)} is not a finite, non-negative number of ms`,
        );
      const effects: NoticeEffect[] = [];
      if (shown !== null) {
        if (shown.deadline !== null) effects.push({ type: "cancel-timer", id: shown.id });
        if (shown.id !== e.id) effects.push({ type: "dismiss", id: shown.id, reason: "evicted" });
      }
      const fresh: ShownNotice = {
        id: e.id,
        ms,
        armed: e.armed ?? true,
        holds: shown?.id === e.id ? shown.holds : [],
        deadline: null,
        remaining: null,
        timer: null,
      };
      const next = settle(fresh, e.now, s.timers);
      return { state: next.state, effects: [...effects, ...next.effects] };
    }
    case "arm": {
      checkTime(e.now, "now");
      if (shown?.id !== e.id || shown.armed) return { state: s, effects: [] };
      return settle({ ...shown, armed: true }, e.now, s.timers);
    }
    case "hold": {
      checkTime(e.now, "now");
      if (!(NOTICE_HOLDS as readonly unknown[]).includes(e.hold))
        throw new InvariantError(
          `noticeReducer: hold ${quoted(e.hold)} is not one of ${NOTICE_HOLDS.join(", ")}`,
        );
      checkFlag("noticeReducer", "on", e.on, false);
      if (shown?.id !== e.id) return { state: s, effects: [] };
      const others = shown.holds.filter((h) => h !== e.hold);
      const holds = e.on ? [...others, e.hold] : others;
      return settle({ ...shown, holds }, e.now, s.timers);
    }
    case "timeout":
      if (shown?.id !== e.id || shown.timer === null || shown.timer !== e.timer)
        return { state: s, effects: [] };
      return {
        state: { shown: null, timers: s.timers },
        effects: [{ type: "dismiss", id: e.id, reason: "timeout" }],
      };
    case "dismiss":
      if (shown?.id !== e.id) return { state: s, effects: [] };
      return leave(s, shown, "person");
    case "close":
      if (shown?.id !== e.id) return { state: s, effects: [] };
      return leave(s, shown, null);
    default: {
      const unknown: unknown = (e as { readonly type: unknown }).type;
      throw new InvariantError(`noticeReducer: unknown event ${JSON.stringify(unknown)}`);
    }
  }
}

freezeAll(NOTICE_MS, NOTICE_HOLDS, NOTICE_DISMISS_REASONS, NOTICE_NONE, NOTICE_EVENTS_WITH_ID);
