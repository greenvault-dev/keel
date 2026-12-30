// Fixtures shared by the conformance run and the mutation tests.
import type { Capabilities } from "../src/backend.ts";
import { type MessagesChunk, MessagesFailures, type MessagesRequest } from "../src/messages.ts";
import { SCRIPTED_CAPABILITIES } from "../src/testing/backend.ts";
import { fakeMcpClientFactory } from "../src/testing/mcp-client-factory.ts";
import { type RecordedStream, recordedMessagesClient } from "../src/testing/messages-client.ts";
import {
  MCP_CONFORMANCE_TOOLS,
  type McpClientFactorySubject,
  type MessagesClientFactory,
  type MessagesScenario,
} from "../src/testing.ts";

/** Steer, settings at the next turn, no handles, no history, no questions, nothing per turn, no isolation. */
export const STEER: Capabilities = {
  ...SCRIPTED_CAPABILITIES,
  midTurnSend: "steer",
  liveSettings: false,
  mintHandle: false,
  fork: false,
  history: false,
  requestKinds: ["permission"],
  perTurn: [],
  mcpTransports: [],
  isolation: [],
  callIds: false,
  recoversCalls: false,
};
/** No mid-turn send, no withdraw or configure, context only per turn. */
export const MINIMAL: Capabilities = {
  ...SCRIPTED_CAPABILITIES,
  commands: ["send", "interrupt", "respond"],
  midTurnSend: "none",
  perTurn: ["context"],
  isolation: ["mcp"],
};
/**
 * Every isolation field announced, nothing per turn, no mid-turn send, no handles: every refusal-bearing
 * role is excused, so the general cases alone hold the backend to its refusals. The write fence is announced
 * only to reach that excusal; the contract does not observe a fence.
 */
export const SEALED: Capabilities = {
  ...SCRIPTED_CAPABILITIES,
  midTurnSend: "none",
  mintHandle: false,
  fork: false,
  perTurn: [],
  isolation: [
    "tools",
    "settingSources",
    "plugins",
    "mcp",
    "systemPromptAppend",
    "writeFence",
    "env",
  ],
};
/** Profiles of what the scripted backend announces; together they reach every excusal branch. */
export const PROFILES: Readonly<Record<string, Capabilities>> = {
  full: SCRIPTED_CAPABILITIES,
  steer: STEER,
  minimal: MINIMAL,
  sealed: SEALED,
};

export const request: MessagesRequest = {
  model: "conformance-model",
  messages: [{ role: "user", content: "Say hello." }],
  maxTokens: 64,
};
export const toolRequest: MessagesRequest = {
  ...request,
  tools: [{ name: "lookup", description: "Looks a word up.", inputSchema: { type: "object" } }],
  toolChoice: { type: "tool", name: "lookup" },
};
const start: MessagesChunk = { type: "message_start", model: "conformance-model", id: "msg-1" };
const done: MessagesChunk = {
  type: "done",
  stopReason: "end_turn",
  usage: { inputTokens: 9, outputTokens: 3 },
  message: { role: "assistant", content: [{ type: "text", text: "Hello." }] },
};
export const STREAMS: Record<MessagesScenario, RecordedStream> = {
  reply: {
    chunks: [
      start,
      { type: "text_delta", index: 0, text: "Hel" },
      { type: "text_delta", index: 0, text: "lo." },
      done,
    ],
    expect: { model: "conformance-model" },
  },
  tool_use: {
    chunks: [
      start,
      { type: "tool_use", index: 0, id: "tu-1", name: "lookup", input: { word: "keel" } },
      { ...done, stopReason: "tool_use" },
    ],
  },
  failure: {
    chunks: [
      {
        type: "error",
        error: MessagesFailures.toWire(
          MessagesFailures.make("rate_limited", "slow down", { retryAfterMs: 2000 }),
        ),
      },
    ],
  },
  abort_mid_stream: {
    chunks: [start, { type: "text_delta", index: 0, text: "Hel" }],
    untilAbort: true,
  },
  abort_before: { chunks: [start, done] },
};

/** The recorded client as a messagesClientContract subject. */
export const recordedFactory: MessagesClientFactory = (scenario) => ({
  client: recordedMessagesClient([STREAMS[scenario]]),
  request: scenario === "tool_use" ? toolRequest : request,
  ...(scenario === "failure" ? { failure: "rate_limited" as const } : {}),
});

/** The fake factory as an mcpClientFactoryContract subject. */
export function mcpSubject(): McpClientFactorySubject {
  return {
    factory: fakeMcpClientFactory({
      tools: { tools: MCP_CONFORMANCE_TOOLS },
      down: { tools: [], failConnect: "connect_failed" },
    }),
    server: {
      name: "tools",
      spec: { transport: "stdio", command: "conformance-server", args: [], env: {} },
    },
    unreachable: {
      name: "down",
      spec: { transport: "http", url: "https://unreachable.example.com/mcp" },
    },
  };
}
