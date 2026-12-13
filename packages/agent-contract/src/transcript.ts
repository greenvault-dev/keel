// agent-contract/transcript (neutral): the one fold from log rows to a session transcript.
import type { LogRow } from "@keel-kit/event-log/feed";
import type { AgentEventBody } from "./events.ts";
import { agentEventTypes } from "./events.ts";
import { createFold, type Transcript } from "./fold.ts";

export {
  emptyTranscript,
  type Transcript,
  type TranscriptEntry,
  type TranscriptExit,
  type TranscriptItem,
  type TranscriptNotice,
  type TranscriptRequest,
  type TranscriptTurn,
} from "./fold.ts";

/** One stored agent event as a feed delivers it. */
export type LoggedEvent = LogRow<AgentEventBody>;

const fold = createFold(agentEventTypes);

/**
 * Folds rows into `t` and returns the new transcript; `t` is never changed. Each body is read through
 * agentEventTypes.parseStoredBody(body, v): a row it refuses (another prefix, a tombstone, a malformed
 * body, an unreadable version) is skipped and head still advances. A row with seq <= head is a no-op, and
 * a gap in seq is folded over; a call with no row above head returns `t` itself. Feed every row, foreign
 * ones included; after a feed reset, start again from emptyTranscript(). A session_exited ends what its
 * session left open: each open request closes expired, the open turn ends interrupted (after a stop or an
 * idle stop) or failed (with the exit message as its error), and each tool item without a terminal status
 * ends cancelled. A session_ready that repeats the handle the transcript holds, with no session_exited
 * before it, is a new session of that handle after the old one died without a word: it ends what the old
 * one left open the same way, the turn failed without an error.
 */
export function applyEvents(t: Transcript, rows: readonly LogRow<unknown>[]): Transcript {
  return fold(t, rows);
}
