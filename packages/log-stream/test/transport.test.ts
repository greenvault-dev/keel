import type { FetchLike } from "@keel-kit/base";
import { describe, expect, it } from "vitest";
import { type ConnectionEnd, sseTransport } from "../src/client.ts";
import { memoryTransport } from "../src/testing/transport.ts";
import { note, setup, wsRig } from "./support.ts";

/** A fetch that records each call and answers with `answer`. */
function stubFetch(answer: () => Response) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch: FetchLike = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers });
    return answer();
  };
  return { fetch, calls };
}

async function endOf(o: Parameters<typeof sseTransport>[0]): Promise<ConnectionEnd> {
  const conn = sseTransport(o).open("s", null);
  const { promise, resolve } = Promise.withResolvers<ConnectionEnd>();
  conn.onEnd(resolve);
  return promise;
}

const errorBody = (error: string, status: number) =>
  Response.json({ error, message: "refused" }, { status });

describe("sseTransport", () => {
  it.each<[string, () => Response, ConnectionEnd]>([
    ["a 503 without a body", () => new Response(null, { status: 503 }), { reason: "dropped" }],
    [
      "a 502 with an HTML page",
      () => new Response("<html>", { status: 502 }),
      { reason: "dropped" },
    ],
    [
      "a 400 bad_cursor ErrorBody",
      () => errorBody("bad_cursor", 400),
      { reason: "refused", close: "bad_cursor", status: 400 },
    ],
    [
      "a 400 bad_scope ErrorBody",
      () => errorBody("bad_scope", 400),
      { reason: "refused", close: "bad_scope", status: 400 },
    ],
    [
      "a 401 without an ErrorBody",
      () => new Response(null, { status: 401 }),
      { reason: "refused", close: "unauthorized", status: 401 },
    ],
    [
      "a 403 without an ErrorBody",
      () => new Response(null, { status: 403 }),
      { reason: "refused", close: "forbidden", status: 403 },
    ],
    [
      "a 401 unauthorized ErrorBody",
      () => errorBody("unauthorized", 401),
      { reason: "refused", close: "unauthorized", status: 401 },
    ],
    [
      "a 410 gone ErrorBody",
      () => errorBody("gone", 410),
      { reason: "refused", close: "gone", status: 410 },
    ],
  ])("ends on %s as %j", async (_, answer, expected) => {
    const { fetch } = stubFetch(answer);
    expect(await endOf({ url: () => "https://example.org/log", fetch })).toEqual(expected);
  });

  it("sends the app's headers next to Last-Event-ID and accept", async () => {
    const { fetch, calls } = stubFetch(() => new Response(null, { status: 503 }));
    const conn = sseTransport({
      url: () => "https://example.org/log",
      fetch,
      headers: () => ({ authorization: "Bearer canary-7f3a" }),
    }).open("s", { epoch: "aaaa", seq: 4 });
    await new Promise<void>((resolve) => conn.onEnd(() => resolve()));
    expect(calls[0]?.headers).toEqual({
      authorization: "Bearer canary-7f3a",
      accept: "text/event-stream",
      "last-event-id": "aaaa.4",
    });
  });

  it.each([
    ["/api/stream?scope=a", null, "/api/stream?scope=a&wire=1"],
    ["/api/stream?scope=a", "head", "/api/stream?scope=a&wire=1&from=head"],
    ["stream", null, "stream?wire=1"],
    ["https://example.org/log?wire=0#x", null, "https://example.org/log?wire=1#x"],
  ] as const)("builds %s from %j as %s, relative or absolute", async (url, from, expected) => {
    const { fetch, calls } = stubFetch(() => new Response(null, { status: 503 }));
    const conn = sseTransport({ url: () => url, fetch }).open("s", from);
    await new Promise<void>((resolve) => conn.onEnd(() => resolve()));
    expect(calls[0]?.url).toBe(expected);
  });

  it("ends as a drop when url() throws, instead of throwing from open", async () => {
    const { fetch, calls } = stubFetch(() => new Response(null, { status: 503 }));
    const end = await endOf({
      url: () => {
        throw new TypeError("no base");
      },
      fetch,
    });
    expect(end).toEqual({ reason: "dropped" });
    expect(calls).toEqual([]);
  });
});

describe("wsTransport", () => {
  it("sends an unsubscribe when a connection closes, which frees the server's slot", async () => {
    const s = await setup();
    const rig = await wsRig(s.log, s.serve, { maxSubscriptions: 1 });
    const seen = (conn: ReturnType<typeof rig.transport.open>) => {
      const ts: string[] = [];
      conn.onMessage((m) => void ts.push(m.t));
      return ts;
    };
    const first = rig.transport.open("s", null);
    const a = seen(first);
    await s.until(() => a.includes("caughtUp"), "caughtUp");
    first.close();
    const frames = rig.sent().map((f) => ({
      t: Reflect.get(Object(f), "t"),
      sub: Reflect.get(Object(f), "sub"),
    }));
    expect(frames.at(-1)).toEqual({ t: "unsubscribe", sub: frames[0]?.sub });
    const b = seen(rig.transport.open("s", null));
    await s.until(() => b.includes("caughtUp"), "a second subscription");
    expect(b).toEqual(["hello", "caughtUp"]);
  });

  it("sends its options with every subscribe", async () => {
    const s = await setup();
    const rig = await wsRig(s.log, s.serve, { options: { role: "reader" } });
    rig.transport.open("s", null);
    await s.settle(2);
    expect(Reflect.get(Object(rig.sent()[0]), "options")).toEqual({ role: "reader" });
  });
});

describe("memoryTransport", () => {
  it("counts open connections down to 0 on close and on dropAll", async () => {
    const s = await setup();
    await s.log.write("s", [{ op: "append", body: note("a") }]);
    const t = memoryTransport(s.log, s.serve);
    const a = t.open("s", null);
    const ends: ConnectionEnd[] = [];
    t.open("s", null).onEnd((e) => void ends.push(e));
    expect(t.openConnections).toBe(2);
    a.close();
    expect(t.openConnections).toBe(1);
    t.dropAll();
    expect(t.openConnections).toBe(0);
    expect(ends).toEqual([{ reason: "dropped" }]);
    await s.settle(3);
    expect(s.clock.pending()).toBe(0);
  });
});
