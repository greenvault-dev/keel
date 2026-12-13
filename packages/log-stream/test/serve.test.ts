import { err, InvariantError, ok } from "@keel-kit/result";
import { ErrorBody } from "@keel-kit/result/http";
import { describe, expect, it } from "vitest";
import {
  createWsSubscriptions,
  type ServeOptions,
  serveScope,
  sseResponse,
} from "../src/server.ts";
import { createSseDecoder } from "../src/sse.ts";
import { type ServerMessage, StreamFailures } from "../src/wire.ts";
import { BASE_URL, note, setup } from "./support.ts";

const SCOPE = "s";

/** A sink that records messages; `hold` makes sends after the first n wait until released. */
function recordingSink(hold?: number) {
  const messages: ServerMessage[] = [];
  const waiting: (() => void)[] = [];
  let closed = false;
  return {
    messages,
    get closed() {
      return closed;
    },
    release() {
      for (const w of waiting.splice(0)) w();
    },
    sink: {
      async send(m: ServerMessage) {
        if (hold !== undefined && messages.length >= hold)
          await new Promise<void>((resolve) => waiting.push(resolve));
        messages.push(m);
      },
      close() {
        closed = true;
      },
    },
  };
}

/** Reads an SSE response until `count` events arrived; returns their raw blocks and parsed messages. */
async function readEvents(response: Response, count: number) {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("no body");
  const decoder = createSseDecoder();
  const text = new TextDecoder();
  let raw = "";
  const events: { id?: string; retry?: number; m: ServerMessage }[] = [];
  while (events.length < count) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = text.decode(value, { stream: true });
    raw += chunk;
    for (const e of decoder.push(chunk))
      events.push({
        ...(e.id === undefined ? {} : { id: e.id }),
        ...(e.retry === undefined ? {} : { retry: e.retry }),
        m: JSON.parse(e.data),
      });
  }
  await reader.cancel();
  return { raw, events };
}

/** Scopes no log store can hold: each must be refused as the caller's, never answered as an outage. */
const UNHOLDABLE_SCOPES = [
  ["an empty scope", ""],
  ["a scope with U+0000", "a\u0000b"],
  ["a scope with a lone surrogate", "a\uD800b"],
  ["a scope over 1024 bytes", "x".repeat(1_025)],
] as const;

const request = (query = "", headers: Record<string, string> = {}) =>
  new Request(`${BASE_URL}/log/${SCOPE}${query}`, { headers });

describe("sseResponse", () => {
  it("streams retry and hello first, ids on caughtUp and live frames only, with the proxy headers", async () => {
    const s = await setup({ replayPage: { limit: 1, maxBytes: 1_000_000 } });
    await s.log.write(SCOPE, [{ op: "append", body: note("a") }]);
    await s.log.write(SCOPE, [{ op: "append", body: note("b") }]);
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request(),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const reading = readEvents(response, 5);
    await s.settle(3);
    await s.log.write(SCOPE, [{ op: "append", body: note("c") }]);
    const { raw, events } = await reading;
    const { epoch } = await s.log.head(SCOPE);
    expect(raw.startsWith('retry: 3000\ndata: {"t":"hello","wire":1}\n\n')).toBe(true);
    expect(events.map((e) => [e.m.t, e.id])).toEqual([
      ["hello", undefined],
      ["replay", undefined],
      ["replay", undefined],
      ["caughtUp", `${epoch}.2`],
      ["live", `${epoch}.3`],
    ]);
  });

  it.each([
    ["an unauthorized request", { refuse: "unauthorized" as const }, "", {}, 401, "unauthorized"],
    ["a forbidden request", { refuse: "forbidden" as const }, "", {}, 403, "forbidden"],
    [
      "an authorize that refuses the follower's wire",
      { refuse: "wire_unsupported" as const },
      "",
      {},
      400,
      "wire_unsupported",
    ],
    ["a malformed Last-Event-ID", {}, "", { "last-event-id": "nope" }, 400, "bad_cursor"],
    ["a malformed from", {}, "?from=abc.-1", {}, 400, "bad_cursor"],
    ["a dropped scope", { drop: true }, "", {}, 410, "gone"],
  ])("answers %s with its status and an ErrorBody", async (_, o, query, headers, status, kind) => {
    const s = await setup({
      authorize: async () =>
        "refuse" in o
          ? err(StreamFailures.make(o.refuse, "refused"))
          : { ok: true, value: undefined },
    });
    if ("drop" in o) await s.log.dropScope(SCOPE);
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request(query, headers),
    });
    expect(response.status).toBe(status);
    const body = ErrorBody.parse(await response.json());
    expect(body.error).toBe(kind);
    expect(Object.keys(body).toSorted()).toEqual(["error", "message"]);
  });

  it.each(UNHOLDABLE_SCOPES.filter(([, scope]) => scope !== ""))(
    "answers %s with 400 bad_scope before authorize runs",
    async (_, scope) => {
      let authorized = 0;
      const s = await setup({
        authorize: async () => {
          authorized++;
          return ok();
        },
      });
      const response = await sseResponse({ ...s.serve, log: s.log, scope, request: request() });
      expect(response.status).toBe(400);
      expect(ErrorBody.parse(await response.json()).error).toBe("bad_scope");
      expect(authorized).toBe(0);
    },
  );

  it("serves an old wire hello, then closed wire_unsupported", async () => {
    const s = await setup();
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request("?wire=0"),
    });
    const { events } = await readEvents(response, 2);
    expect(events.map((e) => e.m)).toEqual([
      { t: "hello", wire: 1 },
      { t: "closed", reason: "wire_unsupported" },
    ]);
  });

  it("releases its hub subscription when the client cancels mid-replay", async () => {
    const s = await setup({ replayPage: { limit: 1, maxBytes: 1_000_000 } });
    for (const t of ["a", "b", "c"]) await s.log.write(SCOPE, [{ op: "append", body: note(t) }]);
    const counts: number[] = [];
    s.log.onSubscribers((_, n) => counts.push(n));
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request(),
    });
    const reader = response.body?.getReader();
    await reader?.read();
    await s.settle(3);
    expect(counts.at(-1)).toBe(1);
    await reader?.cancel();
    await s.settle(3);
    expect(counts.at(-1)).toBe(0);
    expect(s.clock.pending()).toBe(0);
  });
});

/** Collects the raw text of an SSE response as it arrives, until stop() cancels it. */
function collect(response: Response) {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("no body");
  const text = new TextDecoder();
  let raw = "";
  let stopped = false;
  const loop = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || stopped) return;
      raw += text.decode(value, { stream: true });
    }
  })();
  return {
    get raw() {
      return raw;
    },
    async stop() {
      stopped = true;
      await reader.cancel();
      await loop.catch(() => {});
    },
  };
}

describe("sseResponse, further", () => {
  it("writes a comment line on every keep-alive", async () => {
    const s = await setup({ keepAliveMs: 100 });
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request(),
    });
    const c = collect(response);
    await s.until(() => c.raw.includes('"caughtUp"'), "caughtUp");
    expect(c.raw.includes(":\n\n")).toBe(false);
    await s.clock.advance(100);
    await s.settle(3);
    expect(c.raw.endsWith(":\n\n")).toBe(true);
    await c.stop();
  });

  it("errors the body of a reader that stalls past the write timeout, so its connection is dropped", async () => {
    const s = await setup({ writeTimeoutMs: 500 });
    await s.log.write(SCOPE, [{ op: "append", body: note("a") }]);
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request(),
    });
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("no body");
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"hello"');
    // The reader stops reading: the replay page waits, then outlasts the write timeout.
    await s.settle(3);
    await s.clock.advance(500);
    await s.settle(3);
    await expect(reader.read()).rejects.toThrow("write timeout");
    expect(s.clock.pending()).toBe(0);
  });

  it("ends the loop and releases everything when the request is aborted", async () => {
    const s = await setup();
    const counts: number[] = [];
    s.log.onSubscribers((_, n) => counts.push(n));
    const abort = new AbortController();
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: new Request(`${BASE_URL}/log/${SCOPE}`, { signal: abort.signal }),
    });
    const c = collect(response);
    await s.until(() => c.raw.includes('"caughtUp"'), "caughtUp");
    expect(counts.at(-1)).toBe(1);
    abort.abort();
    await s.settle(3);
    expect(counts.at(-1)).toBe(0);
    expect(s.clock.pending()).toBe(0);
    await c.stop();
  });

  type Req = (epoch: string) => [string, Record<string, string>];
  it.each<[string, Req, number[]]>([
    ["?from=<cursor> resumes after it", (e) => [`?from=${e}.1`, {}], [2, 3]],
    ["Last-Event-ID wins over ?from", (e) => [`?from=${e}.1`, { "last-event-id": `${e}.2` }], [3]],
  ])("%s", async (_, req, seqs) => {
    const s = await setup();
    for (const t of ["a", "b", "c"]) await s.log.write(SCOPE, [{ op: "append", body: note(t) }]);
    const { epoch } = await s.log.head(SCOPE);
    const [query, headers] = req(epoch);
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request(query, headers),
    });
    const { events } = await readEvents(response, 3);
    expect(events.map((e) => e.m.t)).toEqual(["hello", "replay", "caughtUp"]);
    const replayed = events.flatMap((e) =>
      e.m.t === "replay" ? e.m.changes.map((c) => (c.kind === "entry" ? c.entry.seq : c.seq)) : [],
    );
    expect(replayed).toEqual(seqs);
    expect(events.some((e) => e.m.t === "reset")).toBe(false);
  });

  it("answers hello with the lower of the follower's wire and its own", async () => {
    const s = await setup();
    const response = await sseResponse({
      ...s.serve,
      log: s.log,
      scope: SCOPE,
      request: request("?wire=7"),
    });
    const { events } = await readEvents(response, 1);
    expect(events[0]?.m).toEqual({ t: "hello", wire: 1 });
  });

  it("hands authorize the scope and the request itself", async () => {
    const seen: unknown[] = [];
    const s = await setup({
      authorize: async (a) => {
        seen.push(a);
        return ok();
      },
    });
    const req = request();
    const response = await sseResponse({ ...s.serve, log: s.log, scope: SCOPE, request: req });
    await response.body?.cancel();
    expect(seen).toEqual([{ scope: SCOPE, request: req }]);
    expect(Reflect.get(Object(seen[0]), "request")).toBe(req);
  });

  it.each(["authorize", "head"] as const)(
    "answers 503 unavailable with an ErrorBody when %s throws",
    async (what) => {
      const s = await setup({
        authorize: async () => {
          if (what === "authorize") throw new Error("session store down");
          return ok();
        },
      });
      const log = {
        ...s.log,
        head: async () => {
          throw new Error("store down");
        },
      };
      const response = await sseResponse({
        ...s.serve,
        log: what === "head" ? log : s.log,
        scope: SCOPE,
        request: request(),
      });
      expect(response.status).toBe(503);
      expect(ErrorBody.parse(await response.json()).error).toBe("unavailable");
    },
  );
});

describe("serveScope", () => {
  it.each(UNHOLDABLE_SCOPES)("closes %s as bad_scope after hello", async (_, scope) => {
    const s = await setup();
    const r = recordingSink();
    const serving = serveScope(s.log, scope, null, r.sink, s.serve);
    await serving.done;
    expect(r.messages).toEqual([
      { t: "hello", wire: 1 },
      { t: "closed", reason: "bad_scope" },
    ]);
  });

  it("ends the stream when a send outlasts the write timeout", async () => {
    const s = await setup({ writeTimeoutMs: 500 });
    const rec = recordingSink(1);
    const serving = serveScope(s.log, SCOPE, null, rec.sink, s.serve);
    await s.settle(3);
    expect(rec.messages.map((m) => m.t)).toEqual(["hello"]);
    expect(rec.closed).toBe(false);
    await s.clock.advance(500);
    await serving.done;
    expect(rec.closed).toBe(true);
    expect(s.clock.pending()).toBe(0);
  });

  it("aborts a sink that has abort instead of closing it when a send outlasts the write timeout", async () => {
    const s = await setup({ writeTimeoutMs: 500 });
    const rec = recordingSink(1);
    let aborted = 0;
    const serving = serveScope(
      s.log,
      SCOPE,
      null,
      {
        ...rec.sink,
        abort: () => {
          aborted++;
        },
      },
      s.serve,
    );
    await s.settle(3);
    await s.clock.advance(500);
    await serving.done;
    expect(aborted).toBe(1);
    expect(rec.closed).toBe(false);
  });

  it.each(["unauthorized", "forbidden"] as const)(
    "closes as %s after hello when authorize refuses so, before reading the scope",
    async (kind) => {
      const s = await setup({
        authorize: async () => err(StreamFailures.make(kind, "no")),
      });
      await s.log.write(SCOPE, [{ op: "append", body: note("secret") }]);
      const rec = recordingSink();
      await serveScope(s.log, SCOPE, null, rec.sink, s.serve).done;
      expect(rec.messages).toEqual([
        { t: "hello", wire: 1 },
        { t: "closed", reason: kind },
      ]);
    },
  );

  it("closes as unavailable when the hub drops a follower that stopped taking frames", async () => {
    const s = await setup({ maxQueued: 1, writeTimeoutMs: 1_000_000 });
    const rec = recordingSink(2);
    const serving = serveScope(s.log, SCOPE, null, rec.sink, s.serve);
    await s.settle(3);
    expect(rec.messages.map((m) => m.t)).toEqual(["hello", "caughtUp"]);
    for (const t of ["a", "b", "c"]) await s.log.write(SCOPE, [{ op: "append", body: note(t) }]);
    await s.settle(3);
    rec.release();
    await s.settle(3);
    rec.release();
    await serving.done;
    expect(rec.messages.at(-1)).toEqual({ t: "closed", reason: "unavailable" });
  });

  it.each([
    ["a reset scope", "reset"],
    ["a revalidate that throws", "throw"],
  ] as const)("closes %s", async (_, what) => {
    const s = await setup({
      keepAliveMs: 100,
      revalidate: async () => {
        if (what === "throw") throw new Error("session store down");
        return true;
      },
    });
    const rec = recordingSink();
    const serving = serveScope(s.log, SCOPE, null, rec.sink, s.serve);
    await s.settle(3);
    if (what === "reset") await s.log.resetScope(SCOPE);
    else await s.clock.advance(100);
    await serving.done;
    expect(rec.messages.at(-1)).toEqual({
      t: "closed",
      reason: what === "reset" ? "unavailable" : "revoked",
    });
  });
});

async function ws(max = 2, o: Partial<ServeOptions> & { stall?: () => boolean } = {}) {
  const { stall, ...serve } = o;
  const s = await setup(serve);
  const sent: Record<string, unknown>[] = [];
  const subs = createWsSubscriptions({
    ...s.serve,
    log: s.log,
    maxSubscriptions: max,
    send: (text) => {
      sent.push(JSON.parse(text));
      // A socket whose buffer does not drain: the send is never taken.
      return stall?.() === true ? new Promise<void>(() => {}) : undefined;
    },
  });
  const of = (sub: string) =>
    sent.filter((f) => f["sub"] === sub).map(({ ch: _c, sub: _s, ...m }) => m);
  return { s, subs, sent, of };
}
const subscribe = (sub: string, extra: Record<string, unknown> = {}) => ({
  ch: "log",
  t: "subscribe",
  sub,
  scope: SCOPE,
  from: null,
  wire: 1,
  ...extra,
});

describe("createWsSubscriptions", () => {
  it("throws InvariantError for a maxSubscriptions that is not a whole number from 1", async () => {
    await expect(ws(0)).rejects.toThrow(InvariantError);
  });

  it.each([
    ["maxReplay", { maxReplay: -1 }],
    ["keepAliveMs", { keepAliveMs: Number.NaN }],
    ["writeTimeoutMs", { writeTimeoutMs: 0 }],
  ] as const)("throws InvariantError for a malformed %s", async (_, bad) => {
    const s = await setup();
    expect(() =>
      serveScope(s.log, SCOPE, null, recordingSink().sink, { ...s.serve, ...bad }),
    ).toThrow(InvariantError);
  });

  it("leaves frames of other channels to the app", async () => {
    const { subs } = await ws();
    expect(subs.handle({ ch: "presence", t: "x" })).toBe(false);
    expect(subs.handle("not json")).toBe(false);
    expect(subs.handle(JSON.stringify({ ch: "log", t: "unsubscribe", sub: "unknown" }))).toBe(true);
  });

  it.each([
    ["an old wire", subscribe("a", { wire: 0 }), "wire_unsupported", true],
    [
      "a cursor whose epoch is not an epoch",
      subscribe("a", { from: { epoch: "BAD!", seq: 1 } }),
      "bad_cursor",
      true,
    ],
    [
      "a malformed subscribe",
      { ch: "log", t: "subscribe", sub: "a", scope: "" },
      "unavailable",
      false,
    ],
    ["a from that is a malformed string", subscribe("a", { from: "aaaa.x" }), "bad_cursor", false],
    [
      "a from with a negative seq",
      subscribe("a", { from: { epoch: "aaaa", seq: -1 } }),
      "bad_cursor",
      false,
    ],
  ])("answers %s with closed", async (_, frame, reason, hello) => {
    const { s, subs, of } = await ws();
    subs.handle(frame);
    await s.settle(3);
    expect(of("a")).toEqual([...(hello ? [{ t: "hello", wire: 1 }] : []), { t: "closed", reason }]);
  });

  it.each(UNHOLDABLE_SCOPES.filter(([, scope]) => scope !== ""))(
    "answers %s with hello, then closed bad_scope, before authorize runs",
    async (_, scope) => {
      let authorized = 0;
      const { s, subs, of } = await ws(4, {
        authorize: async () => {
          authorized++;
          return ok();
        },
      });
      subs.handle(subscribe("a", { scope }));
      await s.settle(3);
      expect(of("a")).toEqual([
        { t: "hello", wire: 1 },
        { t: "closed", reason: "bad_scope" },
      ]);
      expect(authorized).toBe(0);
    },
  );

  it("refuses a subscription past maxSubscriptions and frees a slot on unsubscribe", async () => {
    const { s, subs, of } = await ws(2);
    subs.handle(subscribe("a"));
    subs.handle(subscribe("b"));
    subs.handle(subscribe("c"));
    await s.settle(3);
    expect(of("c")).toEqual([{ t: "closed", reason: "unavailable" }]);
    subs.handle({ ch: "log", t: "unsubscribe", sub: "a" });
    subs.handle(subscribe("d"));
    await s.settle(3);
    expect(of("d").map((m) => m["t"])).toEqual(["hello", "caughtUp"]);
    subs.close();
  });

  it("answers hello with the lower of the follower's wire and its own", async () => {
    const { s, subs, of } = await ws();
    subs.handle(subscribe("a", { wire: 7 }));
    await s.settle(3);
    expect(of("a")[0]).toEqual({ t: "hello", wire: 1 });
  });

  it("authorizes each subscription with its own options and closes only the refused one", async () => {
    const seen: unknown[] = [];
    const { s, subs, of } = await ws(4, {
      authorize: async (a) => {
        seen.push(a);
        return Reflect.get(Object(a.options), "role") === "reader"
          ? ok()
          : err(StreamFailures.make("forbidden", "not a reader"));
      },
    });
    subs.handle(subscribe("a", { options: { role: "reader" } }));
    subs.handle(subscribe("b", { options: { role: "guest" } }));
    await s.settle(3);
    expect(seen).toEqual([
      { scope: SCOPE, options: { role: "reader" } },
      { scope: SCOPE, options: { role: "guest" } },
    ]);
    expect(of("a").map((m) => m["t"])).toEqual(["hello", "caughtUp"]);
    expect(of("b")).toEqual([
      { t: "hello", wire: 1 },
      { t: "closed", reason: "forbidden" },
    ]);
    subs.close();
  });

  it("ends a subscription whose sends the socket does not take within the write timeout", async () => {
    let stalled = true;
    const { s, subs, of } = await ws(1, { writeTimeoutMs: 500, stall: () => stalled });
    subs.handle(subscribe("a"));
    await s.settle(3);
    expect(of("a")).toEqual([{ t: "hello", wire: 1 }]);
    await s.clock.advance(500);
    await s.settle(3);
    stalled = false;
    subs.handle(subscribe("b"));
    await s.settle(3);
    expect(of("b").map((m) => m["t"])).toEqual(["hello", "caughtUp"]);
    expect(of("a")).toEqual([{ t: "hello", wire: 1 }]);
    subs.close();
  });

  it("counts a stopped subscription toward the limit until its authorize returned", async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const { s, subs, of } = await ws(1, {
      authorize: async () => {
        calls += 1;
        await gate.promise;
        return ok();
      },
    });
    subs.handle(subscribe("a"));
    await s.settle(3);
    subs.handle({ ch: "log", t: "unsubscribe", sub: "a" });
    subs.handle(subscribe("b"));
    await s.settle(3);
    expect(of("b")).toEqual([{ t: "closed", reason: "unavailable" }]);
    expect(calls).toBe(1);
    gate.resolve();
    await s.settle(3);
    subs.handle(subscribe("c"));
    await s.settle(3);
    expect(of("c").map((m) => m["t"])).toEqual(["hello", "caughtUp"]);
    subs.close();
  });
});
