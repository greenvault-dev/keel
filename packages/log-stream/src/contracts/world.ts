// The world the log-stream contracts run in: event-log's memory store and hub on base's fake clock, the
// serve options the cases switch, and the transport under test wired to them.
import { type FakeClock, fakeClock } from "@keel-kit/base/testing/clock";
import type { CaseContext } from "@keel-kit/contract-kit";
import {
  type Change,
  composeVersionOf,
  createEventLog,
  type EventLog,
  type LogReader,
  type TypedBody,
} from "@keel-kit/event-log";
import { contractEventTypes } from "@keel-kit/event-log/testing";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { err, ok } from "@keel-kit/result";
import type { Authorize, ServeOptions } from "../serve.ts";
import type { Connection, ConnectionEnd, LogTransport } from "../transport.ts";
import { type ServerMessage, StreamFailures } from "../wire.ts";

/** A transport under test: the client end, and a way to drop every open connection as a network would. */
export interface TransportUnderTest extends LogTransport {
  /** Ends every open connection as the network failing would: each reports onEnd({ reason: "dropped" }). */
  dropAll(): void;
}

/**
 * Wires a transport to the serve loop: the implementation serves `log` with `serve` (its own server end,
 * for example sseResponse behind a fake fetch) and returns the client end with its dropAll.
 */
export type TransportFactory = (log: EventLog, serve: ServeOptions) => Promise<TransportUnderTest>;

/** The scope every case follows; a second one where two are needed. */
export const SCOPE = "contract-scope";
export const OTHER = "contract-other";
export const MAX_REPLAY = 5;

export interface World {
  readonly clock: FakeClock;
  readonly log: EventLog;
  readonly serve: ServeOptions;
  readonly transport: TransportUnderTest;
  /** The argument of every authorize call the server end made, in order. */
  readonly authorized: Parameters<Authorize>[0][];
  /** Lets every pending callback, stream read and timer due now run. */
  settle(): Promise<void>;
  /** Settles until `ready` holds; throws after a bounded number of rounds. */
  until(ready: () => boolean, what: string): Promise<void>;
  note(text: string, scope?: string): Promise<void>;
  /** Holds every replay page read until the returned release is called; the page is read before. */
  holdReads(): () => void;
  /** The number of reads held right now. */
  heldReads(): number;
  set valid(v: boolean);
  set refuse(kind: "unauthorized" | "forbidden" | undefined);
}

export interface Watch {
  readonly messages: ServerMessage[];
  readonly ends: ConnectionEnd[];
  readonly end: ConnectionEnd | undefined;
  readonly conn: Connection;
  readonly ts: () => string[];
  /** Seqs of entries and deltas delivered in replay and live messages, in order. */
  readonly seqs: () => number[];
}

/** A body of the contract's `test.` registry. */
export function noteBody(text: string): TypedBody {
  const body = { type: "test.note", text };
  return body;
}

export function seqOf(c: Change): number {
  return c.kind === "entry" ? c.entry.seq : c.seq;
}

/** The text of a test.note body. */
export function textOf(body: TypedBody): unknown {
  return Reflect.get(body, "text");
}

export function watch(conn: Connection): Watch {
  const messages: ServerMessage[] = [];
  const ends: ConnectionEnd[] = [];
  const w: Watch = {
    messages,
    ends,
    get end() {
      return ends[0];
    },
    conn,
    ts: () => messages.map((m) => m.t),
    seqs: () =>
      messages.flatMap((m) => (m.t === "replay" || m.t === "live" ? m.changes.map(seqOf) : [])),
  };
  conn.onMessage((m) => messages.push(m));
  conn.onEnd((e) => void ends.push(e));
  return w;
}

export async function world(make: TransportFactory, ctx: CaseContext): Promise<World> {
  const clock = fakeClock({ now: 1_000 });
  const store = memoryLogStore<TypedBody>({
    clock,
    versionOf: composeVersionOf(contractEventTypes),
  });
  const held: (() => void)[] = [];
  let holding = false;
  const reader: LogReader = {
    async read(scope, after, o) {
      const page = await store.read(scope, after, o);
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      return page;
    },
    window: (scope, o) => store.window(scope, o),
    head: (scope) => store.head(scope),
  };
  const log = createEventLog<TypedBody>({
    reader,
    writer: store,
    clock,
    maxQueued: 16,
    readPage: { limit: 100, maxBytes: 1_000_000 },
  });
  await log.start();
  let valid = true;
  let refuse: "unauthorized" | "forbidden" | undefined;
  const authorized: Parameters<Authorize>[0][] = [];
  const serve: ServeOptions = {
    maxReplay: MAX_REPLAY,
    replayPage: { limit: 2, maxBytes: 1_000_000 },
    keepAliveMs: 1_000,
    writeTimeoutMs: 5_000,
    clock,
    authorize: async (a) => {
      authorized.push(a);
      return refuse === undefined ? ok() : err(StreamFailures.make(refuse, `refused as ${refuse}`));
    },
    revalidate: async () => valid,
  };
  const transport = await make(log, serve);
  const settle = (): Promise<void> => clock.advance(0);
  ctx.onCleanup(() => log.stop());
  return {
    clock,
    log,
    serve,
    transport,
    authorized,
    settle,
    async until(ready, what) {
      for (let i = 0; i < 200; i++) {
        if (ready()) return;
        if (ctx.signal.aborted) break;
        await settle();
      }
      if (!ready()) throw new Error(`timed out waiting for ${what}`);
    },
    async note(text, scope = SCOPE) {
      await log.write(scope, [{ op: "append", body: noteBody(text) }]);
    },
    holdReads() {
      holding = true;
      return () => {
        holding = false;
        for (const r of held.splice(0)) r();
      };
    },
    heldReads: () => held.length,
    set valid(v: boolean) {
      valid = v;
    },
    set refuse(kind: "unauthorized" | "forbidden" | undefined) {
      refuse = kind;
    },
  };
}

export function open(w: World, ctx: CaseContext, ...args: Parameters<LogTransport["open"]>): Watch {
  const conn = w.transport.open(...args);
  ctx.onCleanup(() => conn.close());
  return watch(conn);
}

/** The scopes authorize was asked about, in order. */
export function authorizedScopes(w: World): string[] {
  return w.authorized.map((a) => a.scope);
}
