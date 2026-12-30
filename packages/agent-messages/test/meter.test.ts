import type { AgentEventBody, AgentSession, Settings, StartSpec } from "@keel-kit/agent-contract";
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
  expect(await end.promise).toEqual({
    type: "turn_ended",
    turnId: expect.any(String),
    outcome: "failed",
    reason: "limit",
    usage: { outputTokens: 4 },
  });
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
  expect(rows?.slice(2)).toMatchObject([
    { role: "user", content: [{ is_error: false }] },
    { role: "user", content: [{ is_error: true, tool_use_id: "u1", content: "Not today" }] },
  ]);
  await session.stop();
});

it("says which tool name is too long for the API", async () => {
  const ids = sequentialIds();
  const exited = Promise.withResolvers<AgentEventBody>();
  const name = "n".repeat(60);
  createMessagesBackend({
    client: recordedMessagesClient([]),
    store: memoryConversationStore(),
    ids,
    models: ["fixture"],
    maxTokens: 32,
    maxToolRounds: 2,
    systemPrompt: "",
  }).start(
    {
      cwd: ".",
      env: "inherit",
      plugins: [],
      settingSources: [],
      tools: "inherit",
      writeFence: "none",
      mcp: {
        strict: {
          app: {
            transport: "inproc",
            tools: [
              { name, description: name, inputSchema: {}, run: async () => ({ content: null }) },
            ],
          },
        },
      },
    },
    { ids, clock: fakeClock(), emit: exited.resolve },
  );
  expect(await exited.promise).toMatchObject({
    reason: "spec_rejected",
    message: `the tool name mcp__app__${name} is longer than 64 characters, its server included`,
  });
});

it("ends a start that may work later in another way than one that cannot", async () => {
  const ids = sequentialIds();
  const store = memoryConversationStore();
  const start = async (load: typeof store.load, settings: Settings = {}) => {
    const exited = Promise.withResolvers<AgentEventBody>();
    createMessagesBackend({
      client: recordedMessagesClient([]),
      store: { ...store, load },
      ids,
      models: ["fixture"],
      maxTokens: 32,
      maxToolRounds: 2,
      systemPrompt: "",
    }).start(
      {
        cwd: ".",
        env: "inherit",
        plugins: [],
        settingSources: [],
        tools: "inherit",
        writeFence: "none",
        mcp: { strict: {} },
        resume: "known",
        settings,
      },
      { ids, clock: fakeClock(), emit: exited.resolve },
    );
    return exited.promise;
  };
  expect(await start(() => Promise.reject(new Error("store down")))).toMatchObject({
    reason: "handshake_failed",
  });
  expect(await start(async () => undefined)).toMatchObject({
    reason: "spec_rejected",
    message: expect.stringContaining("another backend"),
  });
  const effort = { effort: "high" };
  expect(await start(async () => [], effort)).toMatchObject({
    reason: "spec_rejected",
    message: "settings.effort: this backend has none, so high cannot be set",
  });
});
