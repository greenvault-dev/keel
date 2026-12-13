import type { BackoffPolicy } from "@keel-kit/base";
import { fakeFetch } from "@keel-kit/base/testing/fetch";
import { seededRandom } from "@keel-kit/base/testing/random";
import {
  composeVersionOf,
  createEventLog,
  type EventLog,
  type TypedBody,
} from "@keel-kit/event-log";
import { contractEventTypes } from "@keel-kit/event-log/testing";
import type { Logger } from "@keel-kit/log";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { err, InvariantError, ok } from "@keel-kit/result";
import { ErrorBody } from "@keel-kit/result/http";
import { describe, expect, it } from "vitest";
import {
  createPusher,
  type DropReason,
  type IngestItem,
  type IngestOptions,
  ingestResponse,
} from "../src/ingest.ts";
import { StreamFailures } from "../src/wire.ts";
import { BASE_URL, note, setup } from "./support.ts";

const versionOf = composeVersionOf(contractEventTypes);

const SCOPE = "s";
const URL_ = `${BASE_URL}/ingest`;
const POLICY: BackoffPolicy = { baseMs: 100, maxMs: 1_000, jitter: "none" };

interface Rig {
  s: Awaited<ReturnType<typeof setup>>;
  posts: { batch: number; items: unknown[] }[];
  /** Holds every answer until release() while set. */
  hold: boolean;
  release(): void;
  /** Answers the next n POSTs with this response instead of the handler (after landing when `lost`). */
  answers: (Response | "lost")[];
  ephemerals: string[];
  dropped: number[];
  why: DropReason[];
  /** The headers of every POST. */
  headers: Headers[];
  pusher: ReturnType<typeof createPusher<TypedBody>>;
}

async function rig(o?: {
  maxBufferBytes?: number;
  maxBatchBytes?: number;
  quietMs?: number;
  backoff?: BackoffPolicy;
  headers?: () => Record<string, string>;
  logger?: Logger;
}): Promise<Rig> {
  const s = await setup();
  const f = fakeFetch();
  const waiting: (() => void)[] = [];
  const dropped: number[] = [];
  const why: DropReason[] = [];
  const pusher = createPusher<TypedBody>({
    url: URL_,
    scope: SCOPE,
    producerId: "turn-1",
    fetch: f.fetch,
    clock: s.clock,
    random: seededRandom(1),
    backoff: o?.backoff ?? POLICY,
    batchMs: 10,
    quietMs: o?.quietMs ?? 1_000_000,
    maxBatchBytes: o?.maxBatchBytes ?? 10_000,
    maxBufferBytes: o?.maxBufferBytes ?? 100_000,
    onDropped: (n, w) => {
      dropped.push(n);
      why.push(w);
    },
    ...(o?.headers === undefined ? {} : { headers: o.headers }),
    ...(o?.logger === undefined ? {} : { logger: o.logger }),
  });
  const r: Rig = {
    s,
    posts: [],
    hold: false,
    release: () => {
      for (const w of waiting.splice(0)) w();
    },
    answers: [],
    ephemerals: [],
    dropped,
    why,
    headers: [],
    pusher,
  };
  f.on("POST", "/ingest", async (request) => {
    const copy = request.clone();
    r.headers.push(request.headers);
    r.posts.push(await copy.json());
    if (r.hold) await new Promise<void>((resolve) => waiting.push(resolve));
    const answer = r.answers.shift();
    if (answer instanceof Response) return answer;
    const response = await ingestResponse({
      log: s.log,
      scope: SCOPE,
      request,
      authorize: async () => ok(),
      authorizeProducer: async () => ok(),
      versionOf,
      maxBodyBytes: 10_000,
    });
    // The pusher is gone between the POST and its answer: the batch landed, the answer never arrives.
    if (answer === "lost") throw new TypeError("connection reset");
    return response;
  });
  s.log.subscribe(SCOPE, {
    frame: () => {},
    ephemeral: (b) => void r.ephemerals.push(String(Reflect.get(b, "text"))),
  });
  return r;
}

const write = (text: string): IngestItem<TypedBody> => ({
  write: { op: "append", body: note(text) },
});
const publish = (text: string): IngestItem<TypedBody> => ({ publish: note(text) });

async function texts(r: Rig): Promise<string[]> {
  const page = await r.s.log.read(SCOPE, 0, { limit: 100, maxBytes: 1_000_000 });
  return page.entries.map((e) => String(Reflect.get(e.body, "text")));
}

describe("createPusher with ingestResponse", () => {
  it.each([
    ["a batch of writes and an ephemeral", [write("a"), publish("e")]],
    ["a batch of ephemerals only", [publish("e")]],
  ])("a retried batch lands once: %s", async (_, items) => {
    const r = await rig();
    r.answers.push("lost");
    for (const i of items) r.pusher.push(i);
    const flushed = r.pusher.flush();
    await r.s.clock.advance(100);
    await flushed;
    await r.s.settle(2);
    expect(r.posts.map((p) => p.batch)).toEqual([1, 1]);
    expect(await texts(r)).toEqual(items.some((i) => "write" in i) ? ["a"] : []);
    expect(r.ephemerals).toEqual(["e"]);
    expect(r.dropped).toEqual([]);
  });

  it("reports a batch dropped as duplicate when an earlier pusher already used its producerId", async () => {
    const logger = memoryLogger();
    const r = await rig({ logger });
    // An earlier pusher with the same producerId landed batch 1.
    await r.s.log.write(SCOPE, [{ op: "append", body: note("earlier") }], {
      producer: { id: "turn-1", batch: 1 },
    });
    r.pusher.push(write("a"));
    r.pusher.push(write("b"));
    await r.pusher.flush();
    expect(r.posts.map((p) => p.batch)).toEqual([1]);
    expect(await texts(r)).toEqual(["earlier"]);
    expect(r.dropped).toEqual([2]);
    expect(r.why).toEqual(["duplicate"]);
    const line = logger.lines.find((l) => l.event === "log_stream.ingest_producer_reused");
    expect(line).toMatchObject({ batch: 1, producerId: "turn-1", scope: SCOPE });
  });

  it.each([
    [403, { kind: "unauthorized", status: 403 }],
    [503, { kind: "server_error", status: 503 }],
  ])("logs why the retries of a batch were spent (%i)", async (status, fields) => {
    const logger = memoryLogger();
    const r = await rig({ backoff: { ...POLICY, maxAttempts: 1 }, logger });
    r.answers.push(Response.json({ error: "x" }, { status }));
    r.pusher.push(write("a"));
    await r.pusher.flush();
    const line = logger.lines.find((l) => l.event === "log_stream.ingest_retry_spent");
    expect(line).toMatchObject({ batch: 1, producerId: "turn-1", ...fields });
  });

  it("logs an unreachable server as the reason its retries were spent", async () => {
    const logger = memoryLogger();
    const s = await setup();
    const pusher = createPusher<TypedBody>({
      url: URL_,
      scope: SCOPE,
      producerId: "turn-1",
      fetch: async () => {
        throw new TypeError("connection refused");
      },
      clock: s.clock,
      random: seededRandom(1),
      backoff: { ...POLICY, maxAttempts: 1 },
      batchMs: 10,
      quietMs: 1_000_000,
      maxBatchBytes: 10_000,
      maxBufferBytes: 100_000,
      logger,
    });
    pusher.push(write("a"));
    await pusher.flush();
    const line = logger.lines.find((l) => l.event === "log_stream.ingest_retry_spent");
    expect(line).toMatchObject({ batch: 1, kind: "unreachable" });
    expect(line).not.toHaveProperty("status");
  });

  it("keeps one POST in flight and numbers the batches", async () => {
    const r = await rig();
    r.hold = true;
    r.pusher.push(write("a"));
    await r.s.clock.advance(10);
    r.pusher.push(write("b"));
    r.pusher.push(write("c"));
    await r.s.clock.advance(100);
    expect(r.posts).toHaveLength(1);
    r.hold = false;
    r.release();
    await r.pusher.flush();
    expect(r.posts.map((p) => [p.batch, p.items.length])).toEqual([
      [1, 1],
      [2, 2],
    ]);
    expect(await texts(r)).toEqual(["a", "b", "c"]);
  });

  it("drops the oldest ephemerals past maxBufferBytes and never a write", async () => {
    const one = new TextEncoder().encode(JSON.stringify(write("w1"))).byteLength;
    const r = await rig({ maxBufferBytes: one * 3 });
    r.hold = true;
    r.pusher.push(write("w0"));
    await r.s.clock.advance(10);
    for (const i of [
      publish("e1"),
      write("w1"),
      publish("e2"),
      write("w2"),
      write("w3"),
      write("w4"),
    ])
      r.pusher.push(i);
    expect(r.dropped).toEqual([1, 1]);
    r.hold = false;
    r.release();
    await r.pusher.flush();
    await r.s.settle(2);
    expect(await texts(r)).toEqual(["w0", "w1", "w2", "w3", "w4"]);
    expect(r.ephemerals).toEqual([]);
  });

  it("stops on 410 after the scope was dropped, reporting what it drops", async () => {
    const r = await rig();
    await r.s.log.dropScope(SCOPE);
    r.pusher.push(write("a"));
    r.pusher.push(write("b"));
    await r.pusher.flush();
    r.pusher.push(write("c"));
    await r.s.clock.advance(1_000);
    expect(r.posts).toHaveLength(1);
    expect(r.dropped).toEqual([2, 1]);
  });

  it("retries 503 after Retry-After with the same batch, and drops a batch refused with 400", async () => {
    const r = await rig();
    r.answers.push(new Response(null, { status: 503, headers: { "retry-after": "2" } }));
    r.pusher.push(write("a"));
    await r.s.clock.advance(10);
    await r.s.clock.advance(1_999);
    expect(r.posts).toHaveLength(1);
    await r.s.clock.advance(1);
    await r.pusher.flush();
    expect(r.posts.map((p) => p.batch)).toEqual([1, 1]);
    r.answers.push(Response.json({ error: "invalid_body" }, { status: 400 }));
    r.pusher.push(write("b"));
    await r.pusher.flush();
    expect(r.dropped).toEqual([1]);
    expect(await texts(r)).toEqual(["a"]);
  });

  it("drops a batch whose text no store can hold as refused, and the writes behind it land", async () => {
    const r = await rig();
    r.pusher.push(write("tool said: a\u0000b"));
    await r.pusher.flush();
    for (const t of ["ok 0", "ok 1"]) r.pusher.push(write(t));
    await r.pusher.flush();
    expect(r.why).toEqual(["refused"]);
    expect(r.dropped).toEqual([1]);
    expect(r.posts.map((p) => p.batch)).toEqual([1, 2]);
    expect(await texts(r)).toEqual(["ok 0", "ok 1"]);
  });

  it("sends an empty batch after quietMs without a POST", async () => {
    const r = await rig({ quietMs: 5_000 });
    await r.s.clock.advance(5_000);
    await r.pusher.flush();
    expect(r.posts).toEqual([{ producerId: "turn-1", batch: 1, items: [] }]);
    await r.pusher.stop();
    expect(r.s.clock.pending()).toBe(0);
  });
});

describe("createPusher", () => {
  it.each([
    ["batchMs", { batchMs: Number.NaN }],
    ["maxBatchBytes", { maxBatchBytes: -1 }],
    ["maxBufferBytes", { maxBufferBytes: Number.POSITIVE_INFINITY }],
    ["quietMs", { quietMs: 0 }],
    ["scope with U+0000", { scope: "a\u0000b" }],
    ["scope over 1024 bytes", { scope: "x".repeat(1_025) }],
    ["producerId with a lone surrogate", { producerId: "a\uD800b" }],
    ["empty producerId", { producerId: "" }],
  ] as const)("throws InvariantError for a malformed %s", (_, bad) => {
    const f = fakeFetch();
    expect(() =>
      createPusher({
        url: URL_,
        scope: SCOPE,
        producerId: "p",
        fetch: f.fetch,
        clock: { now: () => 0, setTimeout: () => () => {} },
        random: seededRandom(1),
        backoff: POLICY,
        batchMs: 10,
        quietMs: 1_000,
        maxBatchBytes: 1_000,
        maxBufferBytes: 1_000,
        ...bad,
      }),
    ).toThrow(InvariantError);
  });

  it("splits batches at maxBatchBytes and numbers each", async () => {
    const one = new TextEncoder().encode(JSON.stringify(write("a"))).byteLength;
    const r = await rig({ maxBatchBytes: one });
    for (const t of ["a", "b", "c"]) r.pusher.push(write(t));
    await r.pusher.flush();
    expect(r.posts.map((p) => [p.batch, p.items.length])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
    ]);
    expect(await texts(r)).toEqual(["a", "b", "c"]);
  });

  it("keeps a batch whose retries are spent first, with its number, and sends it in a later round", async () => {
    const r = await rig({ backoff: { ...POLICY, maxAttempts: 2 } });
    r.answers.push(new Response(null, { status: 503 }), new Response(null, { status: 503 }));
    r.pusher.push(write("a"));
    const flushed = r.pusher.flush();
    await r.s.clock.advance(100);
    await flushed;
    expect(r.posts.map((p) => p.batch)).toEqual([1, 1]);
    expect(await texts(r)).toEqual([]);
    // The next round waits the policy's next delay (attempt 2: 200 ms), not batchMs.
    await r.s.clock.advance(199);
    expect(r.posts).toHaveLength(2);
    await r.s.clock.advance(1);
    await r.s.settle(2);
    await r.pusher.flush();
    expect(r.posts.map((p) => p.batch)).toEqual([1, 1, 1]);
    expect(await texts(r)).toEqual(["a"]);
    expect(r.dropped).toEqual([]);
  });

  it("backs off further after every spent round while the server keeps failing", async () => {
    const r = await rig({ backoff: { ...POLICY, maxAttempts: 1 } });
    for (let i = 0; i < 20; i++) r.answers.push(new Response(null, { status: 503 }));
    r.pusher.push(write("a"));
    // Rounds at 10, then +100, +200, +400, +800, +1000 (maxMs), +1000.
    await r.s.clock.advance(3_510);
    await r.s.settle(2);
    expect(r.posts).toHaveLength(7);
    expect(r.dropped).toEqual([]);
  });

  it("retries 429 after Retry-After with the same batch number", async () => {
    const r = await rig();
    r.answers.push(new Response(null, { status: 429, headers: { "retry-after": "1" } }));
    r.pusher.push(write("a"));
    await r.s.clock.advance(10);
    await r.s.clock.advance(999);
    expect(r.posts).toHaveLength(1);
    await r.s.clock.advance(1);
    await r.pusher.flush();
    expect(r.posts.map((p) => p.batch)).toEqual([1, 1]);
    expect(await texts(r)).toEqual(["a"]);
  });

  it.each([401, 403])(
    "retries %i with fresh headers() and the same batch, dropping nothing",
    async (status) => {
      let n = 0;
      const r = await rig({ headers: () => ({ authorization: `Bearer canary-${++n}` }) });
      r.answers.push(Response.json({ error: "unauthorized" }, { status }));
      r.pusher.push(write("a"));
      const flushed = r.pusher.flush();
      await r.s.clock.advance(100);
      await flushed;
      expect(r.posts.map((p) => p.batch)).toEqual([1, 1]);
      expect(r.headers.map((h) => h.get("authorization"))).toEqual([
        "Bearer canary-1",
        "Bearer canary-2",
      ]);
      expect(r.headers[0]?.get("content-type")).toBe("application/json");
      expect(await texts(r)).toEqual(["a"]);
      expect(r.dropped).toEqual([]);
    },
  );

  it("reports what stop() leaves unsent, writes included, and every later push", async () => {
    const r = await rig({ backoff: { ...POLICY, maxAttempts: 1 } });
    r.answers.push(new Response(null, { status: 503 }));
    r.pusher.push(write("a"));
    r.pusher.push(publish("e"));
    await r.pusher.stop();
    expect(r.posts).toHaveLength(1);
    expect(r.dropped).toEqual([2]);
    expect(r.why).toEqual(["stopped"]);
    expect(r.s.clock.pending()).toBe(0);
    r.pusher.push(write("b"));
    expect(r.dropped).toEqual([2, 1]);
    expect(r.why).toEqual(["stopped", "stopped"]);
  });
});

const batch = (items: unknown[], b = 1, producerId = "p") =>
  JSON.stringify({ producerId, batch: b, items });
/** A body without a Content-Length, streamed in pieces. */
const streamed = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const bytes = new TextEncoder().encode(text);
      for (let i = 0; i < bytes.length; i += 100) c.enqueue(bytes.slice(i, i + 100));
      c.close();
    },
  });

const post = (body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = {}) =>
  new Request(URL_, {
    method: "POST",
    body,
    headers,
    ...(typeof body === "string" ? {} : { duplex: "half" }),
  });

/** ingestResponse over `log` with everything allowed, unless overridden. */
const ingest = (log: EventLog, request: Request, o: Partial<IngestOptions> = {}) =>
  ingestResponse({
    log,
    scope: SCOPE,
    request,
    authorize: async () => ok(),
    authorizeProducer: async () => ok(),
    versionOf,
    maxBodyBytes: 1_000,
    ...o,
  });

interface Refusal {
  readonly refuse?: "unauthorized" | "forbidden";
  readonly body: () => string | ReadableStream<Uint8Array>;
  readonly headers?: Record<string, string>;
  readonly status: number;
  readonly kind: string;
  readonly field?: string;
  readonly maxBodyBytes?: number;
}

const REFUSALS: readonly [string, Refusal][] = [
  [
    "an unauthorized request",
    { refuse: "unauthorized", body: () => batch([]), status: 401, kind: "unauthorized" },
  ],
  [
    "a forbidden request",
    { refuse: "forbidden", body: () => batch([]), status: 403, kind: "forbidden" },
  ],
  [
    "an unauthorized request with a body over the cap (authorize comes first)",
    {
      refuse: "unauthorized",
      body: () => "x".repeat(2_000),
      headers: { "content-length": "2000" },
      status: 401,
      kind: "unauthorized",
    },
  ],
  [
    "a declared Content-Length over the cap",
    {
      body: () => batch([]),
      headers: { "content-length": "2000" },
      status: 413,
      kind: "body_too_large",
    },
  ],
  [
    "a streamed body over the cap",
    { body: () => streamed("x".repeat(2_000)), status: 413, kind: "body_too_large" },
  ],
  ["a body that is not JSON", { body: () => "{", status: 400, kind: "malformed_json" }],
  [
    "a batch without a number",
    {
      body: () => JSON.stringify({ producerId: "p", items: [] }),
      status: 400,
      kind: "invalid_body",
      field: "batch",
    },
  ],
  [
    "an item of no known shape",
    { body: () => batch([{ nope: 1 }]), status: 400, kind: "invalid_body", field: "items.0" },
  ],
  [
    "an unregistered body type",
    {
      body: () => batch([{ write: { op: "append", body: { type: "other.x" } } }]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write.body.type",
    },
  ],
  [
    "a reserved body type",
    {
      body: () => batch([{ write: { op: "append", body: { type: "log.removed", key: "k" } } }]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write.body.type",
    },
  ],
  [
    "a body string with U+0000 (a JSON escape)",
    {
      body: () =>
        batch([{ write: { op: "append", body: { type: "test.note", text: "a\u0000b" } } }]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write.body.text",
    },
  ],
  [
    "a lone surrogate in a body's property name",
    {
      body: () => batch([{ write: { op: "append", body: { type: "test.note", "\ud800": "x" } } }]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write.body.\ud800",
    },
  ],
  [
    "a lone surrogate in an array of a body",
    {
      body: () =>
        batch([
          {
            write: { op: "append", body: { type: "test.note", text: "t", list: ["ok", "\udfff"] } },
          },
        ]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write.body.list.1",
    },
  ],
  [
    "an empty key",
    {
      body: () => batch([{ write: { op: "upsert", key: "", body: note("a") } }]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write.key",
    },
  ],
  [
    "a key over 1024 bytes in UTF-8",
    {
      body: () => batch([{ write: { op: "remove", key: "é".repeat(513) } }]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write.key",
      maxBodyBytes: 10_000,
    },
  ],
  [
    "a producerId over 1024 bytes in UTF-8",
    {
      body: () => batch([], 1, "p".repeat(1_025)),
      status: 400,
      kind: "invalid_body",
      field: "producerId",
      maxBodyBytes: 10_000,
    },
  ],
  [
    "a producerId with U+0000",
    { body: () => batch([], 1, "p\u0000"), status: 400, kind: "invalid_body", field: "producerId" },
  ],
  [
    "an extend whose body lacks its field as text",
    {
      body: () =>
        batch([
          { publish: note("e") },
          {
            write: { op: "extend", key: "k", field: "text", body: { type: "test.note", text: 5 } },
          },
        ]),
      status: 400,
      kind: "invalid_body",
      field: "items.1.write",
    },
  ],
  [
    "an extend of the field type",
    {
      body: () => batch([{ write: { op: "extend", key: "k", field: "type", body: note("a") } }]),
      status: 400,
      kind: "invalid_body",
      field: "items.0.write",
    },
  ],
  [
    "an extend of a field the batch's own upsert left without text",
    {
      body: () =>
        batch([
          { write: { op: "upsert", key: "k", body: { type: "test.note", text: "t", n: 1 } } },
          {
            write: {
              op: "extend",
              key: "k",
              field: "n",
              body: { type: "test.note", text: "t", n: "x" },
            },
          },
        ]),
      status: 400,
      kind: "invalid_body",
      field: "items",
    },
  ],
];

/** Allows a producerId only to the caller the x-caller header names. */
const owner = async (a: { producerId: string; request: Request }) =>
  a.request.headers.get("x-caller") === a.producerId
    ? ok()
    : err(StreamFailures.make("forbidden", "not your producer"));

/** The app's own schema check: text must be a string. */
const checkBody = (b: TypedBody) => {
  const text: unknown = Reflect.get(b, "text");
  return typeof text === "string"
    ? undefined
    : { path: ["text"], message: "text must be a string" };
};

const fail = async (): Promise<never> => {
  throw new Error("session store down");
};

describe("ingestResponse", () => {
  it.each(REFUSALS)("answers %s", async (_, row) => {
    const s = await setup();
    await s.log.write(SCOPE, [{ op: "append", body: note("before") }]);
    const response = await ingest(s.log, post(row.body(), row.headers), {
      authorize: async () =>
        row.refuse === undefined
          ? ok()
          : err(StreamFailures.make(row.refuse, `refused as ${row.refuse}`)),
      ...(row.maxBodyBytes === undefined ? {} : { maxBodyBytes: row.maxBodyBytes }),
    });
    expect(response.status).toBe(row.status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const answer = ErrorBody.parse(await response.json());
    expect(answer.error).toBe(row.kind);
    expect(answer.field).toBe(row.field);
    expect((await s.log.head(SCOPE)).seq).toBe(1);
  });

  it.each([
    ["U+0000", "a\u0000b"],
    ["a lone surrogate", "a\uD800b"],
    ["over 1024 bytes", "x".repeat(1_025)],
  ])("refuses a scope with %s as 400 bad_scope before authorize runs", async (_, scope) => {
    const s = await setup();
    let authorized = 0;
    const response = await ingest(
      s.log,
      post(batch([{ write: { op: "append", body: note("a") } }])),
      {
        scope,
        authorize: async () => {
          authorized++;
          return ok();
        },
      },
    );
    expect(response.status).toBe(400);
    expect(ErrorBody.parse(await response.json()).error).toBe("bad_scope");
    expect(authorized).toBe(0);
  });

  it.each([
    [
      "a body string with U+0000",
      batch([{ write: { op: "append", body: { type: "test.note", text: "a\u0000b" } } }]),
      "a body string may not hold U+0000 or a lone surrogate",
    ],
    [
      "an empty key",
      batch([{ write: { op: "upsert", key: "", body: note("a") } }]),
      "a key or producerId must be a non-empty string",
    ],
    [
      "an unregistered body type",
      batch([{ write: { op: "append", body: { type: "other.x" } } }]),
      /^the log refuses the type of this body: .*other\.x/,
    ],
    [
      "a batch without a number",
      JSON.stringify({ producerId: "p", items: [] }),
      "the body is not an ingest batch",
    ],
  ])("says what is wrong with %s", async (_, body, message) => {
    const s = await setup();
    const answer = ErrorBody.parse(await (await ingest(s.log, post(body))).json());
    expect(answer.message).toMatch(message);
  });

  describe("checkBody", () => {
    it.each([
      [
        "a write",
        [
          { write: { op: "append", body: note("ok") } },
          { write: { op: "append", body: { type: "test.note", text: 42 } } },
        ],
        "items.1.write.body.text",
      ],
      ["an ephemeral", [{ publish: { type: "test.note", text: 42 } }], "items.0.publish.text"],
    ])(
      "refuses %s whose body the app's check refuses, naming the field, and publishes nothing",
      async (_, items, field) => {
        const s = await setup();
        const seen: unknown[] = [];
        s.log.subscribe(SCOPE, { frame: () => {}, ephemeral: (b) => void seen.push(b) });
        const response = await ingest(s.log, post(batch(items)), { checkBody });
        await s.settle(2);
        expect(response.status).toBe(400);
        expect(ErrorBody.parse(await response.json())).toMatchObject({
          error: "invalid_body",
          field,
          message: "text must be a string",
        });
        expect(seen).toEqual([]);
        expect((await s.log.head(SCOPE)).seq).toBe(0);
      },
    );

    it("lands a batch every body of which passes, a remove included", async () => {
      const s = await setup();
      const response = await ingest(
        s.log,
        post(
          batch([
            { write: { op: "append", body: note("a") } },
            { write: { op: "remove", key: "k" } },
          ]),
        ),
        { checkBody },
      );
      expect(response.status).toBe(200);
      expect((await s.log.head(SCOPE)).seq).toBe(1);
    });

    it("answers 503 when the check throws, and logs it", async () => {
      const s = await setup();
      const logger = memoryLogger();
      const response = await ingest(
        s.log,
        post(batch([{ write: { op: "append", body: note("a") } }])),
        {
          checkBody: () => {
            throw new Error("schema bug");
          },
          logger,
        },
      );
      expect(response.status).toBe(503);
      expect(logger.lines.map((l) => l.event)).toContain("log_stream.ingest_check_body_failed");
    });
  });

  it("publishes nothing of a batch whose write the log refuses", async () => {
    const s = await setup();
    const seen: unknown[] = [];
    s.log.subscribe(SCOPE, { frame: () => {}, ephemeral: (b) => void seen.push(b) });
    const response = await ingest(
      s.log,
      post(batch([{ publish: note("e") }, { write: { op: "append", body: { type: "other.x" } } }])),
    );
    await s.settle(2);
    expect(response.status).toBe(400);
    expect(seen).toEqual([]);
  });

  it("hands authorize the request and authorizeProducer the producer", async () => {
    const s = await setup();
    const request = post(batch([], 1, "turn-7"));
    const seen: unknown[] = [];
    await ingest(s.log, request, {
      authorize: async (a) => {
        seen.push(a);
        return ok();
      },
      authorizeProducer: async (a) => {
        seen.push(a);
        return ok();
      },
    });
    expect(seen).toEqual([
      { scope: SCOPE, request },
      { scope: SCOPE, producerId: "turn-7", request },
    ]);
    expect(seen.every((a) => Reflect.get(Object(a), "request") === request)).toBe(true);
  });

  it("refuses a producerId the caller does not own, so its batch numbers cannot be claimed", async () => {
    const s = await setup();
    const hijack = await ingest(s.log, post(batch([], 1_000, "turn-42"), { "x-caller": "other" }), {
      authorizeProducer: owner,
    });
    expect(hijack.status).toBe(403);
    const real = await ingest(
      s.log,
      post(batch([{ write: { op: "append", body: note("a") } }], 1, "turn-42"), {
        "x-caller": "turn-42",
      }),
      { authorizeProducer: owner },
    );
    expect(await real.json()).toEqual({ status: "landed" });
    expect((await s.log.head(SCOPE)).seq).toBe(1);
  });

  it.each([
    ["authorize throws", "authorize"],
    ["authorizeProducer throws", "producer"],
    ["the log has no writer", "no-writer"],
    ["the store's write throws", "store"],
  ] as const)("answers 503 unavailable when %s, so the pusher retries", async (_, what) => {
    const s = await setup();
    let log: EventLog = s.log;
    if (what === "no-writer") {
      log = createEventLog<TypedBody>({
        reader: s.store,
        clock: s.clock,
        maxQueued: 4,
        readPage: { limit: 10, maxBytes: 100_000 },
      });
      await log.start();
    }
    if (what === "store")
      log = {
        ...s.log,
        write: async () => {
          throw new Error("disk full");
        },
      };
    const response = await ingest(
      log,
      post(batch([{ write: { op: "append", body: note("a") } }])),
      {
        ...(what === "authorize" ? { authorize: fail } : {}),
        ...(what === "producer" ? { authorizeProducer: fail } : {}),
      },
    );
    expect(response.status).toBe(503);
    expect(ErrorBody.parse(await response.json()).error).toBe("unavailable");
  });

  it.each([Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY])(
    "throws InvariantError for maxBodyBytes %s",
    async (maxBodyBytes) => {
      const s = await setup();
      await expect(ingest(s.log, post(batch([])), { maxBodyBytes })).rejects.toThrow(
        InvariantError,
      );
    },
  );

  it("answers 200 duplicate for a batch already landed and 410 gone after a drop", async () => {
    const s = await setup();
    const send = (b: number) =>
      ingest(s.log, post(batch([{ write: { op: "append", body: note("a") } }], b)));
    expect(await (await send(1)).json()).toEqual({ status: "landed" });
    expect(await (await send(1)).json()).toEqual({ status: "duplicate" });
    await s.log.dropScope(SCOPE);
    const gone = await send(2);
    expect(gone.status).toBe(410);
    expect(ErrorBody.parse(await gone.json()).error).toBe("gone");
  });
});
