// The digest: near-simultaneous messages coalesced into one push per group. iOS ignores tag collapse,
// so a burst would otherwise arrive as a stack of notifications.

import type { Cancel, Clock } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError, isInvariantError } from "@keel-kit/result/invariant";
import type { PushPayload } from "./payload.ts";

/** One group of a batch, as render and deliver see it. */
export interface DigestGroup<M> {
  /** The groupKey of its messages; undefined for a message sent alone. */
  key: string | undefined;
  /** The messages in order of first arrival, the latest per dedupeKey. */
  messages: readonly M[];
}

export interface DigestOptions<M> {
  /** How long after the first pending message the batch is sent. */
  windowMs: number;
  clock: Clock;
  /** Messages with the same key are one message; the latest wins and keeps the first one's place. */
  dedupeKey(m: M): string;
  /**
   * Messages with the same key share one push; undefined sends the message alone. Carries every grouping
   * dimension. A failed render or delivery is logged with it as `group`, so keep it free of message text.
   */
  groupKey(m: M): string | undefined;
  /** One payload for a group, also for a group of one. */
  render(g: readonly M[]): PushPayload;
  /**
   * Sends one rendered payload. The group says whom it is for (its key and messages), so routing data such
   * as the owner stays out of the payload the device receives.
   */
  deliver(p: PushPayload, group: DigestGroup<M>): Promise<void>;
  logger?: Logger;
}

export interface Digest<M> {
  /**
   * Queues a message; the first one of a batch arms the window. dedupeKey and groupKey run here, so one
   * that throws reaches the caller and loses nothing already queued.
   */
  add(m: M): void;
  /**
   * Sends everything pending now and waits for every send already under way, also one the window started.
   * Idempotent; never rejects for a failed render or delivery.
   */
  flush(): Promise<void>;
}

interface Pending<M> {
  m: M;
  group: string | undefined;
}

/**
 * Coalesces messages within windowMs, measured from the first pending message (a later one does not move
 * it). add() arms a timer on the first pending message; flush() cancels it and sends the batch. Register
 * flush as a periodic safety net and as a shutdown hook. Groups are never merged, and one failed render or
 * delivery never loses the others: it is logged. An InvariantError (a bug) rejects a manual flush; on the
 * window's own flush it is rethrown as uncaught.
 */
export function createDigest<M>(o: DigestOptions<M>): Digest<M> {
  if (!Number.isFinite(o.windowMs) || o.windowMs <= 0)
    throw new InvariantError("createDigest: windowMs must be positive and finite");
  const logger = o.logger ?? noopLogger;
  let pending = new Map<string, Pending<M>>();
  let cancel: Cancel | undefined;
  const inFlight = new Set<Promise<void>>();

  const sendBatch = async (batch: readonly Pending<M>[]): Promise<void> => {
    const groups: { key: string | undefined; messages: M[] }[] = [];
    const byKey = new Map<string, M[]>();
    for (const { m, group: key } of batch) {
      if (key === undefined) {
        groups.push({ key, messages: [m] });
        continue;
      }
      const group = byKey.get(key);
      if (group === undefined) {
        const fresh = [m];
        byKey.set(key, fresh);
        groups.push({ key, messages: fresh });
      } else group.push(m);
    }
    await Promise.all(
      groups.map(async (g) => {
        const size = g.messages.length;
        let p: PushPayload;
        try {
          p = o.render(g.messages);
        } catch (e) {
          if (isInvariantError(e)) throw e;
          logger.error("push.digest_render_failed", { group: g.key, size, err: e });
          return;
        }
        try {
          await o.deliver(p, g);
        } catch (e) {
          if (isInvariantError(e)) throw e;
          logger.error("push.digest_deliver_failed", { group: g.key, size, err: e });
        }
      }),
    );
  };

  const flush = async (): Promise<void> => {
    cancel?.();
    cancel = undefined;
    const batch = [...pending.values()];
    pending = new Map();
    const earlier = [...inFlight];
    if (batch.length > 0) {
      const sending = sendBatch(batch);
      inFlight.add(sending);
      // Removed once settled; the rejection itself reaches this flush's caller below.
      void sending.then(
        () => inFlight.delete(sending),
        () => inFlight.delete(sending),
      );
      earlier.push(sending);
    }
    const settled = await Promise.allSettled(earlier);
    const bug = settled.find(
      (r): r is PromiseRejectedResult => r.status === "rejected" && isInvariantError(r.reason),
    );
    if (bug !== undefined) throw bug.reason;
  };

  return {
    add(m) {
      const key = o.dedupeKey(m);
      const group = o.groupKey(m);
      // Map.set on a present key keeps its place.
      pending.set(key, { m, group });
      cancel ??= o.clock.setTimeout(() => {
        cancel = undefined;
        flush().catch((e: unknown) => {
          if (isInvariantError(e))
            queueMicrotask(() => {
              throw e;
            });
          else logger.error("push.digest_flush_failed", { err: e });
        });
      }, o.windowMs);
    },
    flush,
  };
}
