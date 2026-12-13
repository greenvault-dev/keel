// ui-contracts/testing/highlighter (neutral): a Highlighter that records its calls and keeps the highlight
// for its time on a Clock.

import type { Cancel, Clock } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import type { AnchorRef } from "../anchor.ts";
import type { Highlighter } from "../seams.ts";

export interface HighlighterCall {
  readonly op: "highlight" | "scrollTo";
  readonly anchor: AnchorRef;
  readonly ms?: number;
}

export interface RecordingHighlighter extends Highlighter {
  readonly calls: readonly HighlighterCall[];
  /** The anchors highlighted now. */
  highlighted(): readonly AnchorRef[];
}

/**
 * A Highlighter that records every call. A highlight lasts its ms on `clock` (default: a fake clock nobody
 * advances, so it lasts), and a repeated highlight restarts it.
 */
export function recordingHighlighter(o?: { readonly clock?: Clock }): RecordingHighlighter {
  const clock = o?.clock ?? fakeClock();
  const calls: HighlighterCall[] = [];
  // By id: two refs a renderer made for the same anchor point at the same thing.
  const timers = new Map<string, { readonly anchor: AnchorRef; readonly cancel: Cancel }>();
  return {
    calls,
    highlighted: () => [...timers.values()].map((t) => t.anchor),
    highlight(anchor, ms) {
      calls.push({ op: "highlight", anchor, ms });
      timers.get(anchor.id)?.cancel();
      const cancel = clock.setTimeout(() => {
        timers.delete(anchor.id);
      }, ms);
      timers.set(anchor.id, { anchor, cancel });
    },
    scrollTo(anchor) {
      calls.push({ op: "scrollTo", anchor });
    },
  };
}
