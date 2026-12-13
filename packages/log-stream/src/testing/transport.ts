// log-stream/testing/transport (neutral): the in-process LogTransport. It runs the real serve loop and
// hands its messages over without serialising them; tests and development only.
import type { EventLog } from "@keel-kit/event-log";
import { type ServeOptions, serveScope } from "../serve.ts";
import type { Connection, ConnectionEnd, LogTransport } from "../transport.ts";
import type { ServerMessage } from "../wire.ts";

export interface MemoryTransport extends LogTransport {
  /** Connections not yet closed or ended. */
  readonly openConnections: number;
  /** Ends every open connection as a drop, as a network failure would. */
  dropAll(): void;
}

/**
 * A LogTransport over serveScope in this process: authorize sees only the scope. Messages arrive after the
 * call that sent them yields, never synchronously.
 */
export function memoryTransport(log: EventLog, serve: ServeOptions): MemoryTransport {
  const live = new Set<() => void>();
  return {
    open(scope, from) {
      const messages: ((m: ServerMessage) => void)[] = [];
      const ends: ((e: ConnectionEnd) => void)[] = [];
      let open = true;
      const finish = (e: ConnectionEnd | undefined): void => {
        if (!open) return;
        open = false;
        live.delete(drop);
        serving.stop();
        if (e !== undefined) for (const fn of ends) fn(e);
      };
      const drop = (): void => finish({ reason: "dropped" });
      live.add(drop);
      const serving = serveScope(
        log,
        scope,
        from,
        {
          async send(m) {
            await Promise.resolve();
            if (open) for (const fn of messages) fn(m);
          },
          close() {
            queueMicrotask(() => finish({ reason: "dropped" }));
          },
        },
        serve,
      );
      const conn: Connection = {
        onMessage: (fn) => void messages.push(fn),
        onEnd: (fn) => void ends.push(fn),
        close: () => finish(undefined),
      };
      return conn;
    },
    get openConnections() {
      return live.size;
    },
    dropAll() {
      for (const drop of Array.from(live)) drop();
    },
  };
}
