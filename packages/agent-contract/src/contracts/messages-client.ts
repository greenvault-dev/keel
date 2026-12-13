// messagesClientContract: the terminal rule, abort, failures and usage, for any MessagesClient.
import { type Contract, defineContract } from "@keel-kit/contract-kit";
import {
  isTerminalChunk,
  type MessagesChunk,
  MessagesChunkSchema,
  type MessagesClient,
  type MessagesFailure,
  MessagesFailures,
  type MessagesRequest,
} from "../messages.ts";
import { UsageSchema } from "../schemas.ts";
import { ConformanceError, check, show } from "./support.ts";

/**
 * What the subject is prepared to answer: `reply` a text reply; `tool_use` a reply that calls one of the
 * request's tools; `failure` a failure of kind `failure`; `abort_mid_stream` a reply that yields its first
 * chunk and then waits (its transport hangs until the signal aborts), so the contract's abort lands while
 * the client awaits the next chunk; a reply that hands over its chunks without waiting never exercises
 * that abort; `abort_before` any reply, asked with an aborted signal.
 */
export const MESSAGES_SCENARIOS: readonly [
  "reply",
  "tool_use",
  "failure",
  "abort_mid_stream",
  "abort_before",
] = ["reply", "tool_use", "failure", "abort_mid_stream", "abort_before"];
export type MessagesScenario = (typeof MESSAGES_SCENARIOS)[number];

export interface MessagesClientSubject {
  readonly client: MessagesClient;
  readonly request: MessagesRequest;
  /** For `failure`: the kind the client must report. */
  readonly failure?: MessagesFailure["kind"];
}
export type MessagesClientFactory = (
  scenario: MessagesScenario,
) => MessagesClientSubject | Promise<MessagesClientSubject>;

/** The most chunks one conformance stream may have; more means the stream does not end. */
const MAX_CHUNKS = 10_000;

/**
 * Reads a stream to its end, failing the case when stream() or the iteration throws, when a chunk is
 * malformed, when anything follows the terminal chunk, or when the stream ends without one. `onChunk` runs
 * after each chunk.
 */
async function drain(
  client: MessagesClient,
  req: MessagesRequest,
  signal: AbortSignal,
  onChunk?: (c: MessagesChunk, i: number) => void,
): Promise<MessagesChunk[]> {
  const chunks: MessagesChunk[] = [];
  let it: AsyncIterator<MessagesChunk>;
  try {
    it = client.stream(req, signal)[Symbol.asyncIterator]();
  } catch (e) {
    throw new ConformanceError(`stream() threw: ${String(e)}`);
  }
  const next = async (): Promise<IteratorResult<MessagesChunk>> => {
    try {
      return await it.next();
    } catch (e) {
      throw new ConformanceError(`the stream threw after ${chunks.length} chunks: ${String(e)}`);
    }
  };
  for (let r = await next(); r.done !== true; r = await next()) {
    check(MessagesChunkSchema.safeParse(r.value).success, `malformed chunk ${show(r.value)}`);
    const last = chunks.at(-1);
    check(
      last === undefined || !isTerminalChunk(last),
      `a ${r.value.type} chunk followed the terminal ${last?.type} chunk`,
    );
    chunks.push(r.value);
    check(chunks.length <= MAX_CHUNKS, "the stream does not end");
    onChunk?.(r.value, chunks.length - 1);
  }
  const after = await next();
  check(after.done === true, "the stream yielded again after it ended");
  const last = chunks.at(-1);
  check(
    last !== undefined && isTerminalChunk(last),
    "the stream ended without a done or error chunk",
  );
  check(chunks.filter(isTerminalChunk).length === 1, "the stream has more than one terminal chunk");
  return chunks;
}

function errorOf(chunks: readonly MessagesChunk[]): MessagesFailure["kind"] {
  const last = chunks.at(-1);
  check(last?.type === "error", `expected an error chunk at the end, got ${last?.type}`);
  check(
    MessagesFailures.schema.safeParse(last.error).success && !Object.hasOwn(last.error, "cause"),
    `the error chunk must carry the wire form, without a cause: ${show(last.error)}`,
  );
  return last.error.kind;
}

function checkReply(chunks: readonly MessagesChunk[]): Extract<MessagesChunk, { type: "done" }> {
  check(
    chunks[0]?.type === "message_start",
    `a reply starts with message_start, not ${chunks[0]?.type}`,
  );
  check(
    chunks.filter((c) => c.type === "message_start").length === 1,
    "a reply has exactly one message_start",
  );
  const done = chunks.at(-1);
  check(done?.type === "done", `a reply ends with done, not ${done?.type}: ${show(done)}`);
  check(UsageSchema.safeParse(done.usage).success, "done carries malformed usage");
  check(
    Object.values(done.usage).some((n) => typeof n === "number"),
    "usage arrives on done: at least one count",
  );
  return done;
}

const live = (): AbortSignal => new AbortController().signal;

export const messagesClientContract: Contract<MessagesClientFactory> = defineContract(
  "messages-client",
  [
    {
      name: "reply ends with one done carrying usage",
      run: async (make) => {
        const s = await make("reply");
        const chunks = await drain(s.client, s.request, live());
        checkReply(chunks);
        check(
          chunks.some((c) => c.type === "text_delta"),
          "a reply has at least one text_delta",
        );
      },
    },
    {
      name: "tool use",
      run: async (make) => {
        const s = await make("tool_use");
        const names = (s.request.tools ?? []).map((t) => t.name);
        check(names.length > 0, "the tool_use scenario's request names no tools");
        const chunks = await drain(s.client, s.request, live());
        checkReply(chunks);
        const uses = chunks.filter((c) => c.type === "tool_use");
        check(uses.length > 0, "the reply calls no tool");
        for (const u of uses) {
          check(
            names.includes(u.name),
            `tool_use names ${u.name}, which the request does not offer`,
          );
          check(
            typeof u.input === "object" && u.input !== null && !Array.isArray(u.input),
            `tool_use input is not an object: ${show(u.input)}`,
          );
        }
        check(new Set(uses.map((u) => u.id)).size === uses.length, "tool_use ids repeat");
      },
    },
    {
      name: "a failure ends with one error chunk",
      run: async (make) => {
        const s = await make("failure");
        check(s.failure !== undefined, "the failure scenario names no expected kind");
        const kind = errorOf(await drain(s.client, s.request, live()));
        check(kind === s.failure, `expected failure ${s.failure}, got ${kind}`);
      },
    },
    {
      name: "an abort mid stream ends it aborted",
      run: async (make) => {
        const s = await make("abort_mid_stream");
        const ac = new AbortController();
        const chunks = await drain(s.client, s.request, ac.signal, (c, i) => {
          if (i === 0) {
            check(!isTerminalChunk(c), "the abort_mid_stream reply ended at its first chunk");
            // From a microtask: the abort lands while the next chunk is being awaited, so a client
            // must honour it during a wait, not only between chunks it already holds.
            queueMicrotask(() => ac.abort());
          }
        });
        check(errorOf(chunks) === "aborted", "an abort must end the stream with aborted");
      },
    },
    {
      name: "an aborted signal yields only aborted",
      run: async (make) => {
        const s = await make("abort_before");
        const ac = new AbortController();
        ac.abort();
        const chunks = await drain(s.client, s.request, ac.signal);
        check(chunks.length === 1, `expected one error chunk, got ${chunks.length} chunks`);
        check(errorOf(chunks) === "aborted", "an aborted signal must yield aborted");
      },
    },
  ],
);
