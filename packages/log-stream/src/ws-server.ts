// Multiplexed WebSocket subscriptions: one serve loop per subscription on the app's socket, every frame
// tagged { ch: "log", sub }.
import type { EventLog } from "@keel-kit/event-log";
import { noopLogger } from "@keel-kit/log";
import { InvariantError } from "@keel-kit/result";
import { frameObject, LOG_CHANNEL } from "./names.ts";
import { closeReasonFor, type ServeOptions, type StartedServe, startServe } from "./serve.ts";
import {
  type ClientMessage,
  ClientMessageSchema,
  MAX_SUB_LENGTH,
  MIN_WIRE_VERSION,
  negotiatedWire,
  type ServerMessage,
  WIRE_VERSION,
} from "./wire.ts";

/** The text of one server message for one subscription. */
export function wsText(sub: string, m: ServerMessage): string {
  return JSON.stringify({ ch: LOG_CHANNEL, sub, ...m });
}

export interface WsSubscriptions {
  /** Takes one frame from the socket; false when it is not a log frame, so the app routes it elsewhere. */
  handle(raw: unknown): boolean;
  /** Ends every subscription; call it when the socket closes. */
  close(): void;
}

/**
 * Serves log subscriptions on one socket. Each subscribe is authorized on its own, with its options, so
 * multiplexing never reaches a scope that was not authorized. maxSubscriptions bounds the serve loops in
 * flight on the socket, counting a stopped one until its authorize or store read returned, so a client
 * that cycles subscribe and unsubscribe cannot pile up work. A subscribe past it, or a malformed one that
 * names its sub, is answered with closed unavailable, and one whose only fault is a malformed `from` with
 * closed bad_cursor; a sub longer than MAX_SUB_LENGTH is not answered; a second subscribe with the same sub replaces the
 * first; an unsubscribe of an unknown sub does nothing. hello comes first on every subscription and names
 * the lower of the follower's wire and this one. Keep-alive pings belong to the app's socket; revalidate
 * still runs every keepAliveMs. `send` may return a promise that resolves once the socket took the text
 * (for example after its buffer drained): the write timeout then applies, as on SSE.
 */
export function createWsSubscriptions(
  o: ServeOptions & {
    log: EventLog;
    send(text: string): void | Promise<void>;
    maxSubscriptions: number;
  },
): WsSubscriptions {
  if (!Number.isSafeInteger(o.maxSubscriptions) || o.maxSubscriptions < 1)
    throw new InvariantError(
      `maxSubscriptions ${o.maxSubscriptions} must be a whole number from 1`,
    );
  const logger = o.logger ?? noopLogger;
  const subs = new Map<string, StartedServe>();
  /** Loops stopped while their authorize or store read was still running; they count until it returned. */
  const stopping = new Set<StartedServe>();
  const idle = new WeakSet<StartedServe>();
  let closed = false;

  const stop = (sub: string): void => {
    const s = subs.get(sub);
    if (s === undefined) return;
    subs.delete(sub);
    s.stop();
    if (!idle.has(s)) stopping.add(s);
  };

  const sendTo = async (sub: string, m: ServerMessage): Promise<void> => {
    if (closed) return;
    try {
      await o.send(wsText(sub, m));
    } catch (e) {
      logger.debug("log_stream.ws_send_failed", { sub, err: e });
    }
  };

  const subscribe = (m: Extract<ClientMessage, { t: "subscribe" }>): void => {
    stop(m.sub);
    if (subs.size + stopping.size >= o.maxSubscriptions) {
      logger.warn("log_stream.ws_subscription_limit", { limit: o.maxSubscriptions });
      void sendTo(m.sub, { t: "closed", reason: "unavailable" });
      return;
    }
    let serving: StartedServe | undefined;
    serving = startServe(
      o.log,
      m.scope,
      m.from,
      {
        send: (msg) => sendTo(m.sub, msg),
        close: () => {
          if (serving !== undefined && subs.get(m.sub) === serving) subs.delete(m.sub);
        },
      },
      o,
      async () => {
        if (m.wire < MIN_WIRE_VERSION) return "wire_unsupported";
        const allowed = await o.authorize({
          scope: m.scope,
          ...(m.options === undefined ? {} : { options: m.options }),
        });
        return allowed.ok ? undefined : closeReasonFor(allowed.error);
      },
      m.wire < MIN_WIRE_VERSION ? WIRE_VERSION : negotiatedWire(m.wire),
    );
    const started = serving;
    subs.set(m.sub, started);
    // The loop may have ended before it was registered.
    void started.done.then(() => {
      if (subs.get(m.sub) === started) subs.delete(m.sub);
    });
    void started.idle.then(() => {
      idle.add(started);
      stopping.delete(started);
    });
  };

  return {
    handle(raw) {
      const frame = frameObject(raw);
      if (frame === undefined || frame["ch"] !== LOG_CHANNEL) return false;
      if (closed) return true;
      const { ch: _ch, ...rest } = frame;
      const parsed = ClientMessageSchema.safeParse(rest);
      if (!parsed.success) {
        const sub = rest["sub"];
        const issues = parsed.error.issues;
        logger.warn("log_stream.ws_bad_message", { issues: issues.length });
        // A subscribe whose only fault is its `from` is a cursor the server cannot read: final, as on SSE.
        const badCursor = rest["t"] === "subscribe" && issues.every((i) => i.path[0] === "from");
        if (typeof sub === "string" && sub !== "" && sub.length <= MAX_SUB_LENGTH)
          void sendTo(sub, { t: "closed", reason: badCursor ? "bad_cursor" : "unavailable" });
        return true;
      }
      const m = parsed.data;
      if (m.t === "subscribe") subscribe(m);
      else stop(m.sub);
      return true;
    },
    close() {
      closed = true;
      for (const s of subs.values()) s.stop();
      subs.clear();
    },
  };
}
