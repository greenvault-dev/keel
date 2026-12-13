// lifecycle/testing/process (neutral): the fake process seam. Signals are delivered by the test; exit is
// recorded. It models the platform: a once handler is removed when it runs, a signal that finds no
// handler ends the process, and nothing reaches an ended process.

import type { ProcessSurface, ShutdownSignal } from "../vocabulary.ts";

/** How a process ended: through exit(code), or by a signal no handler took. */
export type ProcessEnd =
  | { readonly kind: "exit"; readonly code: number }
  | { readonly kind: "signal"; readonly signal: ShutdownSignal };

export interface FakeProcess extends ProcessSurface {
  /** Delivers sig: runs and removes every once handler for it, or ends the process when there is none. */
  emit(sig: ShutdownSignal): void;
  /** Every exit code requested, in order, the ones after the first included. */
  readonly exits: readonly number[];
  /** How the process ended, or undefined while it runs. */
  readonly ended: ProcessEnd | undefined;
  /** The handlers waiting for sig. */
  handlers(sig: ShutdownSignal): number;
}

export function fakeProcess(): FakeProcess {
  const waiting = new Map<ShutdownSignal, (() => void)[]>();
  const exits: number[] = [];
  let ended: ProcessEnd | undefined;
  return {
    once(sig, fn) {
      const list = waiting.get(sig) ?? [];
      list.push(fn);
      waiting.set(sig, list);
    },
    exit(code) {
      exits.push(code);
      ended ??= { kind: "exit", code };
    },
    emit(sig) {
      if (ended !== undefined) return;
      const list = waiting.get(sig) ?? [];
      waiting.delete(sig);
      if (list.length === 0) {
        ended = { kind: "signal", signal: sig };
        return;
      }
      for (const fn of list) fn();
    },
    get exits() {
      return [...exits];
    },
    get ended() {
      return ended;
    },
    handlers: (sig) => waiting.get(sig)?.length ?? 0,
  };
}
