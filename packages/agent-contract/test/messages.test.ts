import { systemClock } from "@keel-kit/base";
import { describe, expect, it } from "vitest";
import {
  isTerminalChunk,
  MessagesChunkSchema,
  MessagesFailures,
  MessagesRequestSchema,
  type MessagesWireFailure,
  ModelStepSchema,
  StepMeterFailures,
} from "../src/messages.ts";
import {
  type RecordedStream,
  recordedMessagesClient,
  scriptedMessagesClient,
} from "../src/testing/messages-client.ts";
import { fakeModelStepMeter } from "../src/testing/model-step-meter.ts";
import { request } from "./support.ts";

async function collect(src: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const c of src) out.push(c);
  return out;
}

describe("./messages shapes", () => {
  it("an error chunk carries the wire form, never a cause", () => {
    const f = MessagesFailures.make(
      "invalid",
      "bad request",
      { status: 400 },
      new Error("secret canary-x1"),
    );
    const wire: MessagesWireFailure = MessagesFailures.toWire(f);
    expect(wire).toEqual({ kind: "invalid", message: "bad request", status: 400 });
    expect(MessagesChunkSchema.safeParse({ type: "error", error: wire }).success).toBe(true);
    expect(
      MessagesChunkSchema.safeParse({ type: "error", error: { ...wire, cause: "x" } }).success,
    ).toBe(false);
  });

  it.each([
    [{ type: "done", stopReason: "end_turn", usage: {}, message: {} }, true],
    [{ type: "error", error: { kind: "aborted", message: "x" } }, true],
    [{ type: "text_delta", index: 0, text: "a" }, false],
    [{ type: "message_start", model: "m" }, false],
  ] as const)("isTerminalChunk(%j) is %s", (chunk, terminal) => {
    expect(isTerminalChunk(MessagesChunkSchema.parse(chunk))).toBe(terminal);
  });

  it("rejects a request without a positive maxTokens and a step without a turn", () => {
    expect(MessagesRequestSchema.safeParse({ ...request, maxTokens: 0 }).success).toBe(false);
    expect(ModelStepSchema.safeParse({ turnId: "", step: 1, request }).success).toBe(false);
    expect(ModelStepSchema.safeParse({ turnId: "t", step: 1, request }).success).toBe(true);
  });
});

describe("recordedMessagesClient", () => {
  it("refuses a fixture that breaks the terminal rule at creation", () => {
    expect(() =>
      recordedMessagesClient([{ chunks: [{ type: "message_start", model: "m" }] }]),
    ).toThrow(/must end/);
    const done = { type: "done", stopReason: "end_turn", usage: {}, message: {} } as const;
    expect(() => recordedMessagesClient([{ chunks: [done, done] }])).toThrow(/more than one/);
  });

  it("replays a fixture, then answers invalid once the fixtures run out, and records requests", async () => {
    const done = {
      type: "done",
      stopReason: "end_turn",
      usage: { outputTokens: 1 },
      message: {},
    } as const;
    const client = recordedMessagesClient([{ chunks: [done], expect: { model: request.model } }]);
    const signal = new AbortController().signal;
    expect(await collect(client.stream(request, signal))).toEqual([done]);
    expect(await collect(client.stream(request, signal))).toMatchObject([
      {
        type: "error",
        error: { kind: "invalid", status: 400, message: "no recorded stream left" },
      },
    ]);
    expect(client.requests).toEqual([request, request]);
  });

  it("with untilAbort, yields its chunks and waits until the abort, then ends aborted", async () => {
    const start = { type: "message_start", model: "m" } as const;
    const done = { type: "done", stopReason: "end_turn", usage: {}, message: {} } as const;
    expect(() => recordedMessagesClient([{ chunks: [start, done], untilAbort: true }])).toThrow(
      /holds no done or error/,
    );
    const ac = new AbortController();
    const seen: unknown[] = [];
    const run = (async () => {
      for await (const c of recordedMessagesClient([{ chunks: [start], untilAbort: true }]).stream(
        request,
        ac.signal,
      ))
        seen.push(c);
    })();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([start]);
    ac.abort();
    await run;
    expect(seen).toMatchObject([start, { type: "error", error: { kind: "aborted" } }]);
  });

  it("answers invalid when the model differs", async () => {
    const done = { type: "done", stopReason: "end_turn", usage: {}, message: {} } as const;
    const client = recordedMessagesClient([{ chunks: [done], expect: { model: "other" } }]);
    expect(await collect(client.stream(request, new AbortController().signal))).toMatchObject([
      { type: "error", error: { kind: "invalid", status: 400, message: /expects model other/ } },
    ]);
  });

  it.each<[string, readonly RecordedStream[]]>([
    ["the fixtures ran out", []],
    [
      "the model differs",
      [
        {
          chunks: [{ type: "done", stopReason: "end_turn", usage: {}, message: {} }],
          expect: { model: "other" },
        },
      ],
    ],
  ])("an already-aborted signal yields aborted even when %s", async (_, fixtures) => {
    const ac = new AbortController();
    ac.abort();
    expect(
      await collect(recordedMessagesClient(fixtures).stream(request, ac.signal)),
    ).toMatchObject([{ type: "error", error: { kind: "aborted" } }]);
  });
});

describe("fakeModelStepMeter", () => {
  it("names tickets by key, turn and step, records charges once, and refuses on demand", async () => {
    const meter = fakeModelStepMeter();
    const step = { turnId: "t1", step: 1, context: { key: "k" }, request };
    const a = await meter.beforeRequest(step);
    const b = await meter.beforeRequest(step);
    expect(a).toEqual({ ok: true, value: { ticket: "k:t1:1" } });
    expect(b).toEqual({ ok: true, value: { ticket: "k:t1:1#2" } });
    await meter.afterResponse("k:t1:1", { outputTokens: 3 });
    await meter.afterResponse("k:t1:1", { outputTokens: 99 });
    expect(meter.steps[0]).toMatchObject({ charged: true, usage: { outputTokens: 3 } });
    meter.refuse();
    const refused = await meter.beforeRequest({ ...step, step: 2 });
    expect(!refused.ok && StepMeterFailures.is(refused.error)).toBe(true);
    expect(meter.refusals).toHaveLength(1);
  });
});

describe("scriptedMessagesClient", () => {
  const o = { clock: systemClock, ids: { next: () => "call-1" } };
  it("asks the script again with what the tools answered since the last prompt", async () => {
    const client = scriptedMessagesClient(
      ({ prompt, results }) =>
        results.length
          ? { say: `${prompt}: ${results.map((r) => r.text + r.failed).join()}` }
          : { call: { tool: "look", input: {} } },
      o,
    );
    const tools = [{ name: "mcp__desk__look", description: "", inputSchema: {} }];
    const ask = { role: "user", content: [{ type: "text", text: "Which?" }] };
    const answer = { type: "tool_result", tool_use_id: "call-1", is_error: false, content: "Red" };
    const old = [ask, { role: "user", content: [{ ...answer, content: "Blue" }] }];
    const { signal } = new AbortController();
    const first = await collect(
      client.stream({ ...request, tools, messages: [...old, ask] }, signal),
    );
    expect(first).toMatchObject([
      { type: "tool_use", name: "mcp__desk__look" },
      { type: "done", stopReason: "tool_use" },
    ]);
    const messages = [...old, ask, { role: "user", content: [answer] }];
    const last = await collect(client.stream({ ...request, tools, messages }, signal));
    expect(last.at(-1)).toMatchObject({
      message: { content: [{ type: "text", text: "Which?: Redfalse" }] },
    });
    // Read between two steps, or after a turn that was cut off, the next request shares the message of the results.
    const also = { type: "text", text: "And now?" };
    const joined = [...old, ask, { role: "user", content: [answer, ...ask.content, also] }];
    const next = await collect(client.stream({ ...request, tools, messages: joined }, signal));
    expect(next).toMatchObject([{ type: "tool_use" }, { type: "done" }]);
  });
  it("ends aborted while it thinks", async () => {
    const client = scriptedMessagesClient(() => ({ say: "Late", waitMs: 60_000 }), o);
    const stop = new AbortController();
    const chunks = collect(client.stream(request, stop.signal));
    stop.abort();
    expect(await chunks).toMatchObject([{ type: "error", error: { kind: "aborted" } }]);
  });
});
