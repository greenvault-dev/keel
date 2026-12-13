// The notification payload, written by the store at commit and read by pgWakeups, and the Wakeups
// that ride the app's shared pg-kit Listener.
import type { Cancel } from "@keel-kit/base";
import type { Wakeups } from "@keel-kit/event-log";
import type { Listener } from "@keel-kit/pg-kit/listen";
import { InvariantError } from "@keel-kit/result";

/**
 * What a commit announces: `{scope, seq}` after a write that took seqs, and `{scope, seq: 0, reset:
 * true}` after resetScope or dropScope, whose seq does not rise.
 */
export interface LogNotice {
  scope: string;
  seq: number;
  reset?: true;
}

export function noticePayload(n: LogNotice): string {
  return JSON.stringify(n);
}

/** The notice in a payload, or undefined for anything another writer put on the channel. */
export function parseNotice(payload: string): LogNotice | undefined {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const scope: unknown = Reflect.get(value, "scope");
  const seq: unknown = Reflect.get(value, "seq");
  const reset: unknown = Reflect.get(value, "reset");
  if (typeof scope !== "string" || scope === "") return undefined;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return undefined;
  return reset === true ? { scope, seq, reset: true } : { scope, seq };
}

/**
 * Wakeups on the channel of the app's Listener. It opens no connection of its own: the app starts and
 * stops the Listener, so one connection serves the log and every other channel. A notice wakes the hub
 * with its seq; a reset notice wakes it with an unbounded seq, so a hub in another process re-reads,
 * sees the new epoch or the gone flag and closes its subscribers. A payload that is not a notice is
 * ignored. A reconnect of the Listener reports onReconnect, after which the hub re-reads every scope.
 *
 * Start the wakeups (that is, the hub) before starting the Listener. pg-kit's Listener LISTENs on every
 * channel registered before its start resolves, but a channel added to a running Listener is LISTENed
 * without waiting, so a notification committed in that gap is lost until the scope's next write.
 */
export function pgWakeups(o: { listener: Listener; channel: string }): Wakeups {
  let cancels: Cancel[] = [];
  return {
    async start(onWake, onReconnect) {
      if (cancels.length > 0) throw new InvariantError("the wakeups are already started");
      cancels = [
        o.listener.listen(o.channel, (payload) => {
          const notice = parseNotice(payload);
          if (notice === undefined) return;
          onWake(notice.scope, notice.reset === true ? Number.MAX_SAFE_INTEGER : notice.seq);
        }),
        o.listener.onReconnect(onReconnect),
      ];
    },
    async stop() {
      const open = cancels;
      cancels = [];
      for (const cancel of open) cancel();
    },
  };
}
