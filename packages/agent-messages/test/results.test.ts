import type {
  AgentEventBody,
  AgentRequest,
  AgentSession,
  InprocToolContext,
  InprocToolResult,
} from "@keel-kit/agent-contract";
import { recordedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { expect, it } from "vitest";
import { createMessagesBackend } from "../src/index.ts";
import { memoryConversationStore } from "../src/testing/conversation-store.ts";

const image = { type: "image", data: "aGk=", mimeType: "image/png" };
const audio = { type: "audio", data: "aGk=", mimeType: "audio/wav" };
const text = (value: string) => ({ type: "text", text: value });

it("gives the model every shape a tool may return, and asks with allow once or deny", async () => {
  const cases: [InprocToolResult, unknown][] = [
    [{ content: "Saved" }, "Saved"],
    [{ content: { id: 1 } }, [text('{"id":1}')]],
    [
      { content: [text("Saved"), text(""), image] },
      [
        text("Saved"),
        { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } },
      ],
    ],
    [{ content: [audio] }, [text(JSON.stringify({ ...audio, data: "left out" }))]],
    [{ content: [] }, ""],
    [{ content: [image], isError: true }, [text(JSON.stringify({ ...image, data: "left out" }))]],
    [{ content: "", isError: true }, "Tool failed"],
  ];
  const ids = sequentialIds("id-"),
    clock = fakeClock(),
    store = memoryConversationStore();
  const calls = cases.map((_, index) => ({
    type: "tool_use" as const,
    index,
    id: "u" + index,
    name: "mcp__app__t" + index,
    input: {},
  }));
  const done = { type: "done" as const, usage: {}, stopReason: "end_turn" };
  const client = recordedMessagesClient([
    { chunks: [...calls, { ...done, message: { role: "assistant", content: calls } }] },
    { chunks: [{ ...done, message: { role: "assistant", content: "Done" } }] },
  ]);
  const backend = createMessagesBackend({
    client,
    store,
    ids,
    models: ["fixture"],
    maxTokens: 32,
    maxToolRounds: 2,
    systemPrompt: "",
  });
  const ready = Promise.withResolvers<void>(),
    end = Promise.withResolvers<AgentEventBody>();
  const seen: AgentEventBody[] = [],
    told: Omit<InprocToolContext, "signal">[] = [];
  const offered = new Set<AgentRequest["offered"][number]>();
  const session: AgentSession = backend.start(
    {
      handle: "saved",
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
            tools: cases.map(([result], i) => ({
              name: "t" + i,
              description: "",
              inputSchema: {},
              async run(_, { signal: _signal, ...where }) {
                told.push(where);
                return result;
              },
            })),
          },
        },
      },
    },
    {
      ids,
      clock,
      emit(e) {
        seen.push(e);
        if (e.type === "session_ready") ready.resolve();
        if (e.type === "request_open") {
          for (const o of e.request.offered) offered.add(o);
          session.dispatch({
            op: "respond",
            requestKey: e.request.requestKey,
            decision: { kind: "allow", scope: "once" },
          });
        }
        if (e.type === "turn_ended") end.resolve(e);
      },
    },
  );
  await ready.promise;
  session.dispatch({ op: "send", clientId: "a", content: [{ type: "text", text: "go" }] });
  expect(await end.promise).toMatchObject({ outcome: "completed" });
  expect([...offered]).toEqual(["allow_once", "deny"]);
  const prompt = seen.find((e) => e.type === "item_open" && e.kind === "prompt");
  if (prompt?.type !== "item_open") throw Error("Missing prompt");
  expect(told[0]).toEqual({ turnId: prompt.turnId, promptId: prompt.itemId, callId: "u0" });
  expect(client.requests[1]?.messages[2]).toEqual({
    role: "user",
    content: cases.map(([result, content], i) => ({
      type: "tool_result",
      tool_use_id: "u" + i,
      is_error: result.isError ?? false,
      content,
    })),
  });
  await session.stop();
});

it("ends a turn that was stopped without a failure", async () => {
  const ids = sequentialIds("id-"),
    seen: AgentEventBody[] = [],
    ended = Promise.withResolvers<void>();
  const session: AgentSession = createMessagesBackend({
    client: recordedMessagesClient([{ untilAbort: true, chunks: [] }]),
    store: memoryConversationStore(),
    ids,
    models: ["fixture"],
    maxTokens: 32,
    maxToolRounds: 2,
    systemPrompt: "",
  }).start(
    {
      handle: "stopped",
      cwd: ".",
      env: "inherit",
      plugins: [],
      settingSources: [],
      tools: "inherit",
      writeFence: "none",
      mcp: "inherit",
    },
    {
      ids,
      clock: fakeClock(),
      emit(e) {
        seen.push(e);
        if (e.type === "session_ready")
          session.dispatch({ op: "send", clientId: "c", content: [{ type: "text", text: "Go" }] });
        if (e.type === "turn_started") queueMicrotask(() => session.dispatch({ op: "interrupt" }));
        if (e.type === "turn_ended") queueMicrotask(ended.resolve);
      },
    },
  );
  await ended.promise;
  expect(seen.find((e) => e.type === "turn_ended")).toMatchObject({ outcome: "interrupted" });
  // The words of a client about an aborted request are not for the person who stopped it.
  expect(JSON.stringify(seen)).not.toContain("aborted");
});
