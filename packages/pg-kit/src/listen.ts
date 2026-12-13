// The one LISTEN implementation: a dedicated connection that re-LISTENs every channel after it is lost.
import {
  type BackoffPolicy,
  type Cancel,
  type Clock,
  type Random,
  retry,
  sleep,
} from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, InvariantError, ok, type Result } from "@keel-kit/result";
import { type Client, escapeIdentifier, type Notification } from "pg";
import { type ConnectFailure, ConnectFailures } from "./index.ts";
import { connectOnce } from "./internal/connect.ts";
import { MAX_IDENTIFIER_BYTES } from "./internal/sql.ts";

export interface Listener {
  /**
   * Calls fn with the payload of every notification on the channel. The first handler of a channel
   * LISTENs on it, and cancelling the last one UNLISTENs. A channel may be added before or after start.
   */
  listen(channel: string, fn: (payload: string) => void): Cancel;
  /**
   * Calls fn after the connection was lost and every channel is LISTENed again on a new one. A
   * notification sent while no connection listened is lost, so a consumer re-reads its source here.
   */
  onReconnect(fn: () => void): Cancel;
  /** Resolves once the first connection listens on every channel, however long that takes. */
  start(): Promise<void>;
  /** Stops reconnecting and closes the connection. */
  stop(): Promise<void>;
}

export interface ListenerOptions {
  /** A direct or session-pooled URL; LISTEN does not work through a transaction pooler. */
  directUrl: string;
  applicationName: string;
  backoff: BackoffPolicy;
  clock: Clock;
  random: Random;
  /** Bounds each connect on the clock; default 10 000. */
  connectTimeoutMs?: number;
  logger?: Logger;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const NOOP = (): void => {};

/** True for 1, 2, 4, 8 and so on: the failures of one outage that are logged at warn. */
function loggedLoud(failures: number): boolean {
  return (failures & (failures - 1)) === 0;
}

function checkChannel(channel: string): void {
  if (channel === "" || Buffer.byteLength(channel, "utf8") > MAX_IDENTIFIER_BYTES) {
    throw new InvariantError(`a channel name has 1 to ${MAX_IDENTIFIER_BYTES} bytes`);
  }
}

/**
 * A listener on its own connection. Connects go through base `retry` under `backoff`, each bounded by
 * connectTimeoutMs; when the policy's attempts are spent the listener waits `backoff.maxMs` and starts
 * over, so it never gives up while started. A lost connection (an error, a backend kill, a server
 * restart) is replaced the same way. Of one outage's failed connects, the 1st, 2nd, 4th, 8th and so on log
 * `pg.listen.connect_failed` at warn and the rest at debug; `pg.listen.connected` carries `afterFailures`.
 */
export function createListener(o: ListenerOptions): Listener {
  const logger = o.logger ?? noopLogger;
  const timeoutMs = o.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const handlers = new Map<string, Set<(payload: string) => void>>();
  const reconnectHandlers = new Set<() => void>();
  let client: Client | undefined;
  let controller: AbortController | undefined;
  let connecting: Promise<void> | undefined;
  let connectedBefore = false;
  // Consecutive failed connects since the last connection, across retry rounds.
  let failures = 0;
  let markReady: () => void = NOOP;

  const dispatch = (message: Notification): void => {
    const set = handlers.get(message.channel);
    if (set === undefined) return;
    for (const fn of set) {
      try {
        fn(message.payload ?? "");
      } catch (e) {
        logger.error("pg.listen.handler_failed", { channel: message.channel, err: e });
      }
    }
  };

  const command = (c: Client, verb: "LISTEN" | "UNLISTEN", channel: string): void => {
    c.query(`${verb} ${escapeIdentifier(channel)}`).catch((e: unknown) => {
      // A failed command means the connection is going away; its error or end event reconnects.
      logger.debug("pg.listen.command_failed", { verb, channel, err: e });
    });
  };

  const connectRetried = (signal: AbortSignal) =>
    retry(
      async (attempt): Promise<Result<Client, ConnectFailure>> => {
        const made = await connectOnce(
          { connectionString: o.directUrl, application_name: o.applicationName, keepAlive: true },
          timeoutMs,
          o.clock,
        );
        if (made.ok) return ok(made.client);
        failures += 1;
        // An outage under a short backoff fails many times a minute: warn on the 1st, 2nd, 4th, 8th and
        // so on, and log the rest at debug, so a long outage stays visible without flooding the log.
        const fields = { attempt, failures, err: made.cause };
        if (loggedLoud(failures)) logger.warn("pg.listen.connect_failed", fields);
        else logger.debug("pg.listen.connect_failed", fields);
        return err(
          ConnectFailures.make(
            "timeout",
            "listener connect failed",
            { attempts: attempt },
            made.cause,
          ),
        );
      },
      { policy: o.backoff, clock: o.clock, random: o.random, signal },
    );

  const lost = (c: Client, cause: unknown): void => {
    if (c !== client) return;
    client = undefined;
    logger.warn("pg.listen.lost", { err: cause });
    c.end().catch(() => {});
    if (controller !== undefined && !controller.signal.aborted) {
      connecting = connect(controller.signal);
    }
  };

  async function connect(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const made = await connectRetried(signal);
      if (signal.aborted) {
        if (made.ok) await made.value.end().catch(() => {});
        return;
      }
      if (!made.ok) {
        if (made.error.kind === "aborted") return;
        logger.error("pg.listen.retry_exhausted", { attempts: made.error.attempts });
        await sleep(o.backoff.maxMs, { clock: o.clock, signal });
        continue;
      }
      const c = made.value;
      client = c;
      c.on("notification", dispatch);
      c.on("error", (e) => lost(c, e));
      c.on("end", () => lost(c, new Error("the listener connection ended")));
      try {
        // Every channel known now; one added meanwhile is LISTENed by listen() on this client.
        for (const channel of handlers.keys()) {
          await c.query(`LISTEN ${escapeIdentifier(channel)}`);
        }
      } catch (e) {
        lost(c, e);
        return;
      }
      if (c !== client) return;
      logger.info("pg.listen.connected", { channels: handlers.size, afterFailures: failures });
      failures = 0;
      if (connectedBefore) {
        for (const fn of reconnectHandlers) {
          try {
            fn();
          } catch (e) {
            logger.error("pg.listen.handler_failed", { err: e });
          }
        }
      }
      connectedBefore = true;
      markReady();
      return;
    }
  }

  return {
    listen(channel, fn) {
      checkChannel(channel);
      let set = handlers.get(channel);
      if (set === undefined) {
        set = new Set();
        handlers.set(channel, set);
        if (client !== undefined) command(client, "LISTEN", channel);
      }
      set.add(fn);
      const own = set;
      return () => {
        if (!own.delete(fn) || own.size > 0 || handlers.get(channel) !== own) return;
        handlers.delete(channel);
        if (client !== undefined) command(client, "UNLISTEN", channel);
      };
    },
    onReconnect(fn) {
      reconnectHandlers.add(fn);
      return () => {
        reconnectHandlers.delete(fn);
      };
    },
    async start() {
      if (controller !== undefined) throw new InvariantError("the listener is already started");
      controller = new AbortController();
      connectedBefore = false;
      failures = 0;
      const ready = new Promise<void>((resolve) => {
        markReady = resolve;
      });
      connecting = connect(controller.signal);
      await ready;
    },
    async stop() {
      if (controller === undefined) return;
      controller.abort();
      controller = undefined;
      markReady();
      await connecting;
      const c = client;
      client = undefined;
      if (c !== undefined) await c.end().catch(() => {});
    },
  };
}
