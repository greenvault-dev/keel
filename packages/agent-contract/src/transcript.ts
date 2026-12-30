// agent-contract/transcript (neutral): the one fold from log rows to a session transcript.
import type { LogRow } from "@keel-kit/event-log/feed";
import type { AgentEventBody } from "./events.ts";
import { agentEventTypes } from "./events.ts";
import { createFold, type Transcript } from "./fold.ts";
import type { Ending } from "./sets.ts";

export {
  emptyTranscript,
  type ItemRequest,
  neverRan,
  type Transcript,
  type TranscriptEntry,
  type TranscriptExit,
  type TranscriptItem,
  type TranscriptNotice,
  type TranscriptRequest,
  type TranscriptTurn,
} from "./fold.ts";
export { stepsOf } from "./steps.ts";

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
 * ends cancelled, and `lost` unless a request about it shows that it never ran. A session_ready that repeats the handle the transcript holds, with no session_exited
 * before it, is a new session of that handle after the old one died without a word: it ends what the old
 * one left open the same way, the turn failed without an error. Such a turn, and one that a resumable crash
 * ended, has the reason `lost`.
 */
export function applyEvents(t: Transcript, rows: readonly LogRow<unknown>[]): Transcript {
  return fold(t, rows);
}

/**
 * How the last answer ended, or undefined when it completed, when one is open and when there was none.
 *
 * - `stopped`: a person stopped it, or the app stopped its session.
 * - `interrupted`: the host or the engine went away in the middle, and the conversation can go on.
 * - `limit`: a limit the app set let it go no further.
 * - `failed`: anything else. The turn's `error` may say more.
 *
 * It describes the answer and not the process, which `phase` does: a session that has started again after a crash is
 * idle, and its last answer still reads `interrupted`. Of a host that died without a word nothing is known
 * until the session starts again or a session_exited is written for it, so until then its answer is open.
 */
export function endingOf(t: Transcript): Ending | undefined {
  const turn = t.lastTurn;
  if (t.openTurn !== undefined || turn?.outcome === undefined || turn.outcome === "completed")
    return undefined;
  if (turn.reason === "limit") return "limit";
  if (turn.reason === "lost") return "interrupted";
  return turn.outcome === "interrupted" ? "stopped" : "failed";
}
