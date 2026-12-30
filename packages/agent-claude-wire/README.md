# @keel-kit/agent-claude-wire

## Purpose

Translate Claude stream-json frames into agent-contract events for CLI and SDK backends. The package has no transport or provider client.

## Install

```sh
pnpm add --save-exact @keel-kit/agent-claude-wire@<version>
```

Use the matching agent-contract, base, result and log peers and Zod 4.

## API

```ts
import { ClaudeFrameSchema, createClaudeFold, userMessage } from "@keel-kit/agent-claude-wire";

const fold = createClaudeFold({ ids, idleGatedTurns: false });
write(userMessage(content));
emit(fold.noteSend(clientId, content, meta));
const frame = ClaudeFrameSchema.safeParse(value);
if (frame.success) emit(fold.push(frame.data));
```

Use one fold per session. A prompt written before init waits for the handle. Streamed and complete assistant blocks share `message.id#index`. Short streaming fragments can wait until a word boundary or the final block for redaction. Preserve frame UUIDs when sending singleton assistant blocks without stream indices. Tool results join by tool use id. The fold subtracts the previous result cost from the cumulative total within a handle and treats a decreasing total as a reset. The first cost can include earlier spend on a resumed session. Idle gating holds the last result until idle. Call `answered(key, decision)` after writing an answer and `settle("interrupted")`, `settle("lost")` or `settle("exited")` when the turn cannot finish normally. `lost` says that the engine went away and its session can go on. A call without a result then ends `cancelled`, with `lost: true` unless its question ended without an answer. A result that ends at the app's own limit, `error_max_turns` or `error_max_budget_usd`, gives the reason `limit`. `hold` opens a message that waits for the running answer, `withdraw` gives it back, and a later `noteSend` starts it without a second prompt item. Without idle gating the process lives on after a result, so the questions and calls of subagents stay open then, and an answer to such a question starts a turn if none is open. The backend owns session exit.

`controlRequest` takes a request id, a subtype and its typed payload. `parseInitializeReply` extracts model, mode and effort tokens, the current mode and whether a listed model supports `auto`. Check settings with `findPolicyBypass` before launch. `requestFromCanUseTool` maps question ids to decimal indices and rates a permission with `classifyRisk(request)`:

| The request carries | Risk |
| --- | --- |
| no reason at all | `ordinary` |
| a known reason type | the tier in `KNOWN_REASON_TYPES` |
| a safety check the engine lets a classifier approve | at least `guarded` |
| an unknown reason type, or a reason text without a type | `decision` |
| a strict safety check, a person's or an organisation's matched ask rule, `requires_user_interaction`, or leaving plan mode | `decision` |

A strict safety check, such as writing a file whose name ends in a dot, carries `classifier_approvable: false`. The SDK drops that flag. The engine sets `suppress_always_allow_rule` there as well, so without the flag a safety check or a compound command with that field counts as strict. An ask rule from the source `flagSettings` comes from an adapter and does not raise the risk.

Pass the original request body as the fourth argument of `permissionResponse` to echo the tool use id and apply offered session grants. A mode as the fifth argument goes out with an allow, and the engine is in it before the next tool runs. The shared runtime uses that when the person approves a plan while a chosen mode still waits for the next turn, because the engine would otherwise return to the mode before the plan. Duplicate question text cannot be encoded as distinct answer keys.

`offeredModes({ unrestricted, autoMode })` lists the permission modes in display order, the strictest first: `plan`, `default`, `acceptEdits`, `auto` and, only with `unrestricted`, `bypassPermissions`. `safeStart(spec, unrestricted)` turns a start in `bypassPermissions` into one in `default` when the app did not allow it. The shared runtime follows the mode in every system frame, emits one `settings` event per change and calls the adapter's `restrict` when the engine reports a mode without checks that the app did not allow.

`specProblem(spec, caps, { settings, unrestricted })` says in one sentence why a spec cannot start, without a path or a secret. Both adapters share it, the session dispatcher, selector intersection, in-process schema checks and history reconstruction from this package. `transcriptFiles` looks for a session in the folder named after its `cwd` first and then in the other project folders, since the engine names a folder after the real path and shortens a long one. Listing by `cwd` reads only the folder of that name. `callIdIn(meta)` reads the id of the model's call from the `_meta` of an in-process tool's request, where the engine puts it under `claudecode/toolUseId`. The testing subpath supplies synthetic protocol examples.

## Seams

Supply an IdSource for turns and optionally a text redactor. Presentation text uses log/redact by default. Prompt data, tool payloads and native frames remain sensitive and must stay out of diagnostic logs.

## Testing

The synthetic fixtures check both turn modes with agent-contract's event invariants. The control map uses a curated subset of the 2.1.326 control snapshot. Request fields come from the wire builders and observed reply keys are optional. The public Claude Agent SDK 0.3.326 declarations supplement the control fields and describe the idle signal as a system frame with subtype `session_state_changed` and state `idle`. Its AskUserQuestionInput tuples specify 1–4 questions with 2–4 options each. The header description says 12 characters. The question, label and preview lengths in `ASK_LIMITS` are toolkit defaults. The declarations give no character maxima for them. The inbound mapper accepts out-of-bounds questions so a backend can still respond. Validate outgoing questions against `ASK_LIMITS` in the calling application. The CLI probe checks observed tool names at the backend pin. Runtime enforcement of question bounds remains unverified. At a pin change, update `contract.json`, run `node --conditions=keel-source packages/agent-claude-wire/test/generate.ts` at the workspace root, format the generated file and run the contract tests.

## Lessons

Only the native request preserves the exact input needed for an answer. In its default mode the engine names no reason for an ordinary question, so a missing reason is ordinary and an unknown one requires a decision. A retry or lost-write notice can arrive after the turn has already ended.
