# @keel-kit/agent-messages

## Purpose

Run a Messages conversation including tools, approvals, interactive questions and per-step metering. The backend has no persistent child process.

## Install

Install `@keel-kit/agent-messages` with its declared peers. Supply a MessagesClient, a ConversationStore and, for remote servers, an McpClientFactory. The example uses the shared recorded client.

## API

```js
import { createMessagesBackend } from "@keel-kit/agent-messages";
import { memoryConversationStore } from "@keel-kit/agent-messages/testing/conversation-store";
import { recordedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import { systemIds as ids, systemClock as clock } from "@keel-kit/base";
const client = recordedMessagesClient([{ chunks: [
  { type: "text_delta", index: 0, text: "Ready" },
  { type: "done", message: { role: "assistant", content: "Ready" }, usage: { outputTokens: 1 }, stopReason: "end_turn" }
] }]);
const backend = createMessagesBackend({ ids, client, store: memoryConversationStore(), models: ["fixture"], maxTokens: 40, maxToolRounds: 1, systemPrompt: "" });
const ready = Promise.withResolvers(), end = Promise.withResolvers();
const session = backend.start({ cwd: ".", tools: "inherit", mcp: { strict: {} }, env: "inherit", plugins: [], settingSources: [], writeFence: "none" }, { ids, clock, emit(e) {
  if (e.type === "session_ready") ready.resolve();
  if (e.type === "item_delta") console.log(e.text);
  if (e.type === "turn_ended") end.resolve();
} });
await ready.promise;
session.dispatch({ op: "send", clientId: ids.next(), content: [{ type: "text", text: "Status?" }] });
await end.promise;
await session.stop();
```

## Seams

Use `mcp.strict` to expose tools. Tool names are `mcp__<server>__<tool>` and at most 64 characters long. A longer one ends the start with `spec_rejected` and a message that names it. The session and turn selectors both apply. Every call of a listed tool, reading ones included, raises a permission request, and a call of any other tool is refused. The request offers `allow_once` and `deny`: an approval holds for one call, and a cancel would do what a deny does. Run the backend in a session manager, whose policy answers the requests. Because the host sees every call, its modes hold here:

```ts
import { createSessionManager, standardModes } from "@keel-kit/agent-sessions";

const manager = createSessionManager({ ...standardModes(), backend, ...options });
```

Without a manager, answer each `request_open` yourself through the respond command. Configure `ask: { tool, limits }` for a dedicated question tool. Answer via the shared respond command. A tool returns a string, any JSON value or a list of MCP content blocks, in the app and on a connected server alike. The model gets text and images of the types the API takes as they are, and any other JSON as its text. A block of another kind, such as audio, reaches it as its JSON without the binary data, and so does an image of a failed call.

An injected meter sees `turn.context.key` and settles each step before tools run.

## Testing

Run `describeConversationStoreConformance` from `./testing` against each new store. The same module exports the recorded backend conformance factory. Keep a single writer per handle. The memory store is for examples and tests.

## Lessons

Store the complete assistant message and its user tool results together, verbatim. Protect the store like the source conversation. A missing resume handle, and a mode, effort or model the backend does not have, exits with `spec_rejected` and a message that says so. A store that fails or a connected service that cannot be reached exits with `handshake_failed`, because the same start may work later. Only a fork copies the original into a fresh handle.
