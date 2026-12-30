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

An injected meter sees `turn.context.key` and settles each step before tools run. A step it refuses ends the turn `failed` with the reason `limit`, and so does a round of tools beyond `maxToolRounds`. The conversation stays valid, so once the app has raised the limit the next message goes on with it.

### Messages during an answer

A message sent during an answer settles `queued` and joins the answer before the next model step, or keeps it going when the last step has just ended. Its prompt item then closes `steered`. Until then a `withdraw` takes it back. It runs under the tools, the instructions and the context of the turn it joins. A message that brings `turn.tools` or `turn.systemPromptAppend` therefore never joins. It waits for a turn of its own, and so does everything sent after it.

An interrupt, a limit and a failure close every message that waits as `withdrawn`. None of them starts the next answer.

### When the host dies

The assistant's message is stored before its tools run, and each result right after its call. When the next message arrives, each call without a result gets one from the tool's `recover`, or `UNKNOWN_OUTCOME`. It is never run again. Every call of an in-process tool has a `callId`, which is the model's own ID for it. A tool that stores the `callId` together with its change can answer `recover`.

In the log the call is the item with the same ID. It ends `cancelled` with `lost: true`, and a result that `recover` finds follows as a second end of that item. The chat then shows the step as done or failed.

A stop is no different. What a tool did before the stop took hold is stored as its result. A call that the stop cut off while it ran is treated as lost, and one that had not started is reported as not run, with the exported text `NOT_RUN`.

## Testing

Run `describeConversationStoreConformance` from `./testing` against each new store. The same module exports the recorded backend conformance factory. Keep a single writer per handle. The memory store is for examples and tests.

## Lessons

A `ConversationStore` keeps rows in the order they were appended. User rows can follow each other: the results of one step, and the message after an answer that was cut off. The backend joins them for each request with the results first, so conversations stored by earlier versions go on as well. If an append fails, the backend reads the conversation again before the next message. Protect the store like the source conversation. A missing resume handle, and a mode, effort or model the backend does not have, exits with `spec_rejected` and a message that says so. A store that fails or a connected service that cannot be reached exits with `handshake_failed`, because the same start may work later. Only a fork copies the original into a fresh handle.
