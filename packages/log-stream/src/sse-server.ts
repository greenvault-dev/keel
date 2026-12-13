// The SSE endpoint: answers a request with a text/event-stream of the serve loop, or with an ErrorBody.
import { type EventLog, formatCursor, type Head, parseCursor } from "@keel-kit/event-log";
import { noopLogger } from "@keel-kit/log";
import type { Result } from "@keel-kit/result";
import { errorResponse, scopeRefusal, unavailableResponse } from "./http.ts";
import { SSE_FROM_PARAM, SSE_WIRE_PARAM } from "./names.ts";
import { type ServeOptions, type Serving, startServe } from "./serve.ts";
import { encodeSseComment, encodeSseEvent } from "./sse.ts";
import {
  type From,
  MIN_WIRE_VERSION,
  negotiatedWire,
  type ServerMessage,
  type StreamFailure,
  StreamFailures,
  WIRE_VERSION,
} from "./wire.ts";

/** The reconnection time every stream announces, in ms. */
export const SSE_RETRY_MS = 3_000;

const HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "x-accel-buffering": "no",
} as const;

/**
 * Where a request starts: the Last-Event-ID header, else `?from=` ("head" or a cursor), else from nothing.
 * undefined for a value that is present but not a cursor; it is never read as "from nothing".
 */
export function requestedFrom(request: Request): From | undefined {
  const id = request.headers.get("last-event-id");
  if (id !== null) return parseCursor(id);
  const param = new URL(request.url).searchParams.get(SSE_FROM_PARAM);
  if (param === null) return null;
  if (param === "head") return "head";
  return parseCursor(param);
}

/** The follower's wire version: `?wire=`, the current one when absent, 0 when unreadable. */
export function requestedWire(request: Request): number {
  const param = new URL(request.url).searchParams.get(SSE_WIRE_PARAM);
  if (param === null) return WIRE_VERSION;
  return /^[0-9]{1,6}$/.test(param) ? Number(param) : 0;
}

/** The SSE text of one message. caughtUp and live frames carry their cursor as the event id. */
export function sseText(m: ServerMessage): string {
  const data = JSON.stringify(m);
  if (m.t === "hello") return encodeSseEvent({ data, retry: SSE_RETRY_MS });
  if (m.t === "caughtUp") return encodeSseEvent({ data, id: formatCursor(m.cursor) });
  if (m.t === "live")
    return encodeSseEvent({ data, id: formatCursor({ epoch: m.epoch, seq: m.head }) });
  return encodeSseEvent({ data });
}

interface Pending {
  readonly bytes: Uint8Array;
  readonly taken: () => void;
}

/**
 * A pull stream: each write resolves once the reader took its bytes, so a reader that stops reading
 * holds the writer, and the write timeout can end the stream.
 */
function pullStream(onCancel: () => void): {
  stream: ReadableStream<Uint8Array>;
  write(text: string): Promise<void>;
  close(): void;
  abort(): void;
} {
  const encoder = new TextEncoder();
  const queue: Pending[] = [];
  let waiting: (() => void) | undefined;
  let closing = false;
  let finished = false;
  let control: ReadableStreamDefaultController<Uint8Array> | undefined;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    for (const p of queue.splice(0)) p.taken();
    try {
      control?.close();
    } catch {
      // already closed or errored by the reader
    }
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      start(c) {
        control = c;
      },
      pull(c) {
        const next = queue.shift();
        if (next !== undefined) {
          c.enqueue(next.bytes);
          next.taken();
          if (closing && queue.length === 0) finish();
          return;
        }
        if (closing) return finish();
        return new Promise<void>((resolve) => {
          waiting = resolve;
        }).then(() => {
          const p = queue.shift();
          if (p !== undefined) {
            c.enqueue(p.bytes);
            p.taken();
          }
          if (closing && queue.length === 0) finish();
        });
      },
      cancel() {
        finished = true;
        for (const p of queue.splice(0)) p.taken();
        onCancel();
      },
    },
    { highWaterMark: 0 },
  );
  const wake = (): void => {
    const w = waiting;
    waiting = undefined;
    w?.();
  };
  return {
    stream,
    write(text) {
      if (finished || closing) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      queue.push({ bytes: encoder.encode(text), taken: resolve });
      wake();
      return promise;
    },
    abort() {
      if (finished) return;
      finished = true;
      for (const p of queue.splice(0)) p.taken();
      wake();
      try {
        // An errored body makes the HTTP server drop the connection instead of waiting for the reader.
        control?.error(new Error("the reader did not take the stream within the write timeout"));
      } catch {
        // already closed or errored by the reader
      }
    },
    close() {
      closing = true;
      if (queue.length === 0) {
        if (waiting !== undefined) wake();
        else finish();
      }
    },
  };
}

/**
 * Answers a follow request over SSE. A scope no log store can hold (event-log's nameProblem) answers 400
 * bad_scope before authorize runs. The request is then authorized: a refusal answers 401 or 403 with
 * an ErrorBody before anything is read. A malformed Last-Event-ID or `from` answers 400 bad_cursor, a
 * dropped scope 410 gone, and an authorize or head read that throws 503 unavailable. Otherwise the
 * response streams the serve loop: `retry: 3000` with hello first (naming the lower of the follower's
 * wire and this one), replay pages without an id, caughtUp and live frames with `<epoch>.<head>` as
 * their id, and a comment on every keep-alive. A follower on a wire below MIN_WIRE_VERSION gets hello,
 * then closed with wire_unsupported. The request's abort signal ends the loop.
 */
export async function sseResponse(
  o: ServeOptions & { log: EventLog; scope: string; request: Request },
): Promise<Response> {
  const { log, scope, request } = o;
  const logger = (o.logger ?? noopLogger).child({ scope });
  let allowed: Result<void, StreamFailure>;
  let head: Head;
  // Before authorize, which may look the scope up in a store that refuses it.
  const badScope = scopeRefusal(scope);
  if (badScope !== undefined) return errorResponse(badScope);
  try {
    allowed = await o.authorize({ scope, request });
  } catch (e) {
    logger.error("log_stream.authorize_failed", { err: e });
    return unavailableResponse();
  }
  if (!allowed.ok) return errorResponse(allowed.error);
  const from = requestedFrom(request);
  if (from === undefined)
    return errorResponse(StreamFailures.make("bad_cursor", "the cursor is not <epoch>.<seq>"));
  try {
    head = await log.head(scope);
  } catch (e) {
    logger.error("log_stream.head_failed", { err: e });
    return unavailableResponse();
  }
  if (head.gone) return errorResponse(StreamFailures.make("gone", "the scope was dropped"));
  const wire = requestedWire(request);
  let serving: Serving | undefined;
  const pipe = pullStream(() => serving?.stop());
  serving = startServe(
    log,
    scope,
    from,
    {
      send: (m) => pipe.write(sseText(m)),
      ping: () => pipe.write(encodeSseComment()),
      close: () => pipe.close(),
      abort: () => pipe.abort(),
    },
    o,
    async () => (wire < MIN_WIRE_VERSION ? "wire_unsupported" : undefined),
    wire < MIN_WIRE_VERSION ? WIRE_VERSION : negotiatedWire(wire),
  );
  const started = serving;
  if (request.signal.aborted) started.stop();
  else request.signal.addEventListener("abort", () => started.stop(), { once: true });
  return new Response(pipe.stream, { status: 200, headers: HEADERS });
}
