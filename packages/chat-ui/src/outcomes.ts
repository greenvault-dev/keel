import type { Label } from "@keel-kit/copy";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { word } from "./shared.ts";

/** Something a person can press, and what it says when that did not work. */
export interface Runnable {
  id: string;
  /** What the place says once it has worked. From then on it offers nothing. */
  done?: Label;
  /** Resolves to nothing when it worked, or to the reason it did not. */
  run(this: void): Label | void | Promise<Label | void>;
}
/** What came of the actions of one place, for as long as the app says the same about it. */
interface Outcome {
  /** What the app said. An action that still runs belongs to the place whatever the app says meanwhile. */
  words?: string;
  busy?: string;
  failure?: Label;
  done?: Label | undefined;
}
export interface PlaceState {
  busy?: string;
  failure?: Label;
  done?: Label | undefined;
  /** Runs one action. While one runs, no other starts. */
  press(this: void, action: Runnable): void;
}

/** One set of places with actions, by id. */
export function createOutcomes(): (id: string, words: string) => PlaceState {
  // Kept outside the rows, because a row that scrolls away is unmounted.
  const outcomes = new Map<string, Outcome>(),
    listeners = new Set<() => void>();
  function put(id: string, outcome: Outcome) {
    outcomes.set(id, outcome);
    for (const cb of listeners) cb();
  }
  function subscribe(cb: () => void) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }
  async function run(id: string, said: { readonly current: string }, action: Runnable) {
    const before = said.current;
    put(id, { busy: action.id });
    let failure: Label | void;
    try {
      failure = await action.run();
    } catch {
      failure = word("actionFailed");
    }
    // The words the app has put there while the action ran say what came of it. A failure still needs its reason.
    put(id, failure ? { words: said.current, failure } : { words: before, done: action.done });
  }
  return function usePlaceState(id, words) {
    const latest = useRef(words);
    latest.current = words;
    const snapshot = useCallback(() => outcomes.get(id), [id]);
    const kept = useSyncExternalStore(subscribe, snapshot, snapshot);
    useEffect(() => {
      // The app can come back to earlier words, such as after a redo. What came of the row before is over then.
      if (kept?.words !== undefined && kept.words !== words) outcomes.delete(id);
    }, [kept, words, id]);
    const { busy, failure, done }: Outcome =
      kept && (kept.busy !== undefined || kept.words === words) ? kept : {};
    return {
      ...(busy !== undefined && { busy }),
      ...(failure && { failure }),
      ...(done && { done }),
      press(action) {
        if (outcomes.get(id)?.busy === undefined) void run(id, latest, action);
      },
    };
  };
}
