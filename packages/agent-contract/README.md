# @keel-kit/agent-contract

## Purpose

The neutral agent-session vocabulary every backend and every screen shares: commands, item-keyed events, requests and decisions, start specs and capabilities, the stored event types, the transcript fold in `./transcript`, the model-call shapes in `./messages` and the dispatch wire in `./wire`. It owns the backend, model-client, tool-server-client and step-meter seams and their conformance kits. Every subpath is platform-neutral: no Node, no DOM, no timers.

## Install

```sh
pnpm add --save-exact @keel-kit/agent-contract@<version>
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log`, `@keel-kit/event-log` and `zod`; `@keel-kit/contract-kit` for `./testing` only.

Pin the exact version in applications, a prerelease included: a range does not match prerelease versions, and a bare `pnpm add` takes the latest stable release.

## API

| Entry | What it holds |
|---|---|
| `@keel-kit/agent-contract` | Closed sets, data shapes and their schemas, the 13 event arms, the 5 commands, Settled and Outcome, StartSpec, Capabilities and `MINIMAL_CAPABILITIES`, the backend seam, `agentEventTypes`, `addUsage`, `checkSpec`, `checkDecision`, `joinAnswer`, `toolContent` and `blockText` with `ToolContentBlock`, `lostCallResult` and `UNKNOWN_OUTCOME`, `callsTool`, `stepsTool`, `isStepsCall` and `STEPS_TOOL` with `Step` |
| `@keel-kit/agent-contract/transcript` | `LoggedEvent`, `Transcript` and its parts, `emptyTranscript`, `applyEvents`, `endingOf`, `stepsOf`, `neverRan` with `ItemRequest` |
| `@keel-kit/agent-contract/messages` | `MessagesClient`, `MessagesRequest`, `messageContent`, `MessageContentBlock`, `MessagesTool`, `MessagesToolChoice`, `MessagesChunk`, `isTerminalChunk`, `MessagesFailures`, `MessagesWireFailure`, `ModelStep`, `ModelStepMeter`, `StepMeterFailures`, `McpClientFactory`, `McpRemoteServerSpec`, `McpConnection`, `McpToolInfo`, `McpCallResult`, `McpFailures`, with schemas |
| `@keel-kit/agent-contract/wire` | `DispatchRequest`, `DispatchRequestSchema`, `SettledSchema` |
| `@keel-kit/agent-contract/testing` | The contracts of the four seams and their describe functions (`BackendRunOptions`), the subjects (`BackendFactory`, `BackendSubject`, `MessagesClientFactory`, `MessagesClientSubject`, `McpClientFactorySubject`, `ModelStepMeterSubject`), `checkEventInvariants`, `CONFORMANCE_ROLES`, `ConformanceRole`, `excuse`, `excusedRoles`, `CONFORMANCE_SERVER` and `CONFORMANCE_TOOL` (the in-process tool a backend's recorded scenarios call), `MESSAGES_SCENARIOS`, `MCP_CONFORMANCE_TOOLS`, `EchoInput`, `METER_REQUEST`, `ConformanceError` |
| `@keel-kit/agent-contract/testing/backend` | `createScriptedBackend`, `BackendScript`, `TurnScript`, `TurnStep`, `ROLE_SCRIPTS`, `ROLE_SPECS`, `ROLE_HISTORY`, `SCRIPTED_CAPABILITIES`, `SCRIPTED_RESUME_HANDLE`, `SCRIPTED_MINTED_HANDLE`, `scriptedBackendFactory` |
| `@keel-kit/agent-contract/testing/messages-client` | `recordedMessagesClient`, `RecordedStream`, and `scriptedMessagesClient` with `ScriptedTurn` and `ScriptedStep`, a model that answers from your own function for a demo or an example |
| `@keel-kit/agent-contract/testing/mcp-client-factory` | `fakeMcpClientFactory`, `FakeMcpServer` |
| `@keel-kit/agent-contract/testing/model-step-meter` | `fakeModelStepMeter` |
| `@keel-kit/agent-contract/testing/snapshot` | `ContractSnapshot`, `ContractSnapshotSchema`, `SnapshotDiff`, `diffSnapshot`, `isEmptyDiff`, `formatDiff`, `formatSnapshot` |

Use `messageContent(parts)` for a user message with text and inline images. Combine usage with `addUsage(total, step)` to sum reported counts and retain the latest reported context size.

### Closed sets

Each is an `as const` tuple with its union type and a `<Type>Schema`: `ITEM_KINDS`, `TOOL_FAMILIES`, `TOOL_STATUSES` (with `TERMINAL_TOOL_STATUSES` and `isTerminalToolStatus`), `REQUEST_KINDS`, `OFFERED`, `RISKS`, `DELIVERIES`, `NOTICE_KINDS`, `DELTA_CHANNELS`, `TURN_OUTCOMES`, `TURN_END_REASONS`, `ENDINGS`, `STEP_STATUSES`, `EXIT_REASONS`, `REFUSALS`, `PHASES`, `ISOLATION`, `DECIDED_BY`, `CLOSE_HOWS`, `COMMAND_OPS`, `DECISION_KINDS`, `ALLOW_SCOPES`, `IMAGE_MEDIA_TYPES`, `MID_TURN_SENDS`, `MCP_TRANSPORTS`, `LIMITS`, `TURN_INPUT_FIELDS`.

### Discriminators

Events on `type`, commands on `op`, decisions on `kind`, Settled on `status`, McpServerSpec on `transport`, Part on `type`.

### Events

```ts
session_ready{handle, settings, offers?}   settings{settings, pending?}   turn_started{turnId, clientIds}
item_open{itemId, kind, turnId?, parentId?, clientId?, content?, meta?, delivery?, tool?, text?}
item_delta{itemId, channel, text}   item_final{itemId, text?, tool?, output?, status?, delivery?, lost?}
item_enrich{itemId, data}   tool_update{itemId, status, output?}   request_open{request, by?: "policy"}
request_closed{requestKey, how, decision?, by?}   notice{notice}
turn_ended{turnId, outcome, reason?, error?, usage?, costUsd?}   session_exited{reason, resumable, message?}
```

`session_ready` repeats within a session only when the handle changes; the fold reads the same handle again as a new session of it (see Transcript). The first `item_open` fixes an item's position, deltas append to it, `item_final` carries the complete content, and `item_enrich` never replaces content. A `request_open` with `by: "policy"` was answered by the host's policy before it opened, so no person is asked; the session manager sets it, a backend never does. The prompt item's `item_open` carries the send's `clientId`, `content` and `meta` verbatim, and its `delivery` defaults to `delivered`; the fold reads a delivered or queued prompt as `started` once a `turn_started` names its clientId. A `session_exited` may leave a turn, requests and tools open; the fold ends them (see Transcript). `AGENT_EVENT_SCHEMAS` maps each arm name to its schema; `agentEventTypes` registers them under the bare prefix at version 1.

### Commands and outcomes

```ts
type AgentCommand = send{clientId, content: Part[], meta?, turn?: TurnInput} | interrupt | withdraw{clientId}
  | respond{requestKey, decision} | configure{settings};
type Settled<T = Json> = ok{delivery?, data?: T} | refused{reason: Refusal, message?} | error{message};
type Outcome = Settled | { status: "pending"; settled: Promise<Settled> };  // never rejects; within settleBoundMs
```

### Checks

- `checkSpec(spec, caps): readonly string[]` returns every problem at once: a restrictive isolation value the backend has not proven, an MCP transport or a limit it does not take, a minted handle or fork it cannot do, and schema problems of a malformed spec. An in-process tool's name may only have letters, digits, `_` and `-`, because engines change or refuse any other; the problem names the tool.
- `InprocTool.title` is what a person reads for a tool, such as "Send order". The model reads `description`. `ToolCall.title` carries it to a screen. A backend leaves it out, and agent-sessions fills it in from the app's own tool.
- An `InprocTool` gets the `context` of the turn, a `signal` that ends with it, and `turnId` and `promptId`: the turn that runs it and the item of the message that the turn answers. A tool that stores something can keep both, so that a person finds the request behind it later. A backend leaves out what it does not know. The Messages backend gives both and the Agent SDK backend the turn. The others give neither, because an engine can call a tool outside of any turn.
- `InprocToolContext.callId` names one call and stays the same when the call is looked at again, also after the host died. It is there on a backend that announces `callIds`, which the Messages backend and both Claude backends do. On the Claude backends it has not been confirmed in a live run. See [A call whose result was lost](#a-call-whose-result-was-lost).
- `callsTool(call, name, server?)` says whether a call is one of the app's own tool, because an engine names it plainly beside its server or as `mcp__<server>__<name>`.
- `toolContent(content)` reads what an in-process tool returned as content blocks. A tool may return a string, any JSON value or a list of MCP content blocks such as `[{ type: "text", text }]`; a string or other JSON becomes one text block. Each block of a list counts by itself: one that is not valid becomes a text without its binary data, and base64 out of a data URL, with line breaks or without padding is put right. `blockText(block)` is that text, for a backend whose model cannot take a block. A backend or server that runs `InprocTool`s uses this function, so that one tool works on every backend.
- `checkDecision(req, d): Result<Decision, DecisionFailure>` holds a decision to what the request offered (`not_offered`, `unknown_option`, `other_not_allowed`, `wrong_kind`). An answer covers every question, uses only option labels, takes own words only with `allowOther`, and gives a single-select question exactly one label or own words. A question request without questions, with repeated question ids, or with a question that has neither options nor `allowOther`, takes no answer; `AgentRequestSchema` refuses such a request, and a form request without a schema.
- Records keyed by identifiers (strict MCP servers, environment variables, headers, answers) refuse a `__proto__` key instead of dropping it, so the parsed copy never disagrees with the caller's object; a question id may not be `__proto__` either. A send's `meta`, a turn's `context` and `item_enrich` data refuse a `__proto__` key at any depth. Other JSON values (tool input and output, `native`, a submit's content) go through zod's JSON schema, which drops a nested `__proto__` key.
- `AgentCommandSchema` (and `DispatchRequestSchema`) refuse a send without content parts; image data must be padded standard base64. A clientId is a name event-log can keep as a key: at most `MAX_NAME_BYTES` (1,024) bytes in UTF-8, so an app may key log entries by it.
- Text the event log cannot store is refused where it enters: `AgentCommandSchema`, `SendCommandSchema` and `AgentEventBodySchema` reject any string or property name holding U+0000 or a lone surrogate (event-log's `isStorableText` rule), naming its path, with such a character in a property name written as an escape (`meta.\ud800`), so the refusal can itself be logged or shown. A send of pasted binary output is refused `rejected` instead of running a turn whose prompt item could never be written. Engine output can carry such characters too (a shell tool reading a binary file), so a backend replaces them, for example with U+FFFD, before it emits; `checkEventInvariants` reports a body that still holds one.
- An optional field set to undefined counts as absent in `StartSpecSchema`, `checkSpec`, `AgentCommandSchema`, `SendCommandSchema` and `DispatchRequestSchema`, as it would after JSON, so `{ ...base, resume: savedHandle }` with nothing saved starts a fresh session under any TypeScript setting; the parsed copy leaves the field out. An event body is checked in the form it is stored in: `AgentEventBodySchema` refuses an optional field set to undefined, so leave the field out.
- `joinAnswer(selected, other?)` gives `"A, B, own words"`, for display: a label or own words holding `", "` cannot be split back out of it.

### A call whose result was lost

If the host dies while a tool runs, the change may have landed although nobody noted the result. Keel never runs such a call again by itself. A backend that announces `recoversCalls` asks the tool instead, before the next answer:

```ts
const saveNote: InprocTool = {
  name: "save_note",
  description: "Saves a note",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  async run(input, { callId }) {
    const id = await notes.insert(input, { callId }); // the change and its callId in one write
    return { content: { id } };
  },
  async recover({ callId }) {
    const id = await notes.findByCall(callId);
    return id === undefined ? undefined : { content: { id } };
  },
};
```

`recover` only looks and must never carry out the call. Without an answer the assistant reads `UNKNOWN_OUTCOME` and can check before it tries again. A backend makes that result with `lostCallResult(tool, ctx)`, which also covers a tool that is gone or fails. Write the callId together with the change, because a separate write can be lost by itself. An engine that keeps its own conversation decides alone what it makes of a lost call, so there `recover` is not asked.

The chat learns the same. A tool item whose call may have run and has no result ends `cancelled` with `lost: true`, which means that nobody knows whether it took effect. Show it as interrupted, not as cancelled. When the recorded result is found later, also in a later session, the backend writes a second `item_final` with `lost: true`, the status `completed` or `failed` and the output, and the transcript shows the item as what it was. A call that never began ends `cancelled` alone. `neverRan(requests, itemId)` in `./transcript` tells this from the requests: one about the call has no answer, or the answer was no.

### The steps of a longer job

Serve `stepsTool()` beside your own tools and the assistant writes down the steps of a longer job, each with a title and `todo`, `now` or `done`. Every call holds the whole list. The tool is of family `read`, so every mode of the host allows it. `stepsOf(transcript)` returns the current list from the stored input of the latest call, or undefined.

- An empty or malformed list is no list. A call whose input is still arriving does not count yet, and lists of subagents never do.
- The list belongs to the job and not to one answer. It stays through a stop, a question and a new turn until the assistant writes another. A list whose steps are all done ends when the next turn starts.
- `isStepsCall(item.tool)` recognises the calls on every backend, so that a chat can leave out their rows.

### Model steps (`./messages`)

```ts
interface MessagesRequest { model; system?; messages: Json[]; tools?: { name; description; inputSchema }[];
  toolChoice?: auto | any | tool{name} | none; maxTokens }       // messages are the provider's params, verbatim
type MessagesChunk = message_start{model, id?} | text_delta{index, text} | tool_use{index, id, name, input}
  | done{stopReason, usage: Usage, message: Json} | error{error: MessagesWireFailure};
interface MessagesClient { stream(req, signal): AsyncIterable<MessagesChunk> }
const MessagesFailures: rate_limited{retryAfterMs?} | overloaded{retryAfterMs?} | auth | invalid{status} | network | aborted;
  // MessagesFailures.make(kind, message, data?, cause?): the message second, the payload third,
  // e.g. MessagesFailures.make("rate_limited", "slow down", { retryAfterMs: 2000 })
interface ModelStepMeter { beforeRequest(step: { turnId; step; context?; request }): Promise<Result<{ ticket }, StepMeterFailure>>;
  afterResponse(ticket, usage?): Promise<void> }
interface McpClientFactory { connect(name, spec: stdio | http, signal): Promise<Result<McpConnection, McpFailure>> }
interface McpConnection { listTools(signal); callTool(name, input, signal): Promise<Result<{ content; isError }, McpFailure>>; close() }
// close is idempotent; when it resolves every call in flight has settled closed (or aborted)
const McpFailures: connect_failed | protocol | aborted | closed | timeout;
```

A fake client or a test builds an error chunk from a failure:

```ts
const chunk: MessagesChunk = {
  type: "error",
  error: MessagesFailures.toWire(MessagesFailures.make("rate_limited", "slow down", { retryAfterMs: 2000 })),
};  // error: { kind: "rate_limited", message: "slow down", retryAfterMs: 2000 }
```

The terminal rule: `stream` never throws, neither when called nor while iterated, and ends after exactly one `done` or `error` chunk with nothing after it. An error chunk carries the wire form of the failure, which has no cause. An abort ends the stream with `aborted`. The step meter is awaited before each step and charged before any tool of the step runs; absent usage means the cost is unknown. A refusal of the meter ends the turn `failed` with the reason `limit`. The app's session key reaches the meter through the turn's context. Nothing in this subpath rejects.

### Transcript

`applyEvents(t, rows)` folds feed rows into a new `Transcript`, never changing `t`. It reads each body through `agentEventTypes.parseStoredBody`, so rows of other prefixes, tombstones, malformed bodies and unreadable versions are skipped while `head` still advances; a row at or below `head` is a no-op, and a call with no row above `head` returns `t` itself, so a screen can skip a render on reference equality. Start from `emptyTranscript()`, also after a feed reset. A running tool item takes each `tool_update`'s output so far; a terminal status and its output hold. A prompt opened after the turn that consumed it started belongs to that turn, as when it opens first. Items, requests and turns are maps keyed by native id; `order` lists items, requests, notices and turn ends in log order; `phase` is derived (dormant, idle, working, needs_input, failed). A request that the policy had answered is `unasked` and never makes the phase `needs_input`. A request opened during a turn and still open when that turn ends closes `expired` with it: nothing can answer it once the turn is over. A request marked `subagent` belongs to no turn. Its agent goes on when the answer has ended, so it stays open until it is closed or the session exits.

`order` puts a prompt where it was sent, so a prompt queued during a turn sits among that turn's output while its `turnId` names the later turn. A screen groups entries by turn (a prompt by its `turnId`) or shows a prompt whose `delivery` is still `queued` below the running turn until its turn starts.

A `session_exited` ends what its session left open, since no later session can answer it, a resumed one included: each open request closes `expired`, the open turn ends `interrupted` after a stop or an idle stop and `failed` otherwise (with the exit message as its `error`, and a turn end in `order`), and each tool item without a terminal status ends `cancelled`, `lost` unless it never ran. What the backend closed itself before exiting holds. Text items keep the text they had.

When the app process dies (a deploy, an out-of-memory kill) no `session_exited` is written. A later `session_ready` that repeats the handle the transcript holds is a new session of that handle, so the fold ends what the old one left open in the same way, the turn `failed` without an error. A start that comes back under another handle (a fork, or a new session in place of one its engine never wrote down) looks like a handle change, which leaves the old turn open; an app that restarts writes a `session_exited` (`reason: "crashed"`, `resumable: true`) for each session whose transcript is not `dormant` or `failed` before it starts the new one, which covers both cases and gives the turn an error to show.

`endingOf(transcript)` says how the last answer ended when it did not complete, and undefined while one is open:

| Ending | When |
|---|---|
| `stopped` | a person stopped it, or the app stopped its session |
| `interrupted` | the host or the engine went away in the middle: a resumable crash, or the same handle again without an exit |
| `limit` | a limit the app set let it go no further |
| `failed` | anything else; the turn's `error` may say more |

It reads the turn's outcome and its `reason`, which a backend sets to `limit` or `lost`. A log written without reasons reads the same way, with one inference: a turn that failed without an error right before a resumable crash ended through that crash. An app that shuts down on purpose while an answer runs can write the turn's end with the reason `lost`, or that answer reads as `stopped`.

## Seams

- **AgentBackend** (`backend`), **MessagesClient** (`messages-client`), **McpClientFactory** (`mcp-client-factory`) and **ModelStepMeter** (`model-step-meter`), each with its contract and fake under `./testing`.
- `BackendDeps.emit`, Clock, IdSource and Logger are passed in.

`emit` is synchronous and in order; a log write is asynchronous and can fail. Check each body where it enters (the fold drops a body that fails its schema, so its content would vanish from the screen), chain the writes to keep their order, and route a delta to an extend keyed per item and channel on the field `text`, which the fold reads the same whether live or collapsed:

```ts
const sink = createSink<AgentEventBody>(log, scope, {
  route: (b) => b.type === "item_delta"
    ? [{ op: "extend", key: `delta:${b.itemId}:${b.channel}`, field: "text", body: b }]
    : [{ op: "append", body: b }],
});
let tail: Promise<unknown> = Promise.resolve();
const emit = (body: AgentEventBody): void => {
  const parsed = AgentEventBodySchema.safeParse(body);
  if (!parsed.success) return logger.error("agent.invalid_event", { issues: parsed.error.issues });
  tail = tail.then(() => sink.write([parsed.data])).catch((e) => onWriteFailed(e)); // e.g. stop the session
};
```

In a backend's own tests, `checkEventInvariants(bodies)` checks the whole stream; besides the event order it flags a body that fails its schema (naming the field), a body the log could not store, a `session_ready` that repeats its handle, a second prompt item with one clientId, and a `turn_ended` while a request opened in that turn is still open, unless a subagent asked it.

A clientId names one send. A backend refuses a send whose clientId already has a prompt item in the session (`rejected`), so a client that retries after a dropped connection never runs the turn twice; it finds the first send through the transcript's `byClientId`.

### From backend to screen

The packages meet in this order; event-log's README holds the details of each step.

1. A store whose `versionOf` is `composeVersionOf(agentEventTypes)` (event-log), and `createEventLog` over it.
2. `emit` writes through the sink as above, one scope per session.
3. A screen reads the scope in pages and folds each page with `applyEvents`, starting from `emptyTranscript()`. A live screen subscribes first, feeds replay pages, `caughtUp` and live frames through event-log's `./reader` `step`, turns what it delivers into rows with `./feed`'s `changesToRows`, and starts over from `emptyTranscript()` when `step` asks for a reset.

```ts
let t = emptyTranscript();
for (let after = 0; ; ) {
  const page = await log.read(scope, after, { limit: 500, maxBytes: 1_000_000 });
  t = applyEvents(t, page.entries);                 // an entry carries seq, at, v and body
  after = page.entries.at(-1)?.seq ?? after;
  if (!page.more) break;
}
```

### Writing a backend

A session's life, as the contract checks it:

- `start(spec, deps)` returns at once and emits nothing yet; `session_ready` (with the handle) goes out once the engine is up, from a timer or callback on `deps.clock`, or `session_exited{reason: "spec_rejected"}` when `checkSpec(spec, caps)` finds a problem.
- Before `session_ready`, `dispatch` refuses `not_ready`; after `session_exited`, `not_running`. Parse every command with `AgentCommandSchema` first (refused `rejected`), then refuse an op outside `capabilities.commands` (`unsupported`).
- `respond` checks the decision with `checkDecision(request, decision)` and refuses a failure `rejected`, leaving the request open; on success it emits `request_closed{how: "answered", by: "person"}`.
- `interrupt` ends the running turn: close each message that still waits (`item_final{delivery: "withdrawn"}`), so that none of them starts an answer, close each open request of the turn (`request_closed{how: "cancelled", by: "backend"}`), end unfinished tools `cancelled`, with `lost: true` where the call may have run, then `turn_ended{outcome: "interrupted"}`.
- `stop()` emits exactly one `session_exited{reason: "stopped"}` and resolves after it, whatever the state: also before `session_ready`, where the pending start must then emit nothing. `resumable` is true only once a handle exists.

- A send during a turn follows `midTurnSend`. Under `queue` it opens its prompt `queued` and gets a turn of its own later. Under `steer` it goes to the running turn: `steered` if the engine takes it at once. An engine that reads it only between two steps settles it `queued` and writes `item_final{delivery: "steered"}` when it has read it, also after the last step, whose turn then goes on. If such a turn ends without reading it, the prompt is closed `withdrawn`. A message that is read within a turn runs under that turn's TurnInput. One that brings `tools` or `systemPromptAppend` of its own is therefore never steered. It waits for a turn of its own, so that a narrower choice of tools is not bypassed.
- `turn_ended` gives the reason `limit` when a limit of the app ended the turn, and `lost` when the backend itself reports that its engine went away.

```ts
const caps: Capabilities = { ...MINIMAL_CAPABILITIES, commands: ["send", "interrupt", "respond"], requestKinds: ["permission"] };
```

### Backend conformance

`describeBackendConformance(make, api, { capabilities? })` runs `backendContract`, whose subject is a `BackendFactory`: for each role it returns `{ backend, spec, clock }`, where `clock` is base's fake clock. Every wait moves that clock, never real time. The contract drives the 23 roles in `CONFORMANCE_ROLES`, then six rules that hold everywhere: every spec checkSpec refuses exits spec_rejected (a malformed spec, a fork without resume, a handle beside resume without fork, a limit, transport, minted handle or fork the backend does not announce), what is not announced is refused (a per-turn field outside perTurn unsupported, a mid-turn send under midTurnSend none busy), capabilities are well formed and stable, hostile values (malformed commands, text the log cannot store) are refused rejected or unsupported without reaching the engine and a repeated clientId is refused rejected, undeclared commands are refused unsupported, and `stop()` resolves after exactly one `session_exited`, also when it is called before `session_ready`, with nothing emitted after it. Every dispatch must return an Outcome without throwing, and a pending one must settle within `settleBoundMs`. Every role ends with `checkEventInvariants` and a checked stop.

What the factory gives each role (an excused role may get any valid spec; the general cases build the specs they refuse themselves):

| Role | Spec | Engine behaviour the backend's fixture or recording must produce |
|---|---|---|
| plain_turn, history | plain | a text reply |
| interrupt_mid_turn | plain | a turn that waits until the interrupt, then a quick reply for the follow-up turn |
| send_mid_turn | plain | a turn that waits for the second send but ends within `settleBoundMs` of fake time, then a reply |
| interrupt_waiting | plain | a turn that waits until the interrupt and takes a second send meanwhile, then a quick reply |
| configure | plain | session_ready offers two values of one setting, then a reply |
| resume_after_idle_stop | plain (the contract resumes the first session's handle) | a reply in each session |
| tool_auto | plain | a tool that runs without asking |
| permission_allow, permission_deny, permission_interrupt | plain | a tool that asks permission (permission_interrupt interrupts while the request waits) |
| question, answer_validation | plain | a question request |
| crash_mid_turn | plain | the engine dies mid turn |
| resume | `resume`: a handle the backend can resume | a text reply |
| mint_handle | `handle`: the handle to mint | a text reply |
| fork | `resume` and `fork: true` | a text reply |
| auth_required | plain | an authentication failure |
| isolation_rejected | plain (the contract makes it restrictive per field) | none |
| inproc_tool, per_turn_input | plain (the contract adds its server) | calls of the `conformance` server's `echo` tool |
| recover_call | plain (the contract adds its server, and resumes the handle in a second session) | a call of the `conformance` server's `echo` tool that never returns; in the second session a reply |
| notice_after_turn_end | plain | a notice after `turn_ended` |

tool_auto, auth_required and notice_after_turn_end are excused by no capability: they check the backend's translation, not an engine feature. Any engine can run a tool, refuse a sign-in or report something after a turn (a model-call backend, for one, reports a reply cut off at `maxTokens`), and the backend must turn each into events, so its fixture produces one even where the real engine rarely does.

The contract waits for each event at most `settleBoundMs` of fake time. A fixture's wait therefore ends within that bound unless something ends it sooner: the send_mid_turn case also runs under midTurnSend none, where the first turn must end on its own. A script's last turn repeats for any further send, so a role that sends again after the scripted turns (interrupt_mid_turn sends a follow-up) needs a turn for it.

A role is excused only by a capability (`excuse(role, caps)`): permission_allow, permission_deny and permission_interrupt by requestKinds without permission, question and answer_validation by requestKinds without question, send_mid_turn and interrupt_waiting by midTurnSend none, crash_mid_turn by persistentProcess false (no engine process to crash), mint_handle, fork and history by their flags, configure by commands without configure, inproc_tool by mcpTransports without inproc, recover_call by capabilities without recoversCalls, per_turn_input by an empty perTurn, isolation_rejected by isolation that proves every field. An excuse skips only the role's play of the capability; the refusals owed for a missing capability are general cases, which nothing excuses. Passed `capabilities`, the run reports excused roles as skipped; without them, an excused role passes after starting what still applies.

Decisions are held to the request in both request roles: permission_allow first sends every decision the request did not offer and an `answer` (each must be refused `rejected`, the request still open), answer_validation sends answers that break the questions. permission_interrupt checks that the request closes before `turn_ended` (`cancelled`, by the backend), that the tool does not complete, and that a later respond is refused `unknown_request`.

interrupt_mid_turn and a resumable crash_mid_turn also check what a chat makes of the end: `endingOf` must read `stopped` and `interrupted`. interrupt_waiting checks that a message which waited is closed `withdrawn` before `turn_ended` and never starts an answer; one that the engine took at once passes. With `callIds`, inproc_tool checks that the call has a callId, and per_turn_input that no two calls share one. recover_call runs twice, with a tool that recorded the lost call and with one that knows nothing: the tool must not run again, `recover` must get the callId of the lost call, and the model must be given the recorded result or `UNKNOWN_OUTCOME`. The chat must get the recorded result for the item of the call, and nothing when the outcome stays unknown. No event shows what the model reads, so the subject of that role sets `toolResults`.

isolation_rejected starts one spec per unproven field, restrictive in that field only, and each must exit spec_rejected. Strict MCP servers, in-process tools included, are a restrictive `mcp` value: a backend that takes them lists `mcp` in `capabilities.isolation` (checkSpec's problem names the field to add). auth_required takes either exit: before session_ready, or on the first send when the backend learns of the failure only from the engine's first answer; no turn may produce output. configure needs session_ready to offer a value that differs from the current settings.

The contract serves its own in-process tool as server `conformance`, tool `echo`, in inproc_tool and per_turn_input; a backend's recorded scenario for those roles calls it. In per_turn_input, when in-process tools work (inproc and mcp isolation), the script calls the tool in three turns: with context per turn, the tool sees the first turn's context and none in the second; with tools per turn, a third turn whose tool choice leaves the server out must not run the tool (an item for it ends denied). systemPromptAppend has no channel the contract can see, and a backend without in-process tools shows its per-turn effects in its recorded fixtures.

`createScriptedBackend({ capabilities, scripts, history? })` plays one `BackendScript` per start, on the injected clock, so nothing is emitted (not even the spec_rejected exit) until the clock moves: an optional exit before ready, then one `TurnScript` per turn, made of text, reasoning, tool (optionally asking permission), question, form, in-process call, notice, wait, crash and fail steps (a fail step takes a `reason`), with notices after `turn_ended`. It applies checkSpec, checkDecision, midTurnSend, liveSettings and perTurn itself, refuses a clientId the handle has seen, and cuts a text step's deltas between graphemes. A queued send leaves the queue one per turn, in order, with its own TurnInput, and the session stays busy until it has, so a send made as a turn ends queues behind it. An interrupt closes every message that waits `withdrawn` and ends a running in-process tool without waiting for it. With `readsBetweenSteps`, a message steered into a turn waits until the running step is over. `backend.toolResults` lists what the model was given for its in-process calls, those of lost calls included. `ROLE_SCRIPTS` and `ROLE_SPECS` hold the script and spec of every role, and `scriptedBackendFactory()` makes them a subject; app goldens are recorded from the same scripts.

### Other kits

- `messagesClientContract` asks the subject for five scenarios (`reply`, `tool_use`, `failure`, `abort_mid_stream`, `abort_before`) and checks the terminal rule, usage on `done`, tool uses naming offered tools, the failure kind and the abort mapping. The abort mid stream lands while the next chunk is awaited, so the `abort_mid_stream` fixture yields its first chunk and then waits until the signal aborts; one that hands over its chunks without waiting never exercises that abort. The subject picks one `failure` kind per run; a client that maps each kind its own way (a network error, a closed connection, a refused key) runs the contract once per kind, each `describeMessagesClientConformance` under its own label. `recordedMessagesClient(fixtures)` replays one fixture per call, checks each fixture at creation, answers `aborted` first when the signal is already aborted, and `invalid` once the fixtures run out or the model differs. A fixture with `untilAbort: true` holds no terminal chunk: it yields its chunks, waits until the signal aborts and ends `aborted`, which serves `abort_mid_stream` and a backend's `interrupt_mid_turn` and `permission_interrupt`.
- `mcpClientFactoryContract` connects to a server that serves `MCP_CONFORMANCE_TOOLS` (echo, fail, wait), and checks list and call round trips, isError passing through as a value, an unknown tool, abort of a call and of a connect, calls in flight settled by close, idempotent close, and a connect failure returned as an McpFailures kind. `fakeMcpClientFactory(servers)` serves InprocTools by server name.
- `modelStepMeterContract` checks distinct tickets per step, charges with and without usage, repeated and unknown charges that book nothing (observed through the subject's optional `spent()`), and a refusal after the subject's `exhaust()`. `fakeModelStepMeter()` records steps and charges and refuses on `refuse()`.
- `./testing/snapshot`: `diffSnapshot(committed, live)` lists additions, removals and changes sorted by section and key, comparing values as JSON; `formatDiff` prints them as stable lines (empty when equal); `formatSnapshot` writes the stable file text. Values are JSON, kept verbatim through `ContractSnapshotSchema` and the text form, a `__proto__` key included.

## Testing

Golden fold tests cover a turn's end expiring the requests it left open, a session_exited ending the open turn, requests and tools (also across a stop and a resume of the scripted backend), a session_ready repeating its handle doing the same while a new handle does not, a call with nothing above head returning the same transcript, idempotent opens, a final superseding deltas, enrich never replacing content, a terminal tool status never regressing, a notice after `turn_ended`, seq gaps, foreign prefixed types and tombstones, live deltas against a collapsed extend entry, rows from older registry versions, hostile rows and the derived phases. Exhaustiveness fixtures hold a `satisfies Record<…>` table for every closed set and an exhaustive switch over the event arms. Table tests cover every `checkDecision` rejection and every `checkSpec` rule. The conformance test runs all four contracts against the package's own fakes, the scripted backend under four capability profiles (full, steer, minimal, sealed, and steer once more with messages read between steps), each both with `capabilities` (excused roles skipped) and without (excused roles at run time). A mutation test has at least one mutant per case of every contract; backend mutants run under the profile that reaches the branch they break (an unsupported per-turn field, a send under midTurnSend none, a handle without mintHandle, a single unenforced isolation field), and each must fail with a contract failure naming the broken promise, so no case passes by accident. Schema tests cover unstorable text in events and commands and optional fields set to undefined. Scripted-backend tests cover deltas cut between graphemes, a repeated clientId refused also after a resume, the queue drain when a send arrives as a turn ends, per-send TurnInput, and an interrupt over an in-process tool that ignores its signal. Invariant, snapshot and messages tests are table tests.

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
