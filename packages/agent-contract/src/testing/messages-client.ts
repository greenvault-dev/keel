// agent-contract/testing/messages-client (neutral): a MessagesClient that replays recorded streams, one per
// stream() call, and passes messagesClientContract.
import { invariant } from "@keel-kit/result";
import {
  isTerminalChunk,
  type MessagesChunk,
  MessagesChunkSchema,
  type MessagesClient,
  MessagesFailures,
  type MessagesRequest,
} from "../messages.ts";

/**
 * One recorded step: its chunks, ending with exactly one `done` or `error`, and what the request must name.
 * With `untilAbort`, the chunks hold no terminal chunk: the stream yields them, then waits until the signal
 * aborts and ends with `aborted`, as a model that is still answering when the person interrupts.
 */
export interface RecordedStream {
  chunks: readonly MessagesChunk[];
  untilAbort?: boolean;
  expect?: { model?: string };
}

/** The client and every request it was given, in order. */
export interface RecordedMessagesClient extends MessagesClient {
  readonly requests: readonly MessagesRequest[];
}

const errorChunk = (kind: "aborted" | "invalid", message: string): MessagesChunk => ({
  type: "error",
  error:
    kind === "aborted"
      ? MessagesFailures.toWire(MessagesFailures.make("aborted", message))
      : MessagesFailures.toWire(MessagesFailures.make("invalid", message, { status: 400 })),
});

/** Resolves once `signal` aborts, at once when it already has. */
function whenAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * Replays `fixtures` in order, one per stream() call. An abort ends the stream with an `aborted` error: one
 * already aborted at the call wins over everything else, and the signal is checked again before each chunk. A request whose model differs from `expect.model`, or a call after the
 * fixtures ran out, gets one `invalid` error (status 400). A fixture that breaks the terminal rule or a chunk
 * that fails MessagesChunkSchema is a bug in the test and throws an InvariantError here, at creation.
 */
export function recordedMessagesClient(
  fixtures: readonly RecordedStream[],
): RecordedMessagesClient {
  fixtures.forEach((f, i) => {
    const last = f.chunks.at(-1);
    if (f.untilAbort === true)
      invariant(
        !f.chunks.some(isTerminalChunk),
        `recorded stream ${i} waits until the abort, so it holds no done or error chunk`,
      );
    else {
      invariant(
        last !== undefined && isTerminalChunk(last),
        `recorded stream ${i} must end with a done or error chunk`,
      );
      invariant(
        f.chunks.filter(isTerminalChunk).length === 1,
        `recorded stream ${i} has more than one terminal chunk`,
      );
    }
    for (const c of f.chunks)
      invariant(MessagesChunkSchema.safeParse(c).success, `recorded stream ${i} has a bad chunk`);
  });
  const requests: MessagesRequest[] = [];
  let next = 0;
  return {
    requests,
    stream(req, signal) {
      requests.push(req);
      const fixture = fixtures[next];
      next += 1;
      async function* play(): AsyncGenerator<MessagesChunk> {
        if (signal.aborted) {
          yield errorChunk("aborted", "the request was aborted");
          return;
        }
        if (fixture === undefined) {
          yield errorChunk("invalid", "no recorded stream left");
          return;
        }
        const model = fixture.expect?.model;
        if (model !== undefined && model !== req.model) {
          yield errorChunk("invalid", `the recording expects model ${model}`);
          return;
        }
        for (const chunk of fixture.chunks) {
          if (signal.aborted) {
            yield errorChunk("aborted", "the request was aborted");
            return;
          }
          yield chunk;
        }
        if (fixture.untilAbort === true) {
          await whenAborted(signal);
          yield errorChunk("aborted", "the request was aborted");
        }
      }
      return play();
    },
  };
}
