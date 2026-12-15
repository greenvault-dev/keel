# @keel-kit/agent-claude-wire

## Purpose

Translate Claude stream-json frames into agent-contract events for CLI and SDK backends. The package has no transport or provider client.

## Install

```sh
pnpm add --save-exact @keel-kit/agent-claude-wire@<version>
```

Use the matching agent-contract, base and log peers and Zod 4.

## API

```ts
import { ClaudeFrameSchema, createClaudeFold, userMessage } from "@keel-kit/agent-claude-wire";

const fold = createClaudeFold({ ids, idleGatedTurns: false });
write(userMessage(content));
emit(fold.noteSend(clientId, content, meta));
const frame = ClaudeFrameSchema.safeParse(value);
if (frame.success) emit(fold.push(frame.data));
```

Use one fold per session. A prompt written before init waits for the handle. Streamed and complete assistant blocks share `message.id#index`. Tool results join by tool use id. Idle gating holds the last result until idle. Call `answered(key, decision)` after writing an answer and `settle("interrupted")` or `settle("exited")` when the turn cannot finish normally. The backend owns session exit.

`controlRequest` takes a request id, a subtype and its typed payload. `parseInitializeReply` extracts model, mode and effort tokens. Check settings with `findPolicyBypass` before launch. `requestFromCanUseTool` classifies risk and maps question ids to decimal indices. Pass the original request body as the fourth argument of `permissionResponse` to echo the tool use id and apply offered session grants. Duplicate question text cannot be encoded as distinct answer keys.

## Seams

Supply an IdSource for turns and optionally a text redactor. Presentation text uses log/redact by default. Prompt data, tool payloads and native frames remain sensitive and must stay out of diagnostic logs.

## Testing

The synthetic fixtures check both turn modes with agent-contract's event invariants. The control map uses a curated subset of the 2.1.326 control snapshot. Request fields come from the wire builders and observed reply keys are optional. The question bounds are provisional toolkit defaults. Neither those bounds nor full tool coverage have been verified against a running engine. At a pin change, update `contract.json`, run `node --conditions=keel-source packages/agent-claude-wire/test/generate.ts` at the workspace root, format the generated file and run the contract tests.

## Lessons

Only the native request preserves the exact input needed for an answer. Missing and unknown reasons require a decision. A retry or lost-write notice can arrive after the turn has already ended.
