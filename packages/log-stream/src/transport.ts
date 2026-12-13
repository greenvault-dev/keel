// The client side of the wire: a transport opens one connection per subscription and hands follow() its
// messages. SSE runs on fetch (a native EventSource cannot set headers and reconnects with a stale id);
// WebSocket multiplexes subscriptions on the app's socket.
import {
  type FetchLike,
  type IdSource,
  type Json,
  type SocketCloseEvent,
  type SocketMessageEvent,
  type WebSocketLike,
  WS_STATE,
} from "@keel-kit/base";
import { formatCursor } from "@keel-kit/event-log";
import { ErrorBody } from "@keel-kit/result/http";
import { frameObject, LOG_CHANNEL, SSE_FROM_PARAM, SSE_WIRE_PARAM } from "./names.ts";
import { readSseStream } from "./sse.ts";
import {
  type CloseReason,
  type From,
  type ServerMessage,
  ServerMessageSchema,
  StreamFailures,
  WIRE_VERSION,
} from "./wire.ts";

/**
 * How a connection ended: it dropped (the network, the server going away, a message that did not parse:
 * worth a reconnect), or the server refused it before streaming, with the close reason that refusal means.
 */
export type ConnectionEnd =
  | { reason: "dropped" }
  | { reason: "refused"; close: CloseReason; status?: number };

/**
 * One subscription on the wire. Nothing is delivered before the call that opened it returned, so
 * listeners added at once see every message. After close() nothing is delivered.
 */
export interface Connection {
  onMessage(fn: (m: ServerMessage) => void): void;
  /** Called once, when the connection ends by itself; not after close(). */
  onEnd(fn: (e: ConnectionEnd) => void): void;
  close(): void;
}

export interface LogTransport {
  open(scope: string, from: From): Connection;
}

/** A connection's listeners, with delivery cut off once it ended or was closed. */
function connectionState(): {
  conn: Connection;
  message(m: ServerMessage): void;
  end(e: ConnectionEnd): void;
  readonly open: boolean;
  onClose(fn: () => void): void;
} {
  const messages: ((m: ServerMessage) => void)[] = [];
  const ends: ((e: ConnectionEnd) => void)[] = [];
  const closers: (() => void)[] = [];
  let open = true;
  return {
    conn: {
      onMessage: (fn) => void messages.push(fn),
      onEnd: (fn) => void ends.push(fn),
      close() {
        if (!open) return;
        open = false;
        for (const fn of closers) fn();
      },
    },
    message(m) {
      if (open) for (const fn of messages) fn(m);
    },
    end(e) {
      if (!open) return;
      open = false;
      for (const fn of closers) fn();
      for (const fn of ends) fn(e);
    },
    get open() {
      return open;
    },
    onClose: (fn) => void closers.push(fn),
  };
}

/** The close reason an HTTP refusal means for a follower; undefined when a reconnect may help. */
function refusalOf(status: number, kind: string | undefined): CloseReason | undefined {
  if (kind !== undefined && StreamFailures.kinds.some((k) => k === kind)) {
    if (
      kind === "bad_cursor" ||
      kind === "bad_scope" ||
      kind === "gone" ||
      kind === "unauthorized" ||
      kind === "forbidden" ||
      kind === "wire_unsupported"
    )
      return kind;
  }
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 410) return "gone";
  return undefined;
}

/** Parses one message's JSON; undefined when it is not a server message. */
function parseMessage(data: string): ServerMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  const parsed = ServerMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Sets query parameters on a URL as written, absolute or relative (`/api/stream?x=1`): only the query
 * changes, so a browser resolves the result against its page as it would the original.
 */
export function withQuery(raw: string, params: Readonly<Record<string, string>>): string {
  const hashAt = raw.indexOf("#");
  const beforeHash = hashAt === -1 ? raw : raw.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : raw.slice(hashAt);
  const queryAt = beforeHash.indexOf("?");
  const path = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const query = new URLSearchParams(queryAt === -1 ? "" : beforeHash.slice(queryAt + 1));
  for (const [k, v] of Object.entries(params)) query.set(k, v);
  return `${path}?${query.toString()}${hash}`;
}

/**
 * Follows over SSE with fetch. A cursor goes out as the Last-Event-ID header, "head" as `?from=head`, and
 * `?wire=` names the wire version; `url` builds the rest and may be relative (a browser resolves it
 * against the page). A refusal (401, 403, 410, or a 4xx whose ErrorBody names a close reason) ends the
 * connection as refused with its close reason; anything else that ends the stream, a 5xx or a url() or
 * fetch that throws included, is a drop.
 */
export function sseTransport(o: {
  url(scope: string, from: From): string;
  fetch: FetchLike;
  headers?(): Record<string, string>;
}): LogTransport {
  return {
    open(scope, from) {
      const state = connectionState();
      const abort = new AbortController();
      state.onClose(() => abort.abort());
      const run = async (): Promise<void> => {
        const url = withQuery(o.url(scope, from), {
          [SSE_WIRE_PARAM]: String(WIRE_VERSION),
          ...(from === "head" ? { [SSE_FROM_PARAM]: "head" } : {}),
        });
        const headers: Record<string, string> = { ...o.headers?.(), accept: "text/event-stream" };
        if (from !== null && from !== "head") headers["last-event-id"] = formatCursor(from);
        const response = await o.fetch(url, { headers, signal: abort.signal });
        if (!response.ok || response.body === null) {
          let kind: string | undefined;
          try {
            const body = ErrorBody.safeParse(await response.json());
            if (body.success) kind = body.data.error;
          } catch {
            // no ErrorBody: judged by the status alone
          }
          const close = refusalOf(response.status, kind);
          return state.end(
            close === undefined
              ? { reason: "dropped" }
              : { reason: "refused", close, status: response.status },
          );
        }
        await readSseStream(response.body, (e) => {
          if (!state.open) return false;
          const m = parseMessage(e.data);
          if (m === undefined) {
            state.end({ reason: "dropped" });
            return false;
          }
          state.message(m);
          return undefined;
        });
        state.end({ reason: "dropped" });
      };
      run().catch(() => state.end({ reason: "dropped" }));
      return state.conn;
    },
  };
}

/**
 * Follows over the app's WebSocket: `socket()` returns the current socket, or undefined while there is
 * none. Each open sends a subscribe with a fresh sub id once the socket is open; frames are tagged
 * { ch: "log", sub }. A closed message ends the connection after it is delivered, as the end of an SSE
 * stream does; the socket's close ends every connection on it as a drop. close() sends an unsubscribe.
 */
export function wsTransport(o: {
  socket(): WebSocketLike | undefined;
  ids: IdSource;
  options?: Json;
}): LogTransport {
  return {
    open(scope, from) {
      const state = connectionState();
      const sub = o.ids.next();
      const socket = o.socket();
      if (socket === undefined || socket.readyState >= WS_STATE.closing) {
        queueMicrotask(() => state.end({ reason: "dropped" }));
        return state.conn;
      }
      const send = (m: Record<string, unknown>): void => {
        try {
          socket.send(JSON.stringify({ ch: LOG_CHANNEL, ...m }));
        } catch {
          state.end({ reason: "dropped" });
        }
      };
      const subscribe = (): void =>
        send({
          t: "subscribe",
          sub,
          scope,
          from,
          wire: WIRE_VERSION,
          ...(o.options === undefined ? {} : { options: o.options }),
        });
      const onOpen = (): void => subscribe();
      const onMessage = (e: SocketMessageEvent): void => {
        if (typeof e.data !== "string") return;
        const frame = frameObject(e.data);
        if (frame === undefined || frame["ch"] !== LOG_CHANNEL || frame["sub"] !== sub) return;
        const { ch: _ch, sub: _sub, ...rest } = frame;
        const parsed = ServerMessageSchema.safeParse(rest);
        if (!parsed.success) return state.end({ reason: "dropped" });
        state.message(parsed.data);
        // The server ended this subscription; nothing more comes on it.
        if (parsed.data.t === "closed") state.end({ reason: "dropped" });
      };
      const onClose = (_e: SocketCloseEvent): void => state.end({ reason: "dropped" });
      socket.addEventListener("message", onMessage);
      socket.addEventListener("close", onClose);
      if (socket.readyState === WS_STATE.open) queueMicrotask(() => state.open && subscribe());
      else socket.addEventListener("open", onOpen);
      state.onClose(() => {
        socket.removeEventListener("message", onMessage);
        socket.removeEventListener("close", onClose);
        socket.removeEventListener("open", onOpen);
        if (socket.readyState === WS_STATE.open) {
          try {
            socket.send(JSON.stringify({ ch: LOG_CHANNEL, t: "unsubscribe", sub }));
          } catch {
            // the socket is going away; the server ends the subscription with it
          }
        }
      });
      return state.conn;
    },
  };
}
