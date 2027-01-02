// Speech spans from a log of speaking states. Recordings are not required for silences and waits.
import { invariant } from "@keel-kit/result/invariant";
import type { Span, Speech } from "./conversation.ts";

/** One line of a platform's log: from `at` on, this speaker is or is not speaking. */
export interface SpeakingState {
  readonly speaker: string;
  /** Seconds from the start of the conversation. */
  readonly at: number;
  /** False for every other state, such as listening or thinking. */
  readonly speaking: boolean;
}

/**
 * Turns state changes into speech. `speakers` are all speakers the log covers, so that one who never spoke
 * has an empty track. A turn still open at the end closes at `seconds`, the length of the conversation.
 * Without `seconds` its end is not known: the turn is left out and the speech is not complete. Repeated
 * states change nothing.
 */
export function speechFromStates(
  states: readonly SpeakingState[],
  o: { readonly speakers: readonly string[]; readonly seconds?: number },
): Speech {
  let complete = true;
  const stray = states.find(({ speaker }) => !o.speakers.includes(speaker));
  invariant(!stray, `speechFromStates: ${stray?.speaker} is not one of the speakers`);
  const tracks = [...new Set(o.speakers)].map((speaker) => {
    const spans: Span[] = [];
    let from: number | undefined;
    const close = (to: number): void => {
      if (from !== undefined && to > from) spans.push({ from, to });
      from = undefined;
    };
    for (const s of states.filter((x) => x.speaker === speaker).toSorted((a, b) => a.at - b.at)) {
      if (!s.speaking) close(s.at);
      else from ??= s.at;
    }
    if (from !== undefined) {
      if (o.seconds === undefined) complete = false;
      else close(o.seconds);
    }
    return { speaker, spans };
  });
  return { source: "log", complete, tracks };
}
