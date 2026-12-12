// The in-process hub: fans landed writes and ephemerals out to the subscribers of a scope, and keeps
// every subscriber's frames contiguous by re-reading whenever it falls behind.
import { type Cancel, type Clock, createKeyedLane } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError } from "@keel-kit/result";
import type {
  Change,
  Frame,
  Head,
  LogReader,
  LogWriter,
  PageLimits,
  TypedBody,
  Wakeups,
  WriteOutcome,
} from "./types.ts";

/**
 * Why the hub ended a subscription: `dropped` when it fell `maxQueued` items behind, `failed` when its
 * handler threw or rejected, `gone` when the scope was dropped, `reset` when the scope was reset.
 */
export const SUBSCRIBER_CLOSE_REASONS: readonly ["dropped", "failed", "gone", "reset"] = [
  "dropped",
  "failed",
  "gone",
  "reset",
];
export type SubscriberCloseReason = (typeof SUBSCRIBER_CLOSE_REASONS)[number];

export interface Subscriber<B = TypedBody> {
  /** Each frame starts at or before the previous frame's head. The next waits until this settles. */
  frame(f: Frame<B>): void | Promise<void>;
  ephemeral?(b: B): void;
  closed?(r: SubscriberCloseReason): void;
}

/** Cancels the subscription; `ready` is the head from which frames are complete. */
export type Subscription = Cancel & { ready: Promise<Head> };

export interface EventLog<B = TypedBody> extends LogReader<B>, LogWriter<B> {
  /** Fans out a write that landed elsewhere in this process, for example in the caller's transaction. */
  announce(scope: string, o: WriteOutcome<B>): void;
  /** An ephemeral: no seq, this process only, after everything announced before it. */
  publish(scope: string, body: B): void;
  subscribe(scope: string, h: Subscriber<B>): Subscription;
  onSubscribers(fn: (scope: string, count: number) => void): Cancel;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface EventLogOptions<B> {
  reader: LogReader<B>;
  /** The writer behind the hub's own write methods; without one they throw InvariantError. */
  writer?: LogWriter<B>;
  wakeups?: Wakeups;
  clock: Clock;
  /** A subscriber with this many frames and ephemerals not yet handled is dropped by the next one. */
  maxQueued: number;
  readPage: PageLimits;
  logger?: Logger;
}

type Item<B> = { frame: Frame<B> } | { ephemeral: B };

interface Sub<B> {
  readonly h: Subscriber<B>;
  readonly queue: Item<B>[];
  busy: boolean;
  active: boolean;
  closed: boolean;
  /** When the item being handled was started. */
  since: number;
}

interface ScopeHub<B> {
  readonly members: Set<Sub<B>>;
  cursor: number | undefined;
  epoch: string | undefined;
}

export function createEventLog<B>(o: EventLogOptions<B>): EventLog<B> {
  if (!Number.isSafeInteger(o.maxQueued) || o.maxQueued < 1)
    throw new InvariantError(`maxQueued ${o.maxQueued} must be a whole number from 1`);
  const { reader, wakeups, clock } = o;
  const logger = o.logger ?? noopLogger;
  const lane = createKeyedLane();
  const scopes = new Map<string, ScopeHub<B>>();
  const listeners = new Set<(scope: string, count: number) => void>();

  const writer = (): LogWriter<B> => {
    if (o.writer === undefined)
      throw new InvariantError("this event log was created without a writer");
    return o.writer;
  };

  const count = (scope: string, hub: ScopeHub<B>): void => {
    for (const fn of listeners) {
      try {
        fn(scope, hub.members.size);
      } catch (e) {
        logger.error("event_log.listener_failed", { scope, err: e });
      }
    }
  };

  const leave = (scope: string, hub: ScopeHub<B>, sub: Sub<B>): void => {
    if (!hub.members.delete(sub)) return;
    count(scope, hub);
    if (hub.members.size === 0 && scopes.get(scope) === hub) scopes.delete(scope);
  };

  const close = (
    scope: string,
    hub: ScopeHub<B>,
    sub: Sub<B>,
    reason: SubscriberCloseReason,
  ): void => {
    if (sub.closed) return;
    sub.closed = true;
    sub.queue.length = 0;
    leave(scope, hub, sub);
    try {
      sub.h.closed?.(reason);
    } catch (e) {
      logger.error("event_log.closed_handler_failed", { scope, err: e });
    }
  };

  const closeActive = (scope: string, hub: ScopeHub<B>, reason: SubscriberCloseReason): void => {
    for (const sub of hub.members) if (sub.active) close(scope, hub, sub, reason);
    hub.cursor = undefined;
    hub.epoch = undefined;
  };

  const pump = async (scope: string, hub: ScopeHub<B>, sub: Sub<B>): Promise<void> => {
    if (sub.busy) return;
    sub.busy = true;
    try {
      for (let item = sub.queue.shift(); item !== undefined; item = sub.queue.shift()) {
        if (sub.closed) return;
        sub.since = clock.now();
        if ("frame" in item) await sub.h.frame(item.frame);
        else sub.h.ephemeral?.(item.ephemeral);
      }
    } catch (e) {
      logger.error("event_log.subscriber_failed", { scope, err: e });
      close(scope, hub, sub, "failed");
    } finally {
      sub.busy = false;
    }
  };

  const enqueue = (scope: string, hub: ScopeHub<B>, sub: Sub<B>, item: Item<B>): void => {
    if (sub.closed || !sub.active) return;
    if (sub.queue.length + (sub.busy ? 1 : 0) >= o.maxQueued) {
      logger.warn("event_log.subscriber_dropped", {
        scope,
        queued: sub.queue.length + 1,
        stalledMs: clock.now() - sub.since,
      });
      close(scope, hub, sub, "dropped");
      return;
    }
    sub.queue.push(item);
    void pump(scope, hub, sub);
  };

  const fanOut = (scope: string, hub: ScopeHub<B>, frame: Frame<B>): void => {
    hub.cursor = frame.head;
    for (const sub of hub.members) enqueue(scope, hub, sub, { frame });
  };

  /** Re-reads from the hub's cursor until the scope's head, one frame per page. */
  const catchUp = async (scope: string, hub: ScopeHub<B>): Promise<void> => {
    for (;;) {
      const cursor = hub.cursor;
      if (cursor === undefined || scopes.get(scope) !== hub) return;
      const page = await reader.read(scope, cursor, o.readPage);
      if (hub.cursor !== cursor) return;
      if (page.head.gone) return closeActive(scope, hub, "gone");
      if (page.head.epoch !== hub.epoch || page.head.floor > cursor)
        return closeActive(scope, hub, "reset");
      const last = page.entries.at(-1);
      if (last === undefined) return;
      const head = page.more ? last.seq : Math.max(last.seq, page.head.seq);
      const changes: Change<B>[] = page.entries.map((entry) => ({ kind: "entry", entry }));
      fanOut(scope, hub, { epoch: page.head.epoch, from: cursor, head, changes });
      if (!page.more) return;
    }
  };

  const inLane = (
    scope: string,
    what: string,
    fn: (hub: ScopeHub<B>) => Promise<void> | void,
  ): void => {
    lane
      .run(scope, async () => {
        const hub = scopes.get(scope);
        if (hub === undefined) return;
        await fn(hub);
      })
      .catch((e: unknown) => logger.error(`event_log.${what}_failed`, { scope, err: e }));
  };

  const announce = (scope: string, outcome: WriteOutcome<B>): void => {
    inLane(scope, "announce", async (hub) => {
      if (hub.cursor === undefined) return;
      if (outcome.status === "scope_gone") return closeActive(scope, hub, "gone");
      if (outcome.status !== "landed") return;
      if (outcome.head.epoch !== hub.epoch) return catchUp(scope, hub);
      if (outcome.head.seq <= hub.cursor) return;
      if (outcome.from !== hub.cursor) {
        await catchUp(scope, hub);
        if (hub.cursor === undefined || outcome.head.seq <= hub.cursor) return;
        if (outcome.from !== hub.cursor) return catchUp(scope, hub);
      }
      fanOut(scope, hub, {
        epoch: outcome.head.epoch,
        from: outcome.from,
        head: outcome.head.seq,
        changes: outcome.changes,
      });
    });
  };

  /** Local writes in flight per scope, and the highest wake that arrived while one was. */
  const local = new Map<string, number>();
  const owed = new Map<string, number>();

  /** Re-reads for a wake that arrived while a local write was in flight, once its announce is done. */
  const payOwed = (scope: string): void => {
    const seq = owed.get(scope);
    if (seq === undefined || (local.get(scope) ?? 0) > 0) return;
    owed.delete(scope);
    inLane(scope, "wake", async (hub) => {
      if (hub.cursor !== undefined && seq > hub.cursor) await catchUp(scope, hub);
    });
  };

  const wake = (scope: string, seq: number): void => {
    // A wake for a write of this process would win the race against its announce and turn its
    // deltas into entries; it waits until the announce has been queued.
    if ((local.get(scope) ?? 0) > 0) {
      owed.set(scope, Math.max(seq, owed.get(scope) ?? seq));
      return;
    }
    inLane(scope, "wake", async (hub) => {
      if (hub.cursor === undefined || seq <= hub.cursor) return;
      await catchUp(scope, hub);
    });
  };

  const writeLocally = async (
    scope: string,
    run: (w: LogWriter<B>) => Promise<WriteOutcome<B>>,
  ): Promise<WriteOutcome<B>> => {
    const w = writer();
    local.set(scope, (local.get(scope) ?? 0) + 1);
    let outcome: WriteOutcome<B> | undefined;
    try {
      outcome = await run(w);
    } finally {
      const left = (local.get(scope) ?? 1) - 1;
      if (left > 0) local.set(scope, left);
      else local.delete(scope);
      if (outcome !== undefined) announce(scope, outcome);
      payOwed(scope);
    }
    return outcome;
  };

  const reconnect = (): void => {
    for (const scope of scopes.keys()) inLane(scope, "reconnect", (hub) => catchUp(scope, hub));
  };

  return {
    read: (scope, after, p) => reader.read(scope, after, p),
    window: (scope, p) => reader.window(scope, p),
    head: (scope) => reader.head(scope),
    write: (scope, w, wo) => writeLocally(scope, (lw) => lw.write(scope, w, wo)),
    writeWith: (scope, plan, wo) => writeLocally(scope, (lw) => lw.writeWith(scope, plan, wo)),
    prune: (scope, before) => writer().prune(scope, before),
    async resetScope(scope) {
      const head = await writer().resetScope(scope);
      inLane(scope, "reset", (hub) => closeActive(scope, hub, head.gone ? "gone" : "reset"));
      return head;
    },
    async dropScope(scope) {
      await writer().dropScope(scope);
      inLane(scope, "drop", (hub) => closeActive(scope, hub, "gone"));
    },
    announce,
    publish(scope, body) {
      inLane(scope, "publish", (hub) => {
        for (const sub of hub.members)
          if (sub.h.ephemeral !== undefined) enqueue(scope, hub, sub, { ephemeral: body });
      });
    },
    subscribe(scope, h) {
      let hub = scopes.get(scope);
      if (hub === undefined) {
        hub = { members: new Set(), cursor: undefined, epoch: undefined };
        scopes.set(scope, hub);
      }
      const joined = hub;
      const sub: Sub<B> = {
        h,
        queue: [],
        busy: false,
        active: false,
        closed: false,
        since: clock.now(),
      };
      joined.members.add(sub);
      count(scope, joined);
      const ready = lane.run(scope, async () => {
        try {
          const head = await reader.head(scope);
          if (sub.closed) return head;
          if (head.gone) {
            close(scope, joined, sub, "gone");
            return head;
          }
          if (joined.cursor !== undefined && joined.epoch !== head.epoch)
            closeActive(scope, joined, "reset");
          if (joined.cursor === undefined) {
            joined.cursor = head.seq;
            joined.epoch = head.epoch;
          }
          sub.active = true;
          return head;
        } catch (e) {
          sub.closed = true;
          leave(scope, joined, sub);
          throw e;
        }
      });
      const cancel = (): void => {
        if (sub.closed) return;
        sub.closed = true;
        sub.queue.length = 0;
        leave(scope, joined, sub);
      };
      return Object.assign(cancel, { ready });
    },
    onSubscribers(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async start() {
      await wakeups?.start(wake, reconnect);
    },
    async stop() {
      await wakeups?.stop();
      await Promise.all([...scopes.keys()].map((scope) => lane.idle(scope)));
    },
  };
}
