// The follower: runs event-log's reader over a transport, reconnecting under backoff, and the LogFeed a
// client fold subscribes to.
import {
  type BackoffPolicy,
  backoffDelay,
  type Cancel,
  type Clock,
  type Random,
  retry,
  sleep,
} from "@keel-kit/base";
import type { Change, Cursor, TypedBody } from "@keel-kit/event-log";
import {
  changesToRows,
  type FeedPhase,
  type LogFeed,
  type LogFeedHandlers,
  type LogRow,
} from "@keel-kit/event-log/feed";
import {
  createReader,
  type ReaderInput,
  type ReaderState,
  readerCursor,
  step,
} from "@keel-kit/event-log/reader";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, type FailureBase, InvariantError, ok, type Result } from "@keel-kit/result";
import type { Connection, ConnectionEnd, LogTransport } from "./transport.ts";
import {
  type CloseReason,
  type From,
  type ResetMessage,
  type ServerMessage,
  WIRE_VERSION,
} from "./wire.ts";

export const FOLLOW_PHASES: readonly ["connecting", "replaying", "live", "backing_off", "closed"] =
  ["connecting", "replaying", "live", "backing_off", "closed"];
export type FollowPhase = (typeof FOLLOW_PHASES)[number];

export interface FollowOptions<B extends TypedBody> {
  transport: LogTransport;
  scope: string;
  /** A cursor resumes after it; null replays from nothing; "head" starts live (after a window() load). */
  from: From;
  /**
   * Reconnects run through base retry under this policy. A connection that reached live starts a fresh
   * count, after one first-attempt delay, so a server that ends every connection right after caughtUp
   * is not reconnected to in a tight loop.
   */
  backoff: BackoffPolicy;
  clock: Clock;
  random: Random;
  onChanges(c: Change<B>[]): void;
  onEphemeral?(b: B): void;
  /** The consumer drops what it holds: a server reset, or the reader starting over ({ t: "consumer" }). Awaited. */
  onReset(r: ResetMessage | { t: "consumer" }): void | Promise<void>;
  onCaughtUp?(c: Cursor): void;
  /** Every phase as it is entered, starting with connecting while follow() runs. */
  onPhase?(p: FollowPhase): void;
  /**
   * The follower ended for good: the server ended the subscription with a final reason, reconnecting gave
   * up, or a consumer callback threw ("unavailable"). Not called after close(). On "unauthorized" (a 401,
   * or an authorize that refused as unauthorized) refresh the credentials and follow again from `cursor`;
   * "forbidden" means the caller may not read the scope.
   */
  onClosed?(r: CloseReason): void;
  logger?: Logger;
}

export interface Follower {
  /** The cursor held so far; null before the server named an epoch. */
  readonly cursor: Cursor | null;
  readonly phase: FollowPhase;
  /** Stops following: closes the connection, ends any backoff wait, and reports the phase closed. */
  close(): void;
}

/** Close reasons after which reconnecting cannot help. */
const FINAL: ReadonlySet<CloseReason> = new Set([
  "unauthorized",
  "forbidden",
  "gone",
  "bad_cursor",
  "bad_scope",
  "revoked",
  "wire_unsupported",
]);

interface Dropped extends FailureBase<"dropped"> {}
const dropped = (): Dropped => ({
  kind: "dropped",
  message: "the connection dropped before it was live",
});

/**
 * How a connection that reached live ended: the reader asked to resubscribe (a gap, or it started over),
 * the connection dropped or the server closed it as unavailable, or the follower stops.
 */
type Outcome = "resubscribe" | "dropped_live" | "stop";

/**
 * Bodies arrive checked for their type name only; they are the app's to parse through its registry. The
 * one widening from the wire's TypedBody to the follower's B.
 */
function asBody<B extends TypedBody>(changes: Change[]): Change<B>[] {
  const out: unknown = changes;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- bodies are the app's; see above
  return out as Change<B>[];
}
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- B names the follower's body type
function asOne<B extends TypedBody>(body: TypedBody): B {
  const out: unknown = body;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- bodies are the app's; see asBody
  return out as B;
}

/**
 * Follows one scope. Every message goes through event-log's step(); a message from a connection that was
 * closed or replaced never reaches it. onReset is awaited before anything after it is delivered. A gap
 * after live resubscribes at once, but never twice in a row without a delay. A drop reconnects under
 * backoff, and a drop after live waits one first-attempt delay before its fresh count; "head" is kept
 * until a cursor is held. A hello naming a wire above WIRE_VERSION ends the follower as wire_unsupported;
 * an older one is the server's choice. A transport whose open throws counts as a drop. A consumer callback
 * that throws ends the follower (logged, onClosed("unavailable")): its state is unknown.
 */
export function follow<B extends TypedBody>(o: FollowOptions<B>): Follower {
  const logger = (o.logger ?? noopLogger).child({ scope: o.scope });
  const abort = new AbortController();
  let reader: ReaderState = createReader(o.from !== null && o.from !== "head" ? o.from : null);
  let wantHead = o.from === "head";
  let phase: FollowPhase = "connecting";
  /** Whether onPhase heard a phase yet, so the first "connecting" is reported too. */
  let reported = false;
  let closed = false;
  let current: Connection | undefined;

  const setPhase = (p: FollowPhase): void => {
    if (reported && phase === p) return;
    reported = true;
    phase = p;
    try {
      o.onPhase?.(p);
    } catch (e) {
      logger.error("log_stream.on_phase_failed", { err: e });
    }
  };

  const finish = (reason: CloseReason | undefined): void => {
    if (closed) return;
    closed = true;
    abort.abort();
    current?.close();
    current = undefined;
    setPhase("closed");
    if (reason !== undefined) {
      try {
        o.onClosed?.(reason);
      } catch (e) {
        logger.error("log_stream.on_closed_failed", { err: e });
      }
    }
  };

  const fromNow = (): From => {
    const c = readerCursor(reader);
    if (c !== null) wantHead = false;
    return c ?? (wantHead ? "head" : null);
  };

  /** One connection, from open to its end. */
  const connectOnce = (): Promise<Result<Outcome, Dropped>> => {
    if (closed) return Promise.resolve(ok("stop"));
    setPhase("connecting");
    const { promise, resolve } = Promise.withResolvers<Result<Outcome, Dropped>>();
    let settled = false;
    let reachedLive = false;
    let conn: Connection;
    try {
      conn = o.transport.open(o.scope, fromNow());
    } catch (e) {
      logger.warn("log_stream.open_failed", { err: e });
      setPhase("backing_off");
      return Promise.resolve(err(dropped()));
    }
    current = conn;
    let chain: Promise<void> = Promise.resolve();

    const settle = (r: Result<Outcome, Dropped>): void => {
      if (settled) return;
      settled = true;
      conn.close();
      if (current === conn) current = undefined;
      if (!r.ok && !closed) setPhase("backing_off");
      resolve(r);
    };
    const stale = (): boolean => settled || closed || current !== conn;

    const feed = async (input: ReaderInput, reset?: ResetMessage): Promise<void> => {
      const s = step(reader, input);
      reader = s.state;
      if (s.resetConsumer === true) await o.onReset(reset ?? { t: "consumer" });
      if (stale()) return;
      if (s.deliver.length > 0) o.onChanges(asBody<B>(s.deliver));
      if (s.resubscribe === true) settle(reachedLive ? ok("resubscribe") : err(dropped()));
    };

    const handle = async (m: ServerMessage): Promise<void> => {
      if (stale()) return;
      switch (m.t) {
        case "hello":
          // The server answers with the lower of the two wires; one above ours is not one we speak.
          if (m.wire > WIRE_VERSION) {
            settle(ok("stop"));
            return finish("wire_unsupported");
          }
          reader = step(reader, { t: "subscribing" }).state;
          return setPhase("replaying");
        case "replay":
          return feed(m);
        case "caughtUp":
          await feed(m);
          if (stale()) return;
          reachedLive = true;
          wantHead = false;
          setPhase("live");
          o.onCaughtUp?.(m.cursor);
          return;
        case "live":
          return feed(m);
        case "reset":
          return feed(m, m);
        case "ephemeral":
          if (phase === "live") o.onEphemeral?.(asOne<B>(m.body));
          return;
        case "closed":
          if (FINAL.has(m.reason)) {
            settle(ok("stop"));
            return finish(m.reason);
          }
          return settle(reachedLive ? ok("dropped_live") : err(dropped()));
        default:
          return;
      }
    };

    conn.onMessage((m) => {
      chain = chain
        .then(() => handle(m))
        .catch((e: unknown) => {
          logger.error("log_stream.consumer_failed", { err: e });
          settle(ok("stop"));
          finish("unavailable");
        });
    });
    conn.onEnd((e: ConnectionEnd) => {
      // Messages already received are handled first.
      chain = chain.then(() => {
        if (stale()) return;
        if (e.reason === "refused" && FINAL.has(e.close)) {
          settle(ok("stop"));
          return finish(e.close);
        }
        settle(reachedLive ? ok("dropped_live") : err(dropped()));
      });
    });
    return promise;
  };

  /** The first-attempt delay of the policy, whatever its maxAttempts. */
  const { maxAttempts: _attempts, ...unbounded } = o.backoff;
  const firstDelay = (): number => backoffDelay(unbounded, 1, o.random) ?? 0;

  const run = async (): Promise<void> => {
    /** The last connection ended in a resubscribe that ran at once. */
    let immediate = false;
    for (;;) {
      if (closed) return;
      const r = await retry(() => connectOnce(), {
        policy: o.backoff,
        clock: o.clock,
        random: o.random,
        signal: abort.signal,
      });
      if (closed) return;
      if (!r.ok) {
        // The policy's attempts are spent (an abort means close() already ran).
        logger.warn("log_stream.follow_gave_up", {});
        return finish("unavailable");
      }
      if (r.value === "stop") return;
      if (r.value === "resubscribe" && !immediate) {
        immediate = true;
        continue;
      }
      immediate = false;
      setPhase("backing_off");
      const slept = await sleep(firstDelay(), { clock: o.clock, signal: abort.signal });
      if (!slept.ok) return;
    }
  };
  run().catch((e: unknown) => {
    logger.error("log_stream.follow_failed", { err: e });
    finish("unavailable");
  });

  return {
    get cursor() {
      return readerCursor(reader);
    },
    get phase() {
      return phase;
    },
    close: () => finish(undefined),
  };
}

/** The lowest of several heads of one epoch, to open a scope cold; null when empty or the epochs differ. */
export function minCursor(heads: readonly Cursor[]): Cursor | null {
  const [first, ...rest] = heads;
  if (first === undefined) return null;
  let low = first;
  for (const c of rest) {
    if (c.epoch !== first.epoch) return null;
    if (c.seq < low.seq) low = c;
  }
  return { epoch: low.epoch, seq: low.seq };
}

const FEED_PHASE: { readonly [K in FollowPhase]: FeedPhase } = {
  connecting: "offline",
  replaying: "replaying",
  live: "live",
  backing_off: "offline",
  closed: "offline",
};

/** Options of createLogFeed: follow()'s, less the callbacks the feed owns, and how many rows it holds. */
export interface LogFeedOptions<B extends TypedBody>
  extends Omit<FollowOptions<B>, "onChanges" | "onReset" | "onPhase" | "onEphemeral"> {
  /**
   * The most rows the feed holds for a late subscriber (default 10,000; a whole number from 0). Past it the
   * feed lets them go, and the next late subscriber starts the follower over from `from`: every subscriber
   * gets onReset, then the server's replay.
   */
  maxHeldRows?: number;
}

export const DEFAULT_MAX_HELD_ROWS = 10_000;

/**
 * The LogFeed over follow(): it starts following on its first subscriber and stops when the last one
 * leaves; the next first subscriber starts again from `o.from`. Delivered changes become rows through
 * changesToRows, resets become onReset, and the phases connecting, backing_off and closed read offline.
 * Every subscriber sees the same rows: the feed holds the rows delivered since the last reset (up to
 * `maxHeldRows`), and a late subscriber gets the current phase, then those rows, then what follows. Past
 * `maxHeldRows`, a late subscriber starts the follower over and every subscriber gets onReset. A subscriber
 * whose handler throws is logged and the others go on. When the follower ends for good (`o.onClosed` says
 * why), the feed reads offline and the next subscribe starts a new follower, after onReset to the
 * subscribers still there.
 */
export function createLogFeed<B extends TypedBody>(o: LogFeedOptions<B>): LogFeed<B> {
  const { maxHeldRows = DEFAULT_MAX_HELD_ROWS, ...followOptions } = o;
  if (!Number.isSafeInteger(maxHeldRows) || maxHeldRows < 0)
    throw new InvariantError(`maxHeldRows ${maxHeldRows} must be a whole number from 0`);
  const logger = (o.logger ?? noopLogger).child({ scope: o.scope });
  const subs = new Set<LogFeedHandlers<B>>();
  let follower: Follower | undefined;
  let phase: FeedPhase | undefined;
  /** The rows delivered since the last reset, for a late subscriber; undefined once past maxHeldRows. */
  let held: LogRow<B>[] | undefined = [];
  /** Runs one subscriber's handler; a throw is logged and stays with that subscriber. */
  const guard = (fn: () => void): void => {
    try {
      fn();
    } catch (e) {
      logger.error("log_stream.feed_subscriber_failed", { err: e });
    }
  };
  const each = (fn: (h: LogFeedHandlers<B>) => void, only?: LogFeedHandlers<B>): void => {
    for (const h of Array.from(subs)) if (h !== only) guard(() => fn(h));
  };
  const copies = (rows: readonly LogRow<B>[]): LogRow<B>[] => rows.map((r) => ({ ...r }));

  /** Starts a follower from `o.from`. Subscribers other than `joining` drop what they hold first. */
  const start = (joining: LogFeedHandlers<B>): void => {
    if (subs.size > 1) each((s) => s.onReset({ replay: "full" }), joining);
    held = [];
    phase = undefined;
    let ended = false;
    let started: Follower | undefined;
    started = follow<B>({
      ...followOptions,
      onChanges: (c) => {
        const rows = changesToRows(c);
        if (rows.length === 0) return;
        // Held before delivery, so a subscriber that joins from inside a handler gets these rows once.
        if (held !== undefined) {
          held.push(...rows);
          if (held.length > maxHeldRows) held = undefined;
        }
        each((s) => s.onRows(copies(rows)));
      },
      onReset: (r) => {
        held = [];
        // A consumer reset starts over from nothing; a server reset says what its replay restates.
        const replay = r.t === "reset" ? r.replay : "full";
        each((s) => s.onReset({ replay }));
      },
      onPhase: (p) => {
        const next = FEED_PHASE[p];
        if (next === phase) return;
        phase = next;
        each((s) => s.onPhase(next));
      },
      onClosed: (r) => {
        ended = true;
        if (started !== undefined && follower === started) follower = undefined;
        o.onClosed?.(r);
      },
    });
    if (!ended) follower = started;
  };

  return {
    subscribe(h): Cancel {
      const sub: LogFeedHandlers<B> = {
        onRows: (r) => h.onRows(r),
        onReset: (r) => h.onReset(r),
        onPhase: (p) => h.onPhase(p),
      };
      subs.add(sub);
      if (follower === undefined) start(sub);
      else if (held === undefined) {
        // The rows before this subscriber are no longer held: everyone starts over from the server.
        const old = follower;
        follower = undefined;
        old.close();
        start(sub);
      } else {
        const now = phase;
        if (now !== undefined) guard(() => sub.onPhase(now));
        const rows = held;
        if (rows.length > 0) guard(() => sub.onRows(copies(rows)));
      }
      return () => {
        if (!subs.delete(sub) || subs.size > 0) return;
        follower?.close();
        follower = undefined;
      };
    },
  };
}
