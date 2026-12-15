import type { AgentEventBody } from "@keel-kit/agent-contract";
import type { Cancel, Clock } from "@keel-kit/base";
export interface DeltaCoalescer {
  push(body: AgentEventBody): void;
  drain(): Promise<void>;
}
export interface CoalescerOptions {
  windowMs: number;
  maxBytes: number;
  clock: Clock;
  flush(bodies: AgentEventBody[]): Promise<void>;
}

/** Consecutive deltas of one stream share a row. A non-delta is an ordering barrier.
 * A failed flush leaves the tail rejected so the next drain observes the failure. */
export function createDeltaCoalescer(o: CoalescerOptions): DeltaCoalescer {
  const encoder = new TextEncoder();
  let tail = Promise.resolve(),
    batch: AgentEventBody[] = [],
    bytes = 0,
    timer: Cancel | undefined;
  const drain = (): Promise<void> => {
    timer?.();
    timer = undefined;
    if (batch.length) {
      const bodies = batch;
      batch = [];
      bytes = 0;
      tail = tail.then(() => o.flush(bodies));
      void tail.catch(() => {});
    }
    return tail;
  };
  return {
    drain,
    push(body) {
      if (body.type !== "item_delta") {
        void drain();
        batch.push(body);
        void drain();
        return;
      }
      const size = encoder.encode(body.text).byteLength;
      if (bytes + size > o.maxBytes) void drain();
      const last = batch.at(-1);
      if (
        last?.type === "item_delta" &&
        last.itemId === body.itemId &&
        last.channel === body.channel
      )
        last.text += body.text;
      else batch.push({ ...body });
      bytes += size;
      if (bytes >= o.maxBytes || o.windowMs <= 0) void drain();
      else
        timer ??= o.clock.setTimeout(() => {
          void drain();
        }, o.windowMs);
    },
  };
}
