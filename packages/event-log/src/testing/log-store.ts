import { type IndexOptions, indexedLogStore } from "../indexed.ts";
import type { LogStore, TypedBody, Wakeups } from "../types.ts";
export type MemoryLogStoreOptions<B> = IndexOptions<B>;
export function memoryLogStore<B extends TypedBody>(cfg: MemoryLogStoreOptions<B>): LogStore<B> {
  return indexedLogStore(cfg);
}
/** In-process Wakeups: the test plays the notification connection. */
export interface MemoryWakeups extends Wakeups {
  /** Delivers a wake, as a notification would; nothing happens before start or after stop. */
  wake(scope: string, seq: number): void;
  /** Reports a restored connection, as after a dropped notification channel. */
  reconnect(): void;
  readonly started: boolean;
}

export function memoryWakeups(): MemoryWakeups {
  let handlers:
    | { onWake: (scope: string, seq: number) => void; onReconnect: () => void }
    | undefined;
  return {
    async start(onWake, onReconnect) {
      handlers = { onWake, onReconnect };
    },
    async stop() {
      handlers = undefined;
    },
    wake(scope, seq) {
      handlers?.onWake(scope, seq);
    },
    reconnect() {
      handlers?.onReconnect();
    },
    get started() {
      return handlers !== undefined;
    },
  };
}
