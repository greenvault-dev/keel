// A whole chat in one page, without a server. The README of chat-ui explains it part by part.
import { agentEventTypes } from "@keel-kit/agent-contract";
import type { MessagesClient } from "@keel-kit/agent-contract/messages";
import { createMessagesBackend } from "@keel-kit/agent-messages";
import { memoryConversationStore } from "@keel-kit/agent-messages/testing/conversation-store";
import { createSessionManager, standardModes } from "@keel-kit/agent-sessions";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { memorySessionStore } from "@keel-kit/agent-sessions/testing/session-store";
import { systemClock as clock, systemIds as ids, systemRandom as random } from "@keel-kit/base";
import { askProductFold, type ChatStore, createChatStore } from "@keel-kit/chat-state";
import { composeVersionOf, createEventLog, createSink } from "@keel-kit/event-log";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { createLogFeed } from "@keel-kit/log-stream/client";
import { memoryTransport } from "@keel-kit/log-stream/testing/transport";
import { ok } from "@keel-kit/result";
import { noteFold, noteTool, noteTypes } from "./note-tool.tsx";

const page = { limit: 200, maxBytes: 1_000_000 };

export function openChat(client: MessagesClient, key = "chat"): ChatStore {
  // Everything that happens in the chat, in order.
  const records = memoryLogStore({
    clock,
    versionOf: composeVersionOf(agentEventTypes, noteTypes),
  });
  const log = createEventLog({
    reader: records,
    writer: records,
    clock,
    maxQueued: 256,
    readPage: page,
  });
  const started = log.start();

  // What answers. It writes to the log.
  const manager = createSessionManager({
    backend: createMessagesBackend({
      client,
      store: memoryConversationStore(),
      ids,
      models: ["model"],
      maxTokens: 1000,
      maxToolRounds: 4,
      systemPrompt: "",
    }),
    ...standardModes(),
    store: memorySessionStore(),
    sinkFor: (scope) => createSink(log, scope, { route: agentLogRoute() }),
    specFor: (scope) => ({
      cwd: "/",
      tools: "inherit",
      // Your own tools.
      mcp: {
        strict: {
          notes: {
            transport: "inproc",
            tools: [noteTool((body) => log.write(scope, [{ op: "append", body }]))],
          },
        },
      },
      settingSources: [],
      plugins: [],
      writeFence: "none",
      env: "inherit",
    }),
    clock,
    ids,
    random,
    requestTimeoutMs: {},
    idleStopMs: 300_000,
    readyTimeoutMs: 15_000,
    maxQueued: 4,
    restart: { baseMs: 500, maxMs: 5000, jitter: "full", maxAttempts: 3 },
    coalesce: { windowMs: 30, maxBytes: 4096 },
  });

  // What the page shows. It reads the log and sends commands.
  return createChatStore({
    key,
    feed: createLogFeed({
      scope: key,
      from: null,
      transport: memoryTransport(log, {
        maxReplay: 10_000,
        replayPage: page,
        keepAliveMs: 15_000,
        writeTimeoutMs: 5000,
        clock,
        authorize: async () => ok(),
      }),
      backoff: { baseMs: 500, maxMs: 5000, jitter: "full" },
      clock,
      random,
    }),
    transport: {
      async dispatch({ key: to, command }) {
        await started;
        return ok(await manager.dispatch(to, command));
      },
    },
    // What becomes a row besides messages and steps. The first one is for questions of the assistant.
    rows: { products: [askProductFold, noteFold] },
    meta: () => ({}),
    clock,
    ids,
  });
}
