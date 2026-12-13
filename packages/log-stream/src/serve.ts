// The serve loop: one follower of one scope. hello, then a replay snapshot (or a reset), then caughtUp, then
// the live frames the hub queued behind the replay, with keep-alive, revalidation and a write timeout.
import { type Clock, every, type Json, withTimeout } from "@keel-kit/base";
import {
  type EventLog,
  type Frame,
  type Head,
  isEpoch,
  type SubscriberCloseReason,
  type Subscription,
} from "@keel-kit/event-log";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError, type Result } from "@keel-kit/result";
import { scopeRefusal } from "./http.ts";
import {
  type CloseReason,
  type From,
  type ResetReason,
  type ServerMessage,
  type StreamFailure,
  WIRE_VERSION,
} from "./wire.ts";

/**
 * Decides whether a request may follow a scope. `options` are the subscription's own (WebSocket), and
 * `request` the HTTP request (SSE and ingest). The app composes it from auth's authenticate.
 */
export type Authorize = (a: {
  scope: string;
  options?: Json;
  request?: Request;
}) => Promise<Result<void, StreamFailure>>;

export interface ServeOptions {
  /** A follower more than this many seqs behind, or a scope with more entries, is not replayed in full. */
  maxReplay: number;
  /** The page size of each replay message. */
  replayPage: { limit: number; maxBytes: number };
  /** The cadence of keep-alive and revalidation. */
  keepAliveMs: number;
  /** A send the follower does not take within this ends the stream. */
  writeTimeoutMs: number;
  clock: Clock;
  authorize: Authorize;
  /** Runs on every keep-alive; false (or a throw) closes the stream as revoked. */
  revalidate?(): Promise<boolean>;
  logger?: Logger;
}

/** Where the serve loop writes. `send` resolves once the follower took the message. */
export interface ServeSink {
  send(m: ServerMessage): Promise<void>;
  /** Ends the stream once what was sent has gone out. */
  close(): void;
  /**
   * Ends the stream at once, discarding what was not taken, after a send outlasted writeTimeoutMs or
   * failed: a reader that stalled must not keep its connection and buffers. Without it, close() is called.
   */
  abort?(): void;
  /** A keep-alive that carries no message, for example an SSE comment. */
  ping?(): Promise<void>;
}

export interface Serving {
  /** Resolves once the loop ended and released its subscription and timers. */
  readonly done: Promise<void>;
  /** Ends the loop without a closing message. Calling it twice is harmless. */
  stop(): void;
}

/** The close reason a refused authorize or request check ends a subscription with. */
const CLOSE_FOR: { readonly [K in StreamFailure["kind"]]: CloseReason } = {
  bad_cursor: "bad_cursor",
  bad_scope: "bad_scope",
  unauthorized: "unauthorized",
  forbidden: "forbidden",
  gone: "gone",
  wire_unsupported: "wire_unsupported",
  body_too_large: "forbidden",
  malformed_json: "forbidden",
  invalid_body: "forbidden",
  unavailable: "unavailable",
};

export function closeReasonFor(f: StreamFailure): CloseReason {
  return CLOSE_FOR[f.kind];
}

/** What the hub's close means for the follower: only a dropped scope is final. */
const HUB_CLOSE: { readonly [K in SubscriberCloseReason]: CloseReason } = {
  gone: "gone",
  reset: "unavailable",
  dropped: "unavailable",
  failed: "unavailable",
};

const whole = (n: number, min: number): boolean => Number.isSafeInteger(n) && n >= min;

function check(o: ServeOptions): void {
  if (!whole(o.maxReplay, 0))
    throw new InvariantError(`maxReplay ${o.maxReplay} must be a whole number from 0`);
  if (!whole(o.replayPage.limit, 1) || !(o.replayPage.maxBytes >= 0))
    throw new InvariantError("replayPage needs a limit from 1 and maxBytes from 0");
  if (!(o.keepAliveMs > 0) || !Number.isFinite(o.keepAliveMs))
    throw new InvariantError(`keepAliveMs ${o.keepAliveMs} must be positive and finite`);
  if (!(o.writeTimeoutMs > 0))
    throw new InvariantError(`writeTimeoutMs ${o.writeTimeoutMs} must be positive`);
}

/** Why a cursor cannot be served from the head as it stands; undefined when it can. */
export function resetReason(
  from: { epoch: string; seq: number },
  head: Head,
  maxReplay: number,
): ResetReason | undefined {
  if (from.epoch !== head.epoch) return "epoch";
  if (from.seq > head.seq) return "ahead";
  if (from.seq < head.floor) return "pruned";
  if (head.seq - from.seq > maxReplay) return "behind";
  return undefined;
}

/** A started serve loop, with what the transports that run it need beyond Serving. */
export interface StartedServe extends Serving {
  /**
   * Resolves once the loop's own work returned: an authorize or store read already running when stop()
   * was called keeps it pending, so a caller can count loops still in flight.
   */
  readonly idle: Promise<void>;
}

/**
 * Serves one scope to one sink. A scope no log store can hold (scopeRefusal) is closed as bad_scope right
 * after hello, before the gate or the store sees it. `gate` runs after hello and before the store is read; a failure closes
 * the stream with its reason. Callers that answered the request themselves (sseResponse, the WebSocket
 * subscriptions) pass their own gate; serveScope passes authorize. `wire` is the version hello names:
 * the one the server speaks to this follower.
 */
export function startServe(
  log: EventLog,
  scope: string,
  from: From,
  sink: ServeSink,
  o: ServeOptions,
  gate?: () => Promise<CloseReason | undefined>,
  wire: number = WIRE_VERSION,
): StartedServe {
  check(o);
  const { clock } = o;
  const logger = (o.logger ?? noopLogger).child({ scope });
  const done = Promise.withResolvers<void>();
  /** Resolves with the caughtUp seq once live, or undefined when the loop ended first. */
  const caught = Promise.withResolvers<number | undefined>();
  let ended = false;
  let closing = false;
  let live = false;
  let epoch = "";
  let sent = 0;
  let subscription: Subscription | undefined;
  let cancelTick: (() => void) | undefined;
  let outbox: Promise<void> = Promise.resolve();

  const end = (stalled = false): void => {
    if (ended) return;
    ended = true;
    closing = true;
    subscription?.();
    cancelTick?.();
    caught.resolve(undefined);
    try {
      if (stalled && sink.abort !== undefined) sink.abort();
      else sink.close();
    } catch (e) {
      logger.error("log_stream.sink_close_failed", { err: e });
    }
    done.resolve();
  };

  /** Queues one write; the next waits for it. A timeout or a failed write ends the stream. */
  const write = (fn: () => Promise<void>, force = false): Promise<void> => {
    outbox = outbox.then(async () => {
      if (ended || (closing && !force)) return;
      try {
        const r = await withTimeout(fn(), o.writeTimeoutMs, { clock });
        if (!r.ok) {
          logger.warn("log_stream.write_timeout", { ms: o.writeTimeoutMs });
          end(true);
        }
      } catch (e) {
        logger.debug("log_stream.write_failed", { err: e });
        end(true);
      }
    });
    return outbox;
  };
  const send = (m: ServerMessage): Promise<void> => write(() => sink.send(m));

  /** Sends `closed` as the last message and ends; nothing else is sent once this was called. */
  const close = (reason: CloseReason): void => {
    if (closing) return;
    closing = true;
    subscription?.();
    cancelTick?.();
    caught.resolve(undefined);
    void write(() => sink.send({ t: "closed", reason }), true).then(() => end());
  };

  const sendFrame = async (f: Frame): Promise<void> => {
    if (!live) {
      const at = await caught.promise;
      if (at === undefined) return;
    }
    if (closing) return;
    if (f.epoch !== epoch) return close("unavailable");
    if (f.head <= sent) return;
    const changes = f.changes.filter((c) => (c.kind === "entry" ? c.entry.seq : c.seq) > sent);
    const start = Math.max(f.from, sent);
    sent = f.head;
    await send({ t: "live", epoch, from: start, head: f.head, changes });
  };

  const replayFrom = async (start: number): Promise<number | undefined> => {
    let after = start;
    for (;;) {
      const page = await log.read(scope, after, o.replayPage);
      if (closing) return undefined;
      if (page.head.gone || page.head.epoch !== epoch) {
        close(page.head.gone ? "gone" : "unavailable");
        return undefined;
      }
      const last = page.entries.at(-1);
      if (last !== undefined)
        await send({
          t: "replay",
          epoch,
          changes: page.entries.map((entry) => ({ kind: "entry", entry })),
        });
      if (!page.more || last === undefined) return Math.max(after, page.head.seq);
      after = last.seq;
    }
  };

  const run = async (): Promise<void> => {
    await send({ t: "hello", wire });
    if (closing) return;
    // Before the gate, so neither authorize nor the store is handed a scope no store can hold.
    if (scopeRefusal(scope) !== undefined) return close("bad_scope");
    if (gate !== undefined) {
      const refused = await gate();
      if (refused !== undefined) return close(refused);
      if (closing) return;
    }
    cancelTick = every(
      clock,
      o.keepAliveMs,
      async () => {
        if (closing) return;
        if (o.revalidate !== undefined) {
          let valid = false;
          try {
            valid = await o.revalidate();
          } catch (e) {
            logger.warn("log_stream.revalidate_failed", { err: e });
          }
          if (!valid) return close("revoked");
        }
        if (sink.ping !== undefined && !closing)
          await write(() => sink.ping?.() ?? Promise.resolve());
      },
      { onError: (e) => logger.error("log_stream.keep_alive_failed", { err: e }) },
    );
    subscription = log.subscribe(scope, {
      frame: (f) => sendFrame(f),
      ephemeral: (body) => {
        if (!closing) void send({ t: "ephemeral", body });
      },
      closed: (r) => {
        logger.info("log_stream.hub_closed", { reason: r });
        close(HUB_CLOSE[r]);
      },
    });
    let head: Head;
    try {
      head = await subscription.ready;
    } catch (e) {
      logger.error("log_stream.subscribe_failed", { err: e });
      return close("unavailable");
    }
    if (closing) return;
    if (head.gone) return close("gone");
    epoch = head.epoch;
    let at: number | undefined;
    if (from === "head") at = head.seq;
    else {
      let reason: ResetReason | undefined;
      if (from === null) reason = head.size <= o.maxReplay ? undefined : "behind";
      else if (!isEpoch(from.epoch)) return close("bad_cursor");
      else reason = resetReason(from, head, o.maxReplay);
      if (reason === undefined) at = await replayFrom(from === null ? 0 : from.seq);
      else {
        const full = head.size <= o.maxReplay;
        await send({
          t: "reset",
          reason,
          cursor: { epoch, seq: head.seq },
          replay: full ? "full" : "none",
        });
        at = full ? await replayFrom(0) : head.seq;
      }
    }
    if (at === undefined || closing) return;
    sent = at;
    await send({ t: "caughtUp", cursor: { epoch, seq: at } });
    if (closing) return;
    live = true;
    caught.resolve(at);
  };

  const idle = run().catch((e: unknown) => {
    logger.error("log_stream.serve_failed", { err: e });
    close("unavailable");
  });
  return { done: done.promise, stop: () => end(), idle };
}

/**
 * Serves one scope to one sink: hello, then the replay from `from` (or a reset when the cursor cannot be
 * served), then caughtUp, then live frames. A scope no log store can hold is closed as bad_scope. It
 * authorizes the scope first; a refusal closes the stream
 * before anything of the scope is read, as unauthorized for an unauthorized refusal and as forbidden for
 * any other.
 */
export function serveScope(
  log: EventLog,
  scope: string,
  from: From,
  sink: ServeSink,
  o: ServeOptions,
): Serving {
  const started = startServe(log, scope, from, sink, o, async () => {
    const r = await o.authorize({ scope });
    return r.ok ? undefined : closeReasonFor(r.error);
  });
  return { done: started.done, stop: () => started.stop() };
}
