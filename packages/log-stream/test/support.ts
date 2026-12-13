// Test rigs: the SSE and WebSocket transports wired to the serve loop with base's fakes, no sockets.
import { type Json, type WebSocketLike, WS_STATE } from "@keel-kit/base";
import { type FakeClock, fakeClock } from "@keel-kit/base/testing/clock";
import { fakeFetch } from "@keel-kit/base/testing/fetch";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { type FakeWebSocket, webSocketHub } from "@keel-kit/base/testing/web-socket";
import {
  composeVersionOf,
  createEventLog,
  type EventLog,
  type LogStore,
  type TypedBody,
} from "@keel-kit/event-log";
import { contractEventTypes } from "@keel-kit/event-log/testing";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { ok } from "@keel-kit/result";
import { type LogTransport, sseTransport, wsTransport } from "../src/client.ts";
import { createWsSubscriptions, type ServeOptions, sseResponse } from "../src/server.ts";
import type { TransportFactory, TransportUnderTest } from "../src/testing.ts";
import type { ServerMessage } from "../src/wire.ts";

export const BASE_URL = "https://example.org";

export function note(text: string): TypedBody {
  const body = { type: "test.note", text };
  return body;
}

export interface Setup {
  clock: FakeClock;
  store: LogStore;
  log: EventLog;
  serve: ServeOptions;
  /** Moves the fake clock by 0: every pending callback and stream read runs. */
  settle(rounds?: number): Promise<void>;
  until(ready: () => boolean, what: string): Promise<void>;
}

export async function setup(o?: Partial<ServeOptions> & { maxQueued?: number }): Promise<Setup> {
  const clock = fakeClock({ now: 1_000 });
  const store = memoryLogStore<TypedBody>({
    clock,
    versionOf: composeVersionOf(contractEventTypes),
  });
  const log = createEventLog<TypedBody>({
    reader: store,
    writer: store,
    clock,
    maxQueued: o?.maxQueued ?? 16,
    readPage: { limit: 100, maxBytes: 1_000_000 },
  });
  await log.start();
  const serve: ServeOptions = {
    maxReplay: 50,
    replayPage: { limit: 10, maxBytes: 1_000_000 },
    keepAliveMs: 60_000,
    writeTimeoutMs: 10_000,
    clock,
    authorize: async () => ok(),
    ...o,
  };
  const settle = async (rounds = 1): Promise<void> => {
    for (let i = 0; i < rounds; i++) await clock.advance(0);
  };
  return {
    clock,
    store,
    log,
    serve,
    settle,
    async until(ready, what) {
      for (let i = 0; i < 300 && !ready(); i++) await settle();
      if (!ready()) throw new Error(`timed out waiting for ${what}`);
    },
  };
}

/** Splits every chunk into pieces of `size` bytes, to exercise the incremental SSE decoder. */
function rechunk(body: ReadableStream<Uint8Array>, size: number): ReadableStream<Uint8Array> {
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        for (let i = 0; i < chunk.byteLength; i += size)
          controller.enqueue(chunk.slice(i, i + size));
      },
    }),
  );
}

export interface SseRig {
  transport: LogTransport;
  /** Every connection the transport opened, with what it delivered. */
  conns: { messages: ServerMessage[]; closed: boolean }[];
  /** Errors every open response stream, as a dropped network would. */
  dropAll(): void;
  /** The requests the fake fetch saw. */
  requests(): readonly Request[];
}

/** sseTransport over a fake fetch whose route answers with sseResponse; `chunk` re-chunks the bytes. */
export function sseRig(log: EventLog, serve: ServeOptions, o?: { chunk?: number }): SseRig {
  const f = fakeFetch();
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  f.on(
    "GET",
    (url) => url.pathname.startsWith("/log/"),
    async (request) => {
      const scope = decodeURIComponent(new URL(request.url).pathname.slice("/log/".length));
      const response = await sseResponse({ ...serve, log, scope, request });
      if (response.body === null || response.status !== 200) return response;
      const source = o?.chunk === undefined ? response.body : rechunk(response.body, o.chunk);
      const reader = source.getReader();
      let mine: ReadableStreamDefaultController<Uint8Array> | undefined;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          mine = c;
          streams.add(c);
        },
        async pull(c) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              streams.delete(c);
              c.close();
            } else c.enqueue(value);
          } catch (e) {
            c.error(e);
          }
        },
        cancel(reason) {
          if (mine !== undefined) streams.delete(mine);
          return reader.cancel(reason);
        },
      });
      return new Response(body, { status: response.status, headers: response.headers });
    },
  );
  const inner = sseTransport({
    url: (scope) => `${BASE_URL}/log/${encodeURIComponent(scope)}`,
    fetch: f.fetch,
  });
  const conns: SseRig["conns"] = [];
  return {
    conns,
    transport: {
      open(scope, from) {
        const conn = inner.open(scope, from);
        const seen = { messages: [] as ServerMessage[], closed: false };
        conns.push(seen);
        conn.onMessage((m) => seen.messages.push(m));
        conn.onEnd(() => {
          seen.closed = true;
        });
        return {
          onMessage: (fn) => conn.onMessage(fn),
          onEnd: (fn) => conn.onEnd(fn),
          close() {
            seen.closed = true;
            conn.close();
          },
        };
      },
    },
    dropAll() {
      for (const c of Array.from(streams)) {
        streams.delete(c);
        c.error(new TypeError("network dropped"));
      }
    },
    requests: () => f.requests,
  };
}

export const sseFactory =
  (o?: { chunk?: number }): TransportFactory =>
  async (log, serve): Promise<TransportUnderTest> => {
    const rig = sseRig(log, serve, o);
    return { open: (scope, from) => rig.transport.open(scope, from), dropAll: () => rig.dropAll() };
  };

export interface WsRig {
  transport: LogTransport;
  /** The client's current socket as the transport sees it. */
  socket(): WebSocketLike;
  /** Raw frames the client sent on every socket so far, parsed. */
  sent(): unknown[];
  /** Drops the current socket (code 1006); the next open connects a new one, as an app would. */
  fail(): Promise<void>;
}

/**
 * wsTransport on fake sockets whose server end is createWsSubscriptions: what the client sends is handed
 * to handle(), and what the server sends arrives as socket messages. Once a socket failed, the next
 * socket() connects a fresh one with its own server end.
 */
export async function wsRig(
  log: EventLog,
  serve: ServeOptions,
  o?: { maxSubscriptions?: number; options?: Json },
): Promise<WsRig> {
  const hub = webSocketHub();
  const all: FakeWebSocket[] = [];
  const connect = (): { fake: FakeWebSocket; socket: WebSocketLike } => {
    const fake = hub.connect("wss://example.org/socket");
    all.push(fake);
    const server = createWsSubscriptions({
      ...serve,
      log,
      maxSubscriptions: o?.maxSubscriptions ?? 8,
      send: (text) => void fake.message(text),
    });
    fake.addEventListener("close", () => server.close());
    const socket: WebSocketLike = {
      get url() {
        return fake.url;
      },
      get readyState() {
        return fake.readyState;
      },
      send(data) {
        fake.send(data);
        if (typeof data === "string") queueMicrotask(() => server.handle(data));
      },
      close: (code, reason) => fake.close(code, reason),
      addEventListener: (type, listener) => fake.addEventListener(type, listener),
      removeEventListener: (type, listener) => fake.removeEventListener(type, listener),
    };
    return { fake, socket };
  };
  let current = connect();
  await current.fake.open();
  const socket = (): WebSocketLike => {
    if (current.fake.readyState >= WS_STATE.closing) {
      current = connect();
      void current.fake.open();
    }
    return current.socket;
  };
  return {
    socket,
    transport: wsTransport({
      socket,
      ids: sequentialIds("sub-"),
      ...(o?.options === undefined ? {} : { options: o.options }),
    }),
    sent: () => all.flatMap((f) => f.sent.map((d) => (typeof d === "string" ? JSON.parse(d) : d))),
    fail: () => current.fake.fail(),
  };
}

export const wsFactory: TransportFactory = async (log, serve) => {
  const rig = await wsRig(log, serve);
  return { open: (scope, from) => rig.transport.open(scope, from), dropAll: () => void rig.fail() };
};
