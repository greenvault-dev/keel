import type { AgentEventBody, AgentSession, StartSpec } from "@keel-kit/agent-contract";
import { StepMeterFailures } from "@keel-kit/agent-contract/messages";
import { recordedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { err, ok } from "@keel-kit/result";
import { expect, it } from "vitest";
import { createMessagesBackend } from "../src/index.ts";
import { memoryConversationStore } from "../src/testing/conversation-store.ts";

it("settles before each permission request, stores a denial and stops on the next refused step", async () => {
  const ids = sequentialIds("id-"),
    clock = fakeClock(),
    store = memoryConversationStore();
  const calls = ["safe", "blocked"].map((name, index) => ({
    type: "tool_use" as const,
    index,
    id: "u" + index,
    name: "mcp__tools__" + name,
    input: {},
  }));
  const message = { role: "assistant", content: calls };
  const client = recordedMessagesClient([
    {
      chunks: [
        { type: "text_delta", index: 2, text: "Two " },
        { type: "text_delta", index: 2, text: "steps" },
        ...calls,
        { type: "done", message, usage: { outputTokens: 4 }, stopReason: "tool_use" },
      ],
    },
  ]);
  const order: string[] = [];
  const spec: StartSpec = {
    handle: "saved",
    cwd: ".",
    env: "inherit",
    plugins: [],
    settingSources: [],
    tools: "inherit",
    writeFence: "none",
    mcp: {
      strict: {
        tools: {
          transport: "inproc",
          tools: ["safe", "blocked"].map((name) => ({
            name,
            description: name,
            inputSchema: {},
            family: "read",
            async run() {
              order.push(name);
              return { content: name };
            },
          })),
        },
      },
    },
  };
  const backend = createMessagesBackend({
    client,
    store,
    ids,
    models: ["fixture"],
    maxTokens: 32,
    maxToolRounds: 2,
    systemPrompt: "",
    meter: {
      async beforeRequest(s) {
        return s.step === 1
          ? ok({ ticket: "one" })
          : err(StepMeterFailures.make("refused", "full"));
      },
      async afterResponse() {
        await Promise.resolve();
        order.push("settled");
      },
    },
  });
  const end = Promise.withResolvers<AgentEventBody>(),
    ready = Promise.withResolvers<void>();
  const session: AgentSession = backend.start(spec, {
    ids,
    clock,
    emit(e) {
      if (e.type === "session_ready") ready.resolve();
      if (e.type === "item_final" && e.text !== undefined) order.push(e.text);
      if (e.type === "request_open") {
        const { requestKey, tool } = e.request;
        order.push(tool?.name ?? "");
        session.dispatch({
          op: "respond",
          requestKey,
          decision: tool?.name.endsWith("safe")
            ? { kind: "allow", scope: "once" }
            : { kind: "deny", message: "Not today" },
        });
      }
      if (e.type === "turn_ended") end.resolve(e);
    },
  });
  await ready.promise;
  session.dispatch({ op: "send", clientId: "a", content: [{ type: "text", text: "hello" }] });
  expect(await end.promise).toMatchObject({ outcome: "failed", error: "Budget refused" });
  expect(order).toEqual([
    "settled",
    "Two steps",
    "mcp__tools__safe",
    "safe",
    "mcp__tools__blocked",
  ]);
  expect(client.requests).toHaveLength(1);
  const rows = await store.load("saved");
  expect(rows?.[1]).toEqual(message);
  expect(rows?.[2]).toMatchObject({
    role: "user",
    content: [{ is_error: false }, { is_error: true, tool_use_id: "u1", content: "Not today" }],
  });
  await session.stop();
});
