import { type AgentEventBody, ISOLATION } from "@keel-kit/agent-contract";
import type { MessagesChunk } from "@keel-kit/agent-contract/messages";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
  type TurnStep,
} from "@keel-kit/agent-contract/testing/backend";
import { recordedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { err, ok } from "@keel-kit/result";
import { expect, it } from "vitest";
import { agentCompleter, classifyFailureText, isolatedRunner } from "../src/agent.ts";
import { CallFailures, type RawRequest } from "../src/index.ts";
import { messagesCompleter } from "../src/messages.ts";
import { scriptedCompleter } from "../src/testing/completer.ts";
import { scriptedTurnRunner } from "../src/testing/turn-runner.ts";
import { describeCompleterConformance, describeTurnRunnerConformance } from "../src/testing.ts";

const output = { count: 1 },
  usage = { outputTokens: 2 };
const request: RawRequest = {
  model: "fixture",
  input: [
    { type: "image", mediaType: "image/png", data: "YQ==" },
    { type: "text", text: "count" },
  ],
  system: "Count.",
  jsonSchema: { type: "object" },
  maxOutputTokens: 20,
};
const auth = CallFailures.make("auth", "Authentication failed");
const reported = { model: "reported", usage, output };
const ready: AgentEventBody = {
  type: "session_ready",
  settings: { model: reported.model },
  handle: "h",
};
const start: AgentEventBody = { type: "turn_started", turnId: "t", clientIds: ["c"] };
const end: AgentEventBody = { type: "turn_ended", turnId: "t", outcome: "completed", usage };
const tool: MessagesChunk = {
  type: "tool_use",
  index: 0,
  id: "use",
  name: "result",
  input: output,
};

function messages(chunks: MessagesChunk[]) {
  const client = recordedMessagesClient([{ chunks }]);
  return { client, completer: messagesCompleter({ client, toolName: "result" }) };
}

describeCompleterConformance(
  () => (scenario) => scriptedCompleter([scenario === "auth" ? err(auth) : ok(reported)]),
  vitestApi,
  { label: "scripted" },
);
describeCompleterConformance(
  () => (scenario) =>
    messages(
      scenario === "auth"
        ? [{ type: "error", error: auth }]
        : [
            { type: "message_start", model: reported.model },
            tool,
            { type: "done", message: {}, stopReason: "tool_use", usage },
          ],
    ).completer,
  vitestApi,
  { label: "messages" },
);
describeCompleterConformance(
  () => (scenario) =>
    agentCompleter({
      runner: scriptedTurnRunner([
        {
          bodies:
            scenario === "auth"
              ? [ready, start, { ...end, outcome: "failed", error: auth.message }]
              : [
                  ready,
                  start,
                  { type: "item_open", kind: "reasoning", itemId: "r", text: "ignore" },
                  { type: "item_open", kind: "text", itemId: "a" },
                  { type: "item_delta", itemId: "a", channel: "text", text: "partial" },
                  { type: "item_final", itemId: "a", text: JSON.stringify(output) },
                  end,
                ],
        },
      ]),
    }),
  vitestApi,
  { label: "agent" },
);

const proven = { ...SCRIPTED_CAPABILITIES, isolation: ISOLATION, limits: ["maxTurns"] as const };
function isolated(steps: TurnStep[], capabilities: typeof SCRIPTED_CAPABILITIES = proven) {
  const backend = createScriptedBackend({
    capabilities,
    scripts: [{ settings: { model: "fixture" }, turns: [{ steps, usage, costUsd: 0.01 }] }],
  });
  const clock = fakeClock();
  let removed = false;
  const runner = isolatedRunner({
    backend,
    clock,
    ids: sequentialIds(),
    stopGraceMs: 5,
    async scratch() {
      return {
        cwd: "scratch",
        env: { CONFIG: "fresh" },
        async remove() {
          removed = true;
        },
      };
    },
  });
  return { backend, runner, advance: () => clock.advance(0), removed: () => removed };
}

describeTurnRunnerConformance(
  () => (scenario) =>
    isolated(
      scenario === "failure"
        ? [{ fail: "overloaded" }]
        : scenario === "interrupt"
          ? [{ wait: 100 }]
          : [{ text: "{}" }],
    ),
  vitestApi,
  { label: "isolated" },
);
describeTurnRunnerConformance(
  () => (scenario) => ({
    runner: scriptedTurnRunner([
      {
        bodies:
          scenario === "interrupt"
            ? [ready, start]
            : [
                ready,
                start,
                scenario === "failure" ? { ...end, outcome: "failed", error: "overloaded" } : end,
              ],
        untilAbort: scenario === "interrupt",
      },
    ]),
    async advance() {},
  }),
  vitestApi,
  { label: "scripted" },
);

it("checks every isolation field and the turn limit before starting, then removes scratch", async () => {
  for (const capabilities of [
    ...ISOLATION.map((field) => ({
      ...proven,
      isolation: ISOLATION.filter((other) => other !== field),
    })),
    { ...proven, limits: [] },
  ]) {
    const s = isolated([], capabilities);
    const result = await agentCompleter(s).complete(request, new AbortController().signal);
    expect(result).toMatchObject({ error: { kind: "unavailable", costUsd: 0 } });
    expect(s.backend.starts).toHaveLength(0);
    expect(s.removed()).toBe(true);
  }
});
it("sends a single isolated turn with a fresh environment and captures its charge", async () => {
  const s = isolated([{ text: JSON.stringify(output) }]);
  const result = agentCompleter(s).complete(request, new AbortController().signal);
  await s.advance();
  expect(await result).toEqual(ok({ output, usage, model: "fixture", costUsd: 0.01 }));
  expect(s.backend.starts).toEqual([
    {
      cwd: "scratch",
      env: { only: { CONFIG: "fresh" } },
      tools: { only: { allow: [] } },
      mcp: { strict: {} },
      settingSources: [],
      plugins: [],
      systemPromptAppend: expect.stringContaining(JSON.stringify(request.jsonSchema)),
      writeFence: "cwd",
      limits: { maxTurns: 1 },
      settings: { model: "fixture" },
    },
  ]);
  expect(s.removed()).toBe(true);
});
it("forces a named tool and treats a partial result as truncated", async () => {
  const { client, completer } = messages([
    { type: "message_start", model: "fixture" },
    tool,
    { type: "done", usage, message: {}, stopReason: "max_tokens" },
  ]);
  expect(await completer.complete(request, new AbortController().signal)).toMatchObject({
    error: { kind: "truncated", usage },
  });
  expect(client.requests).toMatchObject([
    {
      tools: [{ name: "result", inputSchema: request.jsonSchema }],
      toolChoice: { type: "tool", name: "result" },
      maxTokens: 20,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: "YQ==" } },
            { type: "text", text: "count" },
          ],
        },
      ],
    },
  ]);
});
it("recognizes reset timestamps and retry delays in turn failures", () => {
  expect(classifyFailureText("usage_limit resetsAt=1234")).toMatchObject({
    kind: "usage_limited",
    resetsAt: 1234,
  });
  expect(classifyFailureText("429 Retry-After: 2")).toMatchObject({
    kind: "rate_limited",
    retryAfterMs: 2000,
  });
});

it.each(["abort", "timeout", "exit"] as const)(
  "stops and removes scratch after %s even with no send acknowledgement",
  async (mode) => {
    const clock = fakeClock(),
      events: string[] = [];
    const runner = isolatedRunner({
      clock,
      ids: sequentialIds(),
      stopGraceMs: 5,
      async scratch() {
        return {
          cwd: "scratch",
          env: {},
          async remove() {
            events.push("remove");
          },
        };
      },
      backend: {
        id: "unresponsive",
        capabilities: () => ({ ...proven, settleBoundMs: 20 }),
        start(_, deps) {
          deps.emit({ ...ready, settings: { model: request.model } });
          if (mode === "exit")
            deps.emit({ type: "session_exited", reason: "crashed", resumable: false });
          return {
            dispatch(c) {
              events.push(c.op);
              return { status: "pending", settled: new Promise(() => {}) };
            },
            async stop() {
              events.push("stop");
            },
          };
        },
      },
    });
    const control = new AbortController();
    const work = agentCompleter({ runner }).complete(request, control.signal);
    await clock.advance(0);
    if (mode === "abort") control.abort();
    await clock.advance(mode === "timeout" ? 25 : 5);
    expect(events).toEqual(
      mode === "exit" ? ["stop", "remove"] : ["send", "interrupt", "stop", "remove"],
    );
    expect(await work).toMatchObject({
      error: { kind: mode === "exit" ? "unavailable" : mode === "abort" ? "aborted" : "timeout" },
    });
    expect(clock.pending()).toBe(0);
  },
);
