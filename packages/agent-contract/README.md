# @keel-kit/agent-contract

## Purpose

The neutral agent-session vocabulary every backend and every screen shares: commands, item-keyed events, requests and decisions, start specs and capabilities, the stored event types, the transcript fold in `./transcript`, the model-call shapes in `./messages` and the dispatch wire in `./wire`. It owns the backend, model-client, tool-server-client and step-meter seams and their conformance kits. Every subpath is platform-neutral: no Node, no DOM, no timers.

## Install

```sh
pnpm add @keel-kit/agent-contract
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log`, `@keel-kit/event-log` and `zod`; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | What it holds |
|---|---|
| `@keel-kit/agent-contract` | Closed sets, data shapes and their schemas, the 13 event arms, the 5 commands, Settled and Outcome, StartSpec, Capabilities, the backend seam, `agentEventTypes`, `checkSpec`, `checkDecision`, `joinAnswer` |
| `@keel-kit/agent-contract/transcript` | `LoggedEvent`, `Transcript` and its parts, `emptyTranscript`, `applyEvents` |
| `@keel-kit/agent-contract/messages` | `MessagesClient`, `MessagesRequest`, `MessagesTool`, `MessagesToolChoice`, `MessagesChunk`, `isTerminalChunk`, `MessagesFailures`, `ModelStep`, `ModelStepMeter`, `StepMeterFailures`, `McpClientFactory`, `McpRemoteServerSpec`, `McpConnection`, `McpToolInfo`, `McpCallResult`, `McpFailures`, with schemas |
| `@keel-kit/agent-contract/wire` | `DispatchRequest`, `DispatchRequestSchema`, `SettledSchema` |
| `@keel-kit/agent-contract/testing` | The contracts of the four seams and their describe functions (`BackendRunOptions`), the subjects (`BackendFactory`, `BackendSubject`, `MessagesClientFactory`, `MessagesClientSubject`, `McpClientFactorySubject`, `ModelStepMeterSubject`), `checkEventInvariants`, `CONFORMANCE_ROLES`, `ConformanceRole`, `excuse`, `excusedRoles`, `CONFORMANCE_SERVER` and `CONFORMANCE_TOOL` (the in-process tool a backend's recorded scenarios call), `MESSAGES_SCENARIOS`, `MCP_CONFORMANCE_TOOLS`, `EchoInput`, `METER_REQUEST`, `ConformanceError` |
| `@keel-kit/agent-contract/testing/backend` | `createScriptedBackend`, `BackendScript`, `TurnScript`, `TurnStep`, `ROLE_SCRIPTS`, `ROLE_SPECS`, `ROLE_HISTORY`, `SCRIPTED_CAPABILITIES`, `SCRIPTED_RESUME_HANDLE`, `SCRIPTED_MINTED_HANDLE`, `scriptedBackendFactory` |
| `@keel-kit/agent-contract/testing/messages-client` | `recordedMessagesClient`, `RecordedStream` |
| `@keel-kit/agent-contract/testing/mcp-client-factory` | `fakeMcpClientFactory`, `FakeMcpServer` |
| `@keel-kit/agent-contract/testing/model-step-meter` | `fakeModelStepMeter` |
| `@keel-kit/agent-contract/testing/snapshot` | `ContractSnapshot`, `ContractSnapshotSchema`, `SnapshotDiff`, `diffSnapshot`, `isEmptyDiff`, `formatDiff`, `formatSnapshot` |

### Closed sets

Each is an `as const` tuple with its union type and a `<Type>Schema`: `ITEM_KINDS`, `TOOL_FAMILIES`, `TOOL_STATUSES` (with `TERMINAL_TOOL_STATUSES` and `isTerminalToolStatus`), `REQUEST_KINDS`, `OFFERED`, `RISKS`, `DELIVERIES`, `NOTICE_KINDS`, `DELTA_CHANNELS`, `TURN_OUTCOMES`, `EXIT_REASONS`, `REFUSALS`, `PHASES`, `ISOLATION`, `DECIDED_BY`, `CLOSE_HOWS`, `COMMAND_OPS`, `DECISION_KINDS`, `ALLOW_SCOPES`, `IMAGE_MEDIA_TYPES`, `MID_TURN_SENDS`, `MCP_TRANSPORTS`, `LIMITS`, `TURN_INPUT_FIELDS`.

### Discriminators

Events on `type`, commands on `op`, decisions on `kind`, Settled on `status`, McpServerSpec on `transport`, Part on `type`.

### Events

```ts
session_ready{handle, settings, offers?}   settings{settings, pending?}   turn_started{turnId, clientIds}
item_open{itemId, kind, turnId?, parentId?, clientId?, content?, meta?, delivery?, tool?, text?}
item_delta{itemId, channel, text}   item_final{itemId, text?, tool?, output?, status?, delivery?}
item_enrich{itemId, data}   tool_update{itemId, status, output?}   request_open{request}
request_closed{requestKey, how, decision?, by?}   notice{notice}
turn_ended{turnId, outcome, error?, usage?, costUsd?}   session_exited{reason, resumable, message?}
```

The first `item_open` fixes an item's position, deltas append to it, `item_final` carries the complete content, and `item_enrich` never replaces content. The prompt item's `item_open` carries the send's `clientId`, `content` and `meta` verbatim. `AGENT_EVENT_SCHEMAS` maps each arm name to its schema; `agentEventTypes` registers them under the bare prefix at version 1.

### Commands and outcomes

```ts
type AgentCommand = send{clientId, content: Part[], meta?, turn?: TurnInput} | interrupt | withdraw{clientId}
  | respond{requestKey, decision} | configure{settings};
type Settled<T = Json> = ok{delivery?, data?: T} | refused{reason: Refusal, message?} | error{message};
type Outcome = Settled | { status: "pending"; settled: Promise<Settled> };  // never rejects; within settleBoundMs
```

### Checks

- `checkSpec(spec, caps): readonly string[]` returns every problem at once: a restrictive isolation value the backend has not proven, an MCP transport or a limit it does not take, a minted handle or fork it cannot do, and schema problems of a malformed spec.
- `checkDecision(req, d): Result<Decision, DecisionFailure>` holds a decision to what the request offered (`not_offered`, `unknown_option`, `other_not_allowed`, `wrong_kind`). An answer covers every question, uses only option labels, takes own words only with `allowOther`, and gives a single-select question exactly one label or own words. A question request without questions, or with repeated question ids, takes no answer; `AgentRequestSchema` refuses such a request, and a form request without a schema.
- Records keyed by identifiers (strict MCP servers, environment variables, headers, answers) refuse a `__proto__` key instead of dropping it, so the parsed copy never disagrees with the caller's object; a question id may not be `__proto__` either.
- `joinAnswer(selected, other?)` gives `"A, B, own words"`.

### Model steps (`./messages`)

```ts
interface MessagesRequest { model; system?; messages: Json[]; tools?: { name; description; inputSchema }[];
  toolChoice?: auto | any | tool{name} | none; maxTokens }       // messages are the provider's params, verbatim
type MessagesChunk = message_start{model, id?} | text_delta{index, text} | tool_use{index, id, name, input}
  | done{stopReason, usage: Usage, message: Json} | error{error: MessagesWireFailure};
interface MessagesClient { stream(req, signal): AsyncIterable<MessagesChunk> }
const MessagesFailures: rate_limited{retryAfterMs?} | overloaded{retryAfterMs?} | auth | invalid{status} | network | aborted;
interface ModelStepMeter { beforeRequest(step: { turnId; step; context?; request }): Promise<Result<{ ticket }, StepMeterFailure>>;
  afterResponse(ticket, usage?): Promise<void> }
interface McpClientFactory { connect(name, spec: stdio | http, signal): Promise<Result<McpConnection, McpFailure>> }
interface McpConnection { listTools(signal); callTool(name, input, signal): Promise<Result<{ content; isError }, McpFailure>>; close() }
// close is idempotent; when it resolves every call in flight has settled closed (or aborted)
const McpFailures: connect_failed | protocol | aborted | closed | timeout;
```

The terminal rule: `stream` never throws, neither when called nor while iterated, and ends after exactly one `done` or `error` chunk with nothing after it. An error chunk carries the wire form of the failure, which has no cause. An abort ends the stream with `aborted`. The step meter is awaited before each step and charged before any tool of the step runs; absent usage means the cost is unknown. The app's session key reaches the meter through the turn's context. Nothing in this subpath rejects.

### Transcript

`applyEvents(t, rows)` folds feed rows into a new `Transcript`, never changing `t`. It reads each body through `agentEventTypes.parseStoredBody`, so rows of other prefixes, tombstones, malformed bodies and unreadable versions are skipped while `head` still advances; a row at or below `head` is a no-op. Start from `emptyTranscript()`, also after a feed reset. A running tool item takes each `tool_update`'s output so far; a terminal status and its output hold. A prompt opened after the turn that consumed it started belongs to that turn, as when it opens first. Items, requests and turns are maps keyed by native id; `order` lists items, requests, notices and turn ends in log order; `phase` is derived (dormant, idle, working, needs_input, failed).

## Seams

- **AgentBackend** (`backend`), **MessagesClient** (`messages-client`), **McpClientFactory** (`mcp-client-factory`) and **ModelStepMeter** (`model-step-meter`), each with its contract and fake under `./testing`.
- `BackendDeps.emit`, Clock, IdSource and Logger are passed in.

### Backend conformance

`describeBackendConformance(make, api, { capabilities? })` runs `backendContract`, whose subject is a `BackendFactory`: for each role it returns `{ backend, spec, clock }`, where `clock` is base's fake clock. Every wait moves that clock, never real time. The contract drives the 20 roles in `CONFORMANCE_ROLES`, then six rules that hold everywhere: every spec checkSpec refuses exits spec_rejected (a malformed spec, a fork without resume, a handle beside resume without fork, a limit, transport, minted handle or fork the backend does not announce), what is not announced is refused (a per-turn field outside perTurn unsupported, a mid-turn send under midTurnSend none busy), capabilities are well formed and stable, hostile values are refused rejected or unsupported without reaching the engine, undeclared commands are refused unsupported, and `stop()` resolves after exactly one `session_exited`. Every dispatch must return an Outcome without throwing, and a pending one must settle within `settleBoundMs`. Every role ends with `checkEventInvariants` and a checked stop.

A role is excused only by a capability (`excuse(role, caps)`): permission_allow and permission_deny by requestKinds without permission, question and answer_validation by requestKinds without question, send_mid_turn by midTurnSend none, crash_mid_turn by persistentProcess false (no engine process to crash), mint_handle, fork and history by their flags, configure by commands without configure, inproc_tool by mcpTransports without inproc, per_turn_input by an empty perTurn, isolation_rejected by isolation that proves every field. An excuse skips only the role's play of the capability; the refusals owed for a missing capability are general cases, which nothing excuses. Passed `capabilities`, the run reports excused roles as skipped; without them, an excused role passes after starting what still applies.

isolation_rejected starts one spec per unproven field, restrictive in that field only, and each must exit spec_rejected. auth_required takes either exit: before session_ready, or on the first send when the backend learns of the failure only from the engine's first answer; no turn may produce output. configure needs session_ready to offer a value that differs from the current settings.

The contract serves its own in-process tool as server `conformance`, tool `echo`, in inproc_tool and per_turn_input; a backend's recorded scenario for those roles calls it. In per_turn_input, when in-process tools work (inproc and mcp isolation), the script calls the tool in three turns: with context per turn, the tool sees the first turn's context and none in the second; with tools per turn, a third turn whose tool choice leaves the server out must not run the tool (an item for it ends denied). systemPromptAppend has no channel the contract can see, and a backend without in-process tools shows its per-turn effects in its recorded fixtures.

`createScriptedBackend({ capabilities, scripts, history? })` plays one `BackendScript` per start: an optional exit before ready, then one `TurnScript` per turn, made of text, reasoning, tool (optionally asking permission), question, form, in-process call, notice, wait, crash and fail steps, with notices after `turn_ended`. It applies checkSpec, checkDecision, midTurnSend, liveSettings and perTurn itself. A queued send leaves the queue one per turn, in order, with its own TurnInput, and the session stays busy until it has, so a send made as a turn ends queues behind it. An interrupt ends a running in-process tool without waiting for it. `ROLE_SCRIPTS` and `ROLE_SPECS` hold the script and spec of every role, and `scriptedBackendFactory()` makes them a subject; app goldens are recorded from the same scripts.

### Other kits

- `messagesClientContract` asks the subject for five scenarios (`reply`, `tool_use`, `failure`, `abort_mid_stream`, `abort_before`) and checks the terminal rule, usage on `done`, tool uses naming offered tools, the failure kind and the abort mapping. The abort mid stream lands while the next chunk is awaited. `recordedMessagesClient(fixtures)` replays one fixture per call, checks each fixture at creation, answers `aborted` first when the signal is already aborted, and `invalid` once the fixtures run out or the model differs.
- `mcpClientFactoryContract` connects to a server that serves `MCP_CONFORMANCE_TOOLS` (echo, fail, wait), and checks list and call round trips, isError passing through as a value, an unknown tool, abort of a call and of a connect, calls in flight settled by close, idempotent close, and a connect failure returned as an McpFailures kind. `fakeMcpClientFactory(servers)` serves InprocTools by server name.
- `modelStepMeterContract` checks distinct tickets per step, charges with and without usage, repeated and unknown charges that book nothing (observed through the subject's optional `spent()`), and a refusal after the subject's `exhaust()`. `fakeModelStepMeter()` records steps and charges and refuses on `refuse()`.
- `./testing/snapshot`: `diffSnapshot(committed, live)` lists additions, removals and changes sorted by section and key, comparing values as JSON; `formatDiff` prints them as stable lines (empty when equal); `formatSnapshot` writes the stable file text. Values are JSON, kept verbatim through `ContractSnapshotSchema` and the text form, a `__proto__` key included.

## Testing

Golden fold tests cover idempotent opens, a final superseding deltas, enrich never replacing content, a terminal tool status never regressing, a notice after `turn_ended`, seq gaps, foreign prefixed types and tombstones, live deltas against a collapsed extend entry, rows from older registry versions, hostile rows and the derived phases. Exhaustiveness fixtures hold a `satisfies Record<…>` table for every closed set and an exhaustive switch over the event arms. Table tests cover every `checkDecision` rejection and every `checkSpec` rule. The conformance test runs all four contracts against the package's own fakes, the scripted backend under four capability profiles (full, steer, minimal, sealed), each both with `capabilities` (excused roles skipped) and without (excused roles at run time). A mutation test has at least one mutant per case of every contract; backend mutants run under the profile that reaches the branch they break (an unsupported per-turn field, a send under midTurnSend none, a handle without mintHandle, a single unenforced isolation field), and each must fail with a contract failure naming the broken promise, so no case passes by accident. Scripted-backend tests cover the queue drain when a send arrives as a turn ends, per-send TurnInput, and an interrupt over an in-process tool that ignores its signal. Invariant, snapshot and messages tests are table tests.

## Lessons

- One event vocabulary from agent to screen: the log stores events untranslated and the fold reads them.
- Content is keyed by the backend's own item id, never by position, so a repeated open or a late delta lands on the right item.
- A collapsed extend entry carries the whole text at its latest seq, while live deltas carry only the unseen part. Folding from an empty transcript after every reset makes both give the same text.
- Isolation is an explicit choice per field; a restrictive value counts only once a probe has proven it, and `checkSpec` refuses the rest.
- Every exported schema is annotated with its hand-written type (isolatedDeclarations); internal unannotated objects feed the discriminated unions.
- zod's record schema drops a `__proto__` key without a word, so a validated copy and the caller's object disagree. Identifier records refuse the key instead, the snapshot keeps it verbatim, and the fold keeps items in Maps, so hostile ids cannot reach a prototype.
- A conformance case waits by moving the fake clock in steps, so a missing event fails within the bound of fake time and the suite never sleeps.
- One id source per subject: two sessions of one case never mint the same handle by accident, which would let a resume pass without resuming.
- Measured: folding 25,001 rows (500 turns, 2,000 items) in one call takes about 27 ms, and one single-row call on that transcript about 0.14 ms, on a laptop-class machine.
