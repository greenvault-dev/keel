// agent-contract/testing/messages-client (neutral): a MessagesClient that replays recorded streams, one per
// stream() call, and passes messagesClientContract. Another one answers from a script, for a demo or an example
// that runs without a model.
import { type Clock, type IdSource, type Json, sleep } from "@keel-kit/base";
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

/**
 * What a script knows of the conversation: what the person asked last, and what the tools answered since. One message
 * may hold several: the results of tools come first and the last text is the latest request.
 */
export interface ScriptedTurn {
  prompt: string;
  results: readonly { text: string; failed: boolean }[];
  request: MessagesRequest;
}
/** One step of the answer. With `call` the script is asked again once the tool has answered. */
export interface ScriptedStep {
  say?: string;
  /** The tool goes by its own name, without the server in front of it. */
  call?: { tool: string; input: Json };
  /** How long the model thinks before this step. */
  waitMs?: number;
}

function field(v: Json | undefined, key: string): Json | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? v[key] : undefined;
}
/** The text of a message or of a tool's answer, which is a string or a list of blocks. */
function textOf(content: Json | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => field(block, "text"))
    .filter((text) => typeof text === "string")
    .join("\n");
}
function scriptedTurn(request: MessagesRequest): ScriptedTurn {
  let prompt = "",
    results: { text: string; failed: boolean }[] = [];
  for (const message of request.messages) {
    if (field(message, "role") !== "user") continue;
    const content = field(message, "content");
    const blocks: Json[] = Array.isArray(content)
      ? content
      : [{ type: "text", text: content ?? "" }];
    const answers = blocks.filter((block) => field(block, "type") === "tool_result");
    for (const block of answers)
      results.push({
        text: textOf(field(block, "content")),
        failed: field(block, "is_error") === true,
      });
    const said = blocks.findLast((block) => field(block, "type") === "text");
    if (said === undefined && answers.length) continue;
    prompt = textOf([said ?? null]);
    results = [];
  }
  return { prompt, results, request };
}

/** A model that asks `script` for every step and says its words one at a time. */
export function scriptedMessagesClient(
  script: (turn: ScriptedTurn) => ScriptedStep,
  o: { clock: Clock; ids: IdSource; wordMs?: number },
): MessagesClient {
  const { clock, ids, wordMs = 0 } = o;
  return {
    async *stream(request, signal) {
      const { say = "", call, waitMs = 0 } = script(scriptedTurn(request));
      await sleep(waitMs, { clock, signal });
      for (const text of say ? say.split(/(?<=\s)/) : []) {
        if (wordMs) await sleep(wordMs, { clock, signal });
        if (signal.aborted) break;
        yield { type: "text_delta", index: 0, text };
      }
      if (signal.aborted) {
        yield errorChunk("aborted", "the request was aborted");
        return;
      }
      const content: Json[] = say ? [{ type: "text", text: say }] : [];
      if (call) {
        const { tool, input } = call,
          id = ids.next();
        const name = request.tools?.find((t) => t.name.endsWith("__" + tool))?.name ?? tool;
        yield { type: "tool_use", index: content.length, id, name, input };
        content.push({ type: "tool_use", id, name, input });
      }
      yield {
        type: "done",
        stopReason: call ? "tool_use" : "end_turn",
        usage: {},
        message: { role: "assistant", content },
      };
    },
  };
}
