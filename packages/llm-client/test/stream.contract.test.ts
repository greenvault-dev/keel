import { describeMessagesClientConformance, METER_REQUEST } from "@keel-kit/agent-contract/testing";
import { systemClock, systemRandom } from "@keel-kit/base";
import { fakeFetch } from "@keel-kit/base/testing/fetch";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { expect, it } from "vitest";
import { classifyResponse, createAnthropicClient, parseRetryAfter } from "../src/index.ts";

const start = {
  type: "message_start",
  message: {
    model: "fixture",
    usage: { input_tokens: 2, cache_creation_input_tokens: 4, cache_read_input_tokens: 6 },
  },
};
const sse = (v: unknown) => "data: " + JSON.stringify(v) + "\r\n\r\n";
function stream(tool = false) {
  return new Response(
    [
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: tool
          ? { type: "tool_use", name: "echo", id: "u", input: {} }
          : { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: tool
          ? { type: "input_json_delta", partial_json: '{"a":1}' }
          : { type: "text_delta", text: "Hi" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: tool ? "tool_use" : "max_tokens" },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ]
      .map(sse)
      .join(""),
  );
}
function fixture(handler: () => Response) {
  const f = fakeFetch();
  f.on("POST", "/v1/messages", handler);
  return {
    get requests() {
      return f.requests;
    },
    client: createAnthropicClient({
      fetch(this: void, url, init) {
        expect(this).toBeUndefined();
        return f.fetch(url, init);
      },
      clock: systemClock,
      random: systemRandom,
      apiKey: "fixture",
      retry: { maxAttempts: 2, baseMs: 0, maxMs: 0, jitter: "none" },
    }),
  };
}
describeMessagesClientConformance(
  () => (scenario) => {
    const { client } = fixture(() => {
      if (scenario === "abort_mid_stream")
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sse(start)));
            },
          }),
        );
      if (scenario === "failure") return new Response(null, { status: 401 });
      return stream(scenario === "tool_use");
    });
    return {
      client,
      failure: "auth",
      request: {
        ...METER_REQUEST,
        tools: [{ name: "echo", description: "echo", inputSchema: {} }],
      },
    };
  },
  vitestApi,
);
it("retries before the first event and preserves usage and stop reason", async () => {
  let n = 0;
  const { client } = fixture(() =>
    n++ === 0 ? new Response(null, { status: 429, headers: { "retry-after": "0" } }) : stream(),
  );
  const r = await client.send(METER_REQUEST, new AbortController().signal);
  expect(n).toBe(2);
  expect(r).toMatchObject({
    ok: true,
    value: {
      stopReason: "max_tokens",
      usage: { inputTokens: 2, cacheReadTokens: 6, cacheWriteTokens: 4, outputTokens: 1 },
    },
  });
});
it("never replays a partially delivered answer", async () => {
  const f = fixture(() => new Response(sse(start)));
  expect(await f.client.send(METER_REQUEST, new AbortController().signal)).toMatchObject({
    ok: false,
    error: { kind: "network" },
  });
  expect(f.requests).toHaveLength(1);
});
it("maps provider errors and date or seconds delays", () => {
  expect(parseRetryAfter("1.5", 0)).toBe(1500);
  expect(parseRetryAfter("Thu, 01 Jan 1970 00:01:00 GMT", 2000)).toBe(58000);
  expect(classifyResponse(200, new Headers(), { error: { type: "overloaded_error" } })?.kind).toBe(
    "overloaded",
  );
  expect([400, 403, 429, 529].map((s) => classifyResponse(s, new Headers(), {})?.kind)).toEqual([
    "invalid",
    "auth",
    "rate_limited",
    "overloaded",
  ]);
});
