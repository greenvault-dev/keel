# Agent runtime

This domain runs coding and chat agents behind one neutral contract. Every backend (the interactive Claude Code CLI, the Claude Agent SDK, the Codex app-server, the plain Messages API) emits one closed event stream. Each item in it is keyed by the backend's own id: open, delta, final, enrich. The app's event log assigns seq and time, and one pure fold turns log rows into a transcript. Commands are few (send, interrupt, withdraw, respond, configure). Dispatch returns an outcome value and never throws. Isolation is an explicit choice per field, and a restrictive value counts only once a probe has proven it. One package version pins exactly one CLI version. Seams come in through deps objects, and every backend passes the same conformance contract against recorded fakes.

## Packages

| package | layer | wave | purpose |
|---|---|---|---|
| agent-contract | core | 4 | Neutral session vocabulary: commands, events, requests, decisions, joinAnswer, AnswerDecision, AskLimits, the event-type registry, LoggedEvent, ./transcript fold, ./messages, ./wire, and the backend, MessagesClient, McpClientFactory and ModelStepMeter contracts and fakes, ./testing/snapshot. |
| cli-pin | adapter | 4 | Installs, verifies, resolves and prunes exactly one pinned agent CLI per backend pin.json; the keel-pin bin. |
| agent-stdio | adapter | 5 | Process seam for CLI backends: Spawner over proc, NDJSON framing, correlator, child environment builder, ChildFs, ConfigDirs, and the replay spawner. |
| agent-claude-wire | core | 5 | Claude stream-json vocabulary shared by both Claude backends: frames, fold to events, control builders, tool and risk tables, ASK_LIMITS. |
| agent-sessions | core | 5 | Session manager above any backend: lazy resume, queues, required policy, modes of the host, per-kind request timeouts, coalescing, ./log-route, ./http dispatch handler. |
| mcp-kit | adapter | 5 | MCP client factory (stdio, http), serveInprocTools over Streamable HTTP or stdio, stdio exit-on-EOF watchdog. |
| agent-conformance | tooling | 6 | Record and scrub tooling, pin-bump snapshot gate, mutation self-tests, one-import re-exports. |
| agent-claude-cli | adapter | 7 | AgentBackend over the interactive Claude Code CLI with its own pin, isolation probes, in-process tools and resolveHome. |
| agent-claude-sdk | adapter | 7 | AgentBackend over the Claude Agent SDK for API-key production use; refuses OAuth tokens. |
| agent-codex | adapter | 8 | AgentBackend over codex app-server JSON-RPC with its own pin, vendored schema, fold, probes and resolveHome. |
| agent-messages | adapter | 8 | AgentBackend over the plain Messages API: tool loop over McpServerSpec, a permission request for each call, injected client, step meter and conversation store. |

Built and unpublished are agent-contract and cli-pin (wave 4), agent-stdio, agent-sessions, agent-claude-wire and mcp-kit (wave 5), agent-conformance (wave 6) and both Claude adapters (wave 7).

### agent-contract

- **What it is**: the single owner of the agent vocabulary. Every data type of the root and of ./messages has a zod 4 schema (seam interfaces and Outcome, which hold functions or a promise, have none; InprocTool's schema checks its data and passes the object through), and the root is pure and neutral (no timers, no Node, no DOM). Content is keyed by native item id. The first item_open fixes the item's position, deltas append to it, item_final carries the complete content, and item_enrich never replaces content. The prompt item's item_open carries `clientId`, `content` and `meta?: Record<string, Json>`, copied verbatim from the send command, and its delivery defaults to `delivered`. A delta, final or tool_update for an item not yet opened seats it at that row, and its open fills it in place; an item_enrich for an unknown item is dropped. A running tool item takes each tool_update's output so far; a terminal status and its output never change. A prompt opened after the turn that consumed it started takes that turn's turnId, as when it opens first. The first request_closed of a request wins. The agent event types are registered first in the shared log registry under the bare prefix. The fold skips gaps and any type outside that registry.
- **Public surface**:
```ts
// "."  (closed sets, each `as const` with its type and <Type>Schema; data types are written out and their schemas annotated with them)
ITEM_KINDS prompt|text|reasoning|tool|boundary   TOOL_FAMILIES shell|read|write|search|web|mcp|agent|other
TOOL_STATUSES pending|running|background|completed|failed|denied|cancelled   TERMINAL_TOOL_STATUSES completed|failed|denied|cancelled (no schema), isTerminalToolStatus(s)
REQUEST_KINDS permission|question|form   OFFERED allow_once|allow_session|deny|cancel   RISKS ordinary|guarded|decision
DELIVERIES queued|started|steered|delivered|withdrawn|failed   NOTICE_KINDS retrying|rate_limited|storage_loss|safety|mode_not_offered|other
DELTA_CHANNELS text|tool_input|tool_output   TURN_OUTCOMES completed|interrupted|failed   TURN_END_REASONS limit|lost   ENDINGS stopped|interrupted|limit|failed   STEP_STATUSES todo|now|done   CLOSE_HOWS answered|cancelled|expired
EXIT_REASONS stopped|idle|crashed|spawn_failed|handshake_failed|auth_required|engine_mismatch|spec_rejected
REFUSALS unsupported|not_ready|not_running|busy|unknown_request|rejected|timeout   PHASES dormant|starting|idle|working|needs_input|backing_off|failed
ISOLATION tools|settingSources|plugins|mcp|systemPromptAppend|env|writeFence   DECIDED_BY person|policy|backend
COMMAND_OPS send|interrupt|withdraw|respond|configure   DECISION_KINDS allow|deny|cancel|answer|submit   ALLOW_SCOPES once|session
IMAGE_MEDIA_TYPES image/jpeg|image/png|image/gif|image/webp   MID_TURN_SENDS none|queue|steer   MCP_TRANSPORTS stdio|http|inproc
LIMITS maxTurns   TURN_INPUT_FIELDS systemPromptAppend|tools|context   AGENT_EVENT_TYPES (the 13 arm names), type AgentEventType
interface Usage { inputTokens?; outputTokens?; cacheReadTokens?; cacheWriteTokens?; contextTokens? } // whole, non-negative; input excludes cache reads/writes; reasoning is in output; unreported = absent
type Part = { type: "text"; text } | { type: "image"; mediaType: ImageMediaType; data: string /* padded base64, non-empty */ }
interface ToolRef { name; family: ToolFamily }   type ToolSelector = { name } | { family: ToolFamily } | { mcpServer: string }
interface ToolCall { name; family: ToolFamily; input: Json; server?: string; title?: string /* what the app calls its tool; never words of the model or a server */ }
interface QuestionOption { label: string; description?: string; preview?: string }
interface Question { id: string; prompt: string; header?: string; multiSelect: boolean; allowOther: boolean; options: QuestionOption[] }
  // id = native id or index, never the text; a question without options needs allowOther, so AgentRequestSchema refuses one that takes no answer
interface AskLimits { questions; optionsMin; optionsMax; header; question; label; preview: number }
interface AgentRequest { requestKey; kind: RequestKind; itemId?; tool?: ToolCall; risk?: Risk; offered: Offered[]; questions?: Question[]; schema?: Json; title?; subagent?: true /* may outlive its turn */; native?: Json }
  // kind question needs questions with unique ids (never "__proto__"); kind form needs schema
interface QuestionAnswer { selected: string[]; other?: string }
type Decision = allow{scope: AllowScope, updatedInput?: Json} | deny{message /* for the model */, forPerson? /* an app's reason in the person's words */} | cancel | answer{answers: Record<Question.id, QuestionAnswer>} | submit{content: Json}
type AnswerDecision = Extract<Decision, { kind: "answer" }>
interface Settings { model?; effort?; mode? }   interface Offers { models?; efforts?; modes?: string[] }   // modes: the engine's own tokens or the host's ids, in the order to show them; settings.mode is the current one
interface Notice { kind: NoticeKind; message?; retryAfterMs?; native?: Json }
interface ToolsOnly { only: { allow: ToolSelector[]; deny?: ToolSelector[] } }   type ToolsSpec = "inherit" | ToolsOnly
interface TurnInput { systemPromptAppend?: string; tools?: ToolsOnly; context?: Record<string, Json> }
type AgentEventBody (discriminated on type; each arm is also exported as SessionReadyEvent, ItemOpenEvent, ... TurnEndedEvent, SessionExitedEvent) =
    session_ready{handle, settings, offers?} | settings{settings, pending?} | turn_started{turnId, clientIds}
  | item_open{itemId, kind, turnId?, parentId?, clientId?, content?: Part[], meta?: Record<string, Json>, delivery?, tool?: ToolCall, text?}
  | item_delta{itemId, channel, text} | item_final{itemId, text?, tool?, output?: Json, status?: ToolStatus, delivery?, lost?: true /* with cancelled: it may have taken effect, nobody knows; with completed or failed: its recorded result, found later, replaces that end */}
  | item_enrich{itemId, data: Record<string, Json>} | tool_update{itemId, status, output?: Json} | request_open{request, by?: "policy" /* the host's policy has answered, no person is asked; set by the manager */}
  | request_closed{requestKey, how: CloseHow, decision?, by?: DecidedBy} | notice{notice: Notice}
  | turn_ended{turnId, outcome: TurnOutcome, reason?: TurnEndReason /* never on a completed turn */, error?, usage?, costUsd?} | session_exited{reason, resumable, message?}
  // the prompt item's item_open carries clientId, content and meta, copied verbatim from the send; its delivery defaults to delivered.
  // parentId nests an item under the tool item of a subagent. item_final's delivery marks a withdrawn or failed prompt, or one that waited and was then read by the running turn (steered).
type AgentCommand (discriminated on op) = send{clientId, content: Part[], meta?, turn?: TurnInput} | interrupt | withdraw{clientId}
  | respond{requestKey, decision} | configure{settings}
type SendCommand = Extract<AgentCommand, { op: "send" }>
  // content holds at least one part; clientId is at most event-log's MAX_NAME_BYTES (1,024 bytes in UTF-8); meta, like TurnInput.context and
  // item_enrich data, refuses a __proto__ key at any depth. AgentCommandSchema, SendCommandSchema, DispatchRequestSchema, StartSpecSchema and
  // checkSpec read an optional field set to undefined as absent; AgentCommandSchema, SendCommandSchema and AgentEventBodySchema refuse a
  // string or key with U+0000 or a lone surrogate (event-log's unstorableTextAt), and a refusal naming such a property writes it as an escape
type Settled<T = Json> = { status: "ok"; delivery?; data?: T } | { status: "refused"; reason: Refusal; message? } | { status: "error"; message }
type Outcome = Settled | { status: "pending"; settled: Promise<Settled> }        // never rejects, settles within capabilities.settleBoundMs
interface InprocToolContext { context?: Record<string, Json>; turnId?: string; promptId?: string /* the item of the message the turn answers */; callId?: string /* the same when the call is looked at again, also after the host died; needs callIds */; signal: AbortSignal }   interface LostCallContext extends InprocToolContext { callId: string }   interface InprocToolResult { content: Json; isError?: boolean }
function toolContent(content: Json): ToolContentBlock[]   // the one reading of a tool's content: each MCP content block by itself (its base64 put right, a text without the data when it is not valid), a string or other JSON as one text block
function blockText(block: Json): string                   // a block as text without its binary data, for a model that cannot take it
interface InprocTool { name; title?: string /* for a person, such as "Send order" */; description; inputSchema: Json; family?: ToolFamily; askFirst?: boolean; run(input: Json, ctx: InprocToolContext): Promise<InprocToolResult>;
  recover?(ctx: LostCallContext): Promise<InprocToolResult | undefined> /* the recorded result of a lost call; only looks, never carries it out */ }
  // family read or search promises that the tool changes nothing; askFirst marks a step a person should confirm (send, pay, delete for good)
  // InprocToolSchema checks the data fields and that run and recover are functions, and passes the object through; a name has only letters, digits, _ and -,
  // because an engine that changes a name would lose the tool's marks
function lostCallResult(tool: Pick<InprocTool, "recover"> | undefined, ctx: LostCallContext): Promise<InprocToolResult>
  // what the tool recorded, else UNKNOWN_OUTCOME as an error; never rejects, never runs the call; every backend that closes lost calls uses it
function callsTool(call: ToolCall, name: string, server?: string): boolean   // the app's own tool, named plainly beside its server or as mcp__<server>__<name>
interface Step { title: string; status: StepStatus }   const STEPS_TOOL = "write_steps"
function stepsTool(o?: { title?: string }): InprocTool; function isStepsCall(call: ToolCall | undefined): boolean   // family read; every call holds the whole list
type McpServerSpec = stdio{command, args, env} | http{url /* http or https */, headers?} | inproc{tools: InprocTool[]}   // discriminated on transport
interface RunLimits { maxTurns?: number /* positive integer */ }
interface StartSpec { cwd; handle?; resume?; fork?: boolean; settings?; limits?: RunLimits; tools: ToolsSpec;
  settingSources: "inherit" | string[]; plugins: "inherit" | string[]; mcp: "inherit" | { strict: Record<string, McpServerSpec> };
  systemPromptAppend?; writeFence: "cwd" | "none"; env: "inherit" | { only: Record<string, string> };
  hostPolicy?: boolean /* the host decides about every call that may change something; needs Capabilities.hostPolicy */ }
  // inherit, none or absent keeps the engine's own configuration; every other value is restrictive
  // records keyed by identifiers (mcp.strict, env, headers, answers) refuse a "__proto__" key
interface Capabilities { commands: CommandOp[]; requestKinds: RequestKind[]; midTurnSend: MidTurnSend; liveSettings; persistentProcess;
  mintHandle; fork; history; subagents; hooks; compaction: boolean; perTurn: TurnInputField[]; mcpTransports: McpTransport[];
  isolation: Isolation[] /* proven restrictive values only */; limits: Limit[]; settleBoundMs: number;
  hostPolicy?: { mode?: string } /* started with StartSpec.hostPolicy the engine asks the host about every call that may change something, in this mode if it has modes */;
  callIds?: boolean /* every in-process call gets its callId */; recoversCalls?: boolean /* closes lost calls through recover before the next answer; needs callIds */ }
interface BackendDeps { emit(b: AgentEventBody): void; clock: Clock; ids: IdSource; logger?: Logger }
interface AgentSession { dispatch(c: AgentCommand): Outcome; stop(graceMs?: number): Promise<void> } // resolves after session_exited
const HistoryFailures: Failures<{ not_found: {}; unreadable: {} }> = defineFailures({...}); type HistoryFailure
interface HistoryEntry { handle; summary?; updatedAt? }
const MINIMAL_CAPABILITIES: Capabilities;   // send and interrupt, nothing else, settleBoundMs 5000; spread it and add what a backend offers
interface AgentBackend { readonly id; capabilities(): Capabilities; start(spec, deps): AgentSession;
  readHistory?(handle, o?: { cwd? }): Promise<Result<readonly AgentEventBody[], HistoryFailure>>; listHistory?(o?: { cwd? }): AsyncIterable<HistoryEntry> } // present exactly when capabilities.history
const AGENT_EVENT_SCHEMAS: AgentEventSchemas;             // record from each of the 13 arm names to the schema of its whole body; AgentEventBodySchema is their union
const agentEventTypes: EventTypeRegistry<AgentEventSchemas>;   // defineEventTypes({ prefix: "", version: 1, types: AGENT_EVENT_SCHEMAS })
function checkSpec(spec, caps): readonly string[];        // all problems at once; [] = acceptable; a malformed spec reports only its schema problems;
  // otherwise unproven restrictive fields, MCP transports outside mcpTransports, a limit outside limits, a handle without mintHandle,
  // a fork without caps.fork or without resume, and a handle beside resume without fork
const DecisionFailures: Failures<{ not_offered: {}; unknown_option: {}; other_not_allowed: {}; wrong_kind: {} }> = defineFailures({...}); type DecisionFailure
function checkDecision(req, d): Result<Decision, DecisionFailure>;   // returns the parsed decision; a single-select question takes exactly
  // one label or own words; own words of only white space count as absent; a repeated label or an unknown question id is unknown_option
function joinAnswer(selected: readonly string[], other?: string): string; // "A, B, own words"
// "./transcript": type LoggedEvent = LogRow<AgentEventBody>; emptyTranscript(): Transcript
//   Transcript { items: Map<itemId, TranscriptItem>; order: TranscriptEntry[]; requests: Map<requestKey, TranscriptRequest>;
//     turns: Map<turnId, TranscriptTurn>; byClientId: Map<clientId, itemId>; phase; handle?; settings; pendingSettings?; offers?;
//     notices: TranscriptNotice[]; openTurn?: string; lastTurn?: TranscriptTurn; exit?: TranscriptExit; head }
//   TranscriptItem { itemId; kind; seq; at; opened; final; turnId?; parentId?; clientId?; content?; meta?; delivery?;
//     text; toolInput; toolOutput; tool?; output?; status?; lost?; enrich: Record<string, Json> }
//   TranscriptRequest { request; seq; at; state: "open" | CloseHow; turnId?; unasked?: true /* opened with by: "policy" */; decision?; by? }
//   TranscriptTurn { turnId; clientIds; seq; at; outcome?; reason?; error?; usage?; costUsd? }   TranscriptNotice { seq; at; notice; turnId? }
//   TranscriptExit { reason; resumable; message? }   // the last session_exited, until the next session_ready
//   TranscriptEntry = { type: "item"; itemId } | { type: "request"; requestKey } | { type: "notice"; seq } | { type: "turn_ended"; turnId }
//   applyEvents(t, rows: readonly LogRow<unknown>[]): Transcript   // pure, t unchanged; reads each body through
//     agentEventTypes.parseStoredBody(body, v); an Err makes the row a skipped foreign row, with head still advancing; seq <= head is a no-op, and a call with no row above head returns t itself.
//     A session_exited ends what its session left open: open requests close expired, the open turn ends interrupted (stopped, idle)
//     or failed (other reasons, error = the exit message, with a turn_ended entry in order), and tool items without a terminal status
//     end cancelled, lost unless neverRan(requests, itemId); what the backend closed first holds. An item_final with lost and a found result
//     applies only to an item that is lost. It clears the mark and changes nothing else. A session_ready repeating the handle the transcript holds, with no
//     session_exited before it, is a new session after the app died without writing one: it ends what the old session left open
//     the same way, the turn failed without an error. A request opened during a turn and still open when that turn ends closes expired with it, unless it is marked subagent.
//     The turn that a resumable crash or such a repeated handle ended has the reason lost, also when a failure without a reason or an error was
//     written for it right before the crash.
//     phase: failed after a non-resumable exit, dormant before session_ready or after a resumable one, needs_input while a person
//     is asked, working during a turn, else idle; starting and backing_off come from the manager's onPhase only.
//   endingOf(t): Ending | undefined   // of the last answer: limit and lost (interrupted) by the reason, else stopped for an interrupted turn and failed
//   stepsOf(t): readonly Step[] | undefined   // the latest list of the steps tool; empty or malformed is none; stays over turns until replaced,
//     and a list whose steps are all done ends when the next turn starts
// "./messages":
//   interface MessagesTool { name; description; inputSchema: Json }
//   type MessagesToolChoice = { type: "auto" } | { type: "any" } | { type: "tool"; name } | { type: "none" }
//   interface MessagesRequest { model; system?; messages: Json[] /* the provider's params, verbatim */; tools?: MessagesTool[]; toolChoice?; maxTokens }
//   type MessagesChunk = message_start{model, id?} | text_delta{index, text} | tool_use{index, id, name, input: Json}
//     | done{stopReason, usage: Usage, message: Json} | error{error: MessagesWireFailure};  type MessagesChunkType; isTerminalChunk(c)
//   MessagesFailures: Failures<{ rate_limited: {retryAfterMs?: number}; overloaded: {retryAfterMs?: number}; auth: {}; invalid: {status: number};
//     network: {}; aborted: {} }> = defineFailures({...}), type MessagesFailure, type MessagesWireFailure = ReturnType<typeof MessagesFailures.toWire>;
//   interface MessagesClient { stream(req, signal): AsyncIterable<MessagesChunk> }  // never throws, called or iterated; ends after exactly one
//     done or error chunk, with nothing after it; an abort ends it with aborted
//   interface ModelStep { turnId; step /* from 1 */; context?: Record<string, Json> /* the turn's, carrying the app's key */; request: MessagesRequest }
//   StepMeterFailures: Failures<{ refused: {} }>, type StepMeterFailure
//   interface ModelStepMeter { beforeRequest(s: ModelStep): Promise<Result<{ ticket: string }, StepMeterFailure>>;
//     afterResponse(ticket, usage?: Usage): Promise<void> }  // never rejects; idempotent per ticket; absent usage = unknown cost
//   type McpRemoteServerSpec = Exclude<McpServerSpec, { transport: "inproc" }>;  interface McpToolInfo { name; description?; inputSchema: Json }
//   interface McpCallResult { content: Json /* MCP content array */; isError: boolean }
//   McpFailures: Failures<{ connect_failed: {}; protocol: {}; aborted: {}; closed: {}; timeout: {} }>, type McpFailure
//   interface McpConnection { listTools(signal): Promise<Result<McpToolInfo[], McpFailure>>;
//     callTool(name, input: Json, signal): Promise<Result<McpCallResult, McpFailure>>; close(): Promise<void> }  // nothing rejects; close is idempotent,
//     settles every call in flight closed (or aborted) before it resolves, and every later call returns closed
//   interface McpClientFactory { connect(name, spec: McpRemoteServerSpec, signal): Promise<Result<McpConnection, McpFailure>> }
//   every data shape has its schema (MessagesRequestSchema, MessagesChunkSchema, ModelStepSchema, McpToolInfoSchema, McpCallResultSchema, ...)
// "./wire": DispatchRequest { key; command: AgentCommand; tabId? }, DispatchRequestSchema, SettledSchema (200); ErrorBody from result/http otherwise
// "./testing": CONFORMANCE_ROLES (the 23 roles), type ConformanceRole, excuse(role, caps): string | undefined, excusedRoles(caps),
//   interface BackendSubject { backend; spec: StartSpec; clock: FakeClock; ids?: IdSource; toolResults?: () => readonly Json[] /* what the model was given; recover_call needs it */ }, type BackendFactory = (role) => BackendSubject | Promise<BackendSubject>,
//   backendContract, describeBackendConformance(make: () => BackendFactory, api, o?: BackendRunOptions /* RunOptions & { capabilities? } */),
//   checkEventInvariants(bodies: readonly unknown[]): readonly string[], CONFORMANCE_SERVER "conformance", CONFORMANCE_TOOL "echo",
//   MESSAGES_SCENARIOS reply|tool_use|failure|abort_mid_stream|abort_before, MessagesClientSubject { client; request; failure? },
//     type MessagesClientFactory = (scenario) => MessagesClientSubject, messagesClientContract, describeMessagesClientConformance(make, api),
//   MCP_CONFORMANCE_TOOLS (InprocTools echo, fail, wait), EchoInput, McpClientFactorySubject { factory; server: { name, spec }; unreachable: { name, spec } },
//     mcpClientFactoryContract, describeMcpClientFactoryConformance(make, api),
//   ModelStepMeterSubject { meter; exhaust(); spent?(): number | Promise<number> }, METER_REQUEST, modelStepMeterContract,
//     describeModelStepMeterConformance(make, api), ConformanceError
// "./testing/backend": createScriptedBackend({ capabilities, scripts: BackendScript[], id?, history? }): ScriptedBackend (an AgentBackend with
//   starts and stored), BackendScript, TurnScript, TurnStep, ROLE_SCRIPTS, ROLE_SPECS, ROLE_HISTORY, SCRIPTED_CAPABILITIES, SCRIPTED_RESUME_HANDLE,
//   SCRIPTED_MINTED_HANDLE, scriptedBackendFactory({ capabilities? }): BackendFactory
// "./testing/messages-client": recordedMessagesClient(fixtures: readonly RecordedStream[]): MessagesClient & { requests },
//   RecordedStream { chunks: MessagesChunk[]; expect?: { model? }; untilAbort?: boolean }   // one per stream() call; aborted first when the signal already is;
//   untilAbort: its chunks, then a wait until the signal aborts, ending aborted;
//   invalid (status 400) once they run out or the model differs
//   scriptedMessagesClient(script: (turn: ScriptedTurn) => ScriptedStep, { clock, ids, wordMs? }): MessagesClient   // for a demo without a model,
//   ScriptedTurn { prompt; results: { text, failed }[]; request }, ScriptedStep { say?; call?: { tool, input }; waitMs? }   // asked again after each tool answer
// "./testing/mcp-client-factory": fakeMcpClientFactory(servers: Record<string, FakeMcpServer>): McpClientFactory & { connects },
//   FakeMcpServer { tools: InprocTool[]; failConnect?: McpFailure["kind"] }
// "./testing/model-step-meter": fakeModelStepMeter(o?: { refuse? }): ModelStepMeter & { steps: MeteredStep[]; refusals; refuse(on?) }
// "./testing/snapshot" (neutral, pure): interface ContractSnapshot { engine: string; version: string; sections: Record<string, Record<string, Json>> }
//   (values kept verbatim, a __proto__ key included), ContractSnapshotSchema, SnapshotDiff { engine?: {from, to}; version?: {from, to};
//   added: {section, key, value: Json}[]; removed: {section, key, value: Json}[]; changed: {section, key, from: Json, to: Json}[] }
//   (sorted by section, then key; values compared as JSON), diffSnapshot(committed, live): SnapshotDiff,
//   isEmptyDiff(d), formatDiff(d): string ("" when empty), formatSnapshot(s): string (base's stableStringify: sorted keys, stable file text)
```
- **Depends on**: base (Json, Clock, IdSource; jsonEqual and stableStringify in ./testing/snapshot; base/testing/clock and base/testing/ids in ./testing), result, log (Logger type), event-log (root defineEventTypes, nameProblem and unstorableTextAt at run time, ./feed LogRow), zod; contract-kit in ./testing only (the fakes and ./testing/snapshot never import it).
- **Injected seams**: AgentBackend, MessagesClient, McpClientFactory and ModelStepMeter (owned here; keel.seams ['backend','messages-client','mcp-client-factory','model-step-meter']), BackendDeps.emit, Clock, IdSource, Logger.
- **Conformance kit**: backendContract is a contract-kit Contract run by describeBackendConformance(make, api), with vitestApi or nodeTestApi. Its roles are plain_turn (the prompt item carries the send meta and content), tool_auto, permission_allow, permission_deny, permission_interrupt, question, answer_validation, interrupt_mid_turn, send_mid_turn, interrupt_waiting, crash_mid_turn, resume, resume_after_idle_stop, mint_handle, fork, configure, auth_required, isolation_rejected, inproc_tool, recover_call, per_turn_input, notice_after_turn_end and history. A role is excused only when a capability says it does not apply. The subject is a BackendFactory that returns, per role, the backend, that role's start spec and the fake clock; every wait moves the clock, and the contract builds BackendDeps itself. permission_allow, permission_deny and permission_interrupt are excused by requestKinds without permission, question and answer_validation by requestKinds without question, send_mid_turn and interrupt_waiting by midTurnSend none, crash_mid_turn by persistentProcess false (no engine process to crash), mint_handle, fork and history by their flags, configure by commands without configure, inproc_tool by mcpTransports without inproc, recover_call by capabilities without recoversCalls, per_turn_input by an empty perTurn, and isolation_rejected by isolation that proves every field. An excuse skips only the role's play of the capability. Given capabilities, describeBackendConformance reports excused roles as skipped; otherwise an excused role passes after starting what still applies. Besides the roles, six general cases run whatever the capabilities. Every spec checkSpec refuses exits spec_rejected (a malformed spec, a fork without resume, a handle beside resume without fork, and a limit, MCP transport, minted handle or fork the backend does not announce; the contract builds the minted-handle and fork specs itself, so an excused mint_handle or fork role may be given any valid spec). What is not announced is refused: a per-turn field outside perTurn is refused unsupported, and a mid-turn send under midTurnSend none is refused busy. Capabilities are well formed and stable. Hostile values never make dispatch throw; they are refused rejected or unsupported without reaching the engine (text the log cannot store included), an unknown requestKey is refused unknown_request, and a send that repeats a clientId is refused rejected. Undeclared commands are refused unsupported. stop() resolves after exactly one session_exited, also when called before session_ready (nothing may follow the exit), and a later send is refused not_running. Pending outcomes settle within capabilities.settleBoundMs, a respond that fails checkDecision is refused rejected and leaves the request open (permission_allow first sends every decision the request did not offer and an answer, each refused rejected; permission_interrupt interrupts while a permission request waits, and the request must close, cancelled by the backend, before turn_ended, the tool must not complete, and a later respond is refused unknown_request), and every role's stream passes checkEventInvariants (each item_open once, open before delta, final, update or enrich, nothing but enrich after a final, no terminal tool status moved, no nested turns, nothing after session_exited, only notices before session_ready, session_ready repeated only with a new handle, one prompt item per clientId, every body storable, no turn_ended while a request opened in that turn is open). isolation_rejected starts one spec per unproven field, restrictive in that field only. auth_required takes the exit before session_ready, or on the first send from a backend that learns of the failure only from the engine's answer; no turn may produce output. configure needs session_ready to offer a value that differs from the current settings. Under midTurnSend steer a backend may hold a message until the running step is over: the send settles queued, and the prompt closes steered in the same turn. interrupt_waiting checks that a message which still waits at an interrupt closes withdrawn before turn_ended and starts no answer. interrupt_mid_turn and a resumable crash_mid_turn must read as stopped and interrupted through endingOf. With callIds, inproc_tool finds a callId and per_turn_input no two alike. recover_call lets a second session take up the handle of a call that never returned: the call does not run again, recover gets its callId, and the model is given the recorded result or UNKNOWN_OUTCOME. The recorded result also reaches the item of the call in the chat, and an unknown one leaves it lost. per_turn_input observes context and tools through the contract's in-process tool (server `conformance`, tool `echo`; a third turn whose tool choice leaves the server out must not run it); systemPromptAppend, and every effect of a backend without in-process tools, is shown by its recorded fixtures. messagesClientContract, run by describeMessagesClientConformance(make, api) over a factory per scenario (reply, tool_use, failure, abort_mid_stream, abort_before), checks the terminal rule (stream never throws and ends after exactly one done or error chunk, with nothing after it; the error chunk carries a MessagesWireFailure), that an abort mid stream or an already aborted signal maps to `aborted`, and that usage arrives on done. mcpClientFactoryContract, run by describeMcpClientFactoryConformance(make, api) against a server serving MCP_CONFORMANCE_TOOLS, checks list and call round trips, isError passthrough, an unknown tool answered as `protocol` or isError, abort on signal, that close settles every call in flight and is idempotent, and a connect failure returned as an McpFailures kind rather than thrown. modelStepMeterContract, run by describeModelStepMeterConformance(make, api), checks distinct tickets per step, charges with and without usage, that a repeated or unknown charge books nothing (through the subject's optional spent()), and a refusal once the subject's budget is exhausted. recordedMessagesClient, fakeMcpClientFactory and fakeModelStepMeter pass their own contracts. createScriptedBackend runs ROLE_SCRIPTS and passes the whole backendContract under several capability profiles, each with and without `capabilities`. A queued send leaves the queue one per turn, in order, with its own TurnInput, and the session counts as busy until it has; an interrupt ends a running in-process tool without waiting for it. A mutation test shows every case of every contract failing for a wrong implementation with a contract failure, under the capability profile that reaches the branch it breaks. The package also ships golden fold tests (idempotent open, a final superseding deltas, enrich never downgrading content, terminal status never regressing, a notice after turn_ended, seq gaps, foreign prefixed types, extend-collapsed deltas, rows from older registry versions) and exhaustiveness fixtures for every closed set.
- **Lineage**:
  - mobile-code `daemon/src/sessions/driver/types.ts`, `shared/src/session-model.ts`: kept outcome-as-value, closed refusals, announced capabilities, `settings{pending}`, rows keyed by native id, and Codex's offered list. Fixed: 33 product commands became 5, and 20 observation arms became 13 neutral ones. Codex tools no longer use Claude names. Store positions stay out of the contract.
  - timetracking `src/app/agent/session.ts`, `questions.ts`: kept one replayable stream with product events interleaved, and option snapshots that validate answers. Fixed: deltas were unkeyed, and product arms sat in the agent union.
  - nestfinder `packages/sdk/src/agent-wire.ts`, `apps/agent/src/events.ts`: kept keyed deltas beside finals, and turn context. Fixed: `agent.summary` and `ui.notify` are now product types under the app's prefix.
- **Not included**: seq and timestamp stamping (event-log); delta coalescing (agent-sessions); store positions and revisions; product arms; hook bindings (Claude backends take per-turn hook functions); a blob seam (images travel inline until a consumer needs one); a string-keyed native command arm (each backend has typed extensions instead); a generic `WireFailure` type (result owns it; this package names its own shape MessagesWireFailure).

### cli-pin

- **What it is**: one implementation that installs and resolves the exact CLI version recorded in a backend package's pin.json. The pin holds an exact npm spec, an entry path and the hash of every file for each platform. A bump is a package release. Nothing falls back to another version or to PATH. The default cache root is <cache>/cli-pin from base/paths; an explicit `--cache <dir>` or cacheRoot outside the keel roots (for example /opt/agent-cli in an image build) is a caller override. The cache root must be absolute and is normalised. An install is `<cacheRoot>/<tool>/<version>/<platform>/`, every regular file of the npm package with its package folder (the first member's top folder, `package/` in npm's tarballs) removed; a member in another top folder is refused. Resolve refuses extra files, links, special files, an entry that is not readable and executable by every user, and a tool or version folder that is a link (force does not install through it). Install locks are state, not cache: `<state>/cli-pin/locks/<keySegment(real cacheRoot)>/<tool>@<version>@<platform>`, so every spelling of one root, a linked one included, shares one lock. Installers that do not share the lock folder still converge through the folder rename, downloading twice. An install stages in the version folder, refuses a download past the pin's tarballSize (or DEFAULT_MAX_TARBALL_BYTES without one), checks the tarball's sha512 integrity before extraction, hashes each file as it is written, accepts only regular files and folders, and appears by one folder rename; a failure leaves the cache as it was, and an installer never touches a stage it did not create. An install can be cancelled through `signal` and ends when a download stalls for `stallMs`; both are install_failed and release the lock. Every folder an install creates is 0755 and every file 0755 or 0644, whatever the umask. The registry, the tarball URL and every redirect hop must be https, or http on a loopback host. A body that ends short of the pinned tarballSize is install_failed (cut short, worth a retry), not a mismatch.
- **Public surface**:
```ts
export const PLATFORMS = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"] as const;
export type Platform = (typeof PLATFORMS)[number];
export function currentPlatform(host?: { platform: string; arch: string }): Platform | undefined;   // default the running process
export interface PlatformPin { spec: string /* <npm name>@<version> or @<version>-<suffix> */; entry: string /* a key of files */;
  tarballIntegrity: string /* sha512 SRI */; tarballSize?: number /* bytes; a larger download is refused */;
  files: Record<string, string /* sha256 hex */> }
export interface PinUpstream { tag?: string; commit?: string }   // not checked
export interface Pin { tool: string /* one lower-case segment */; version: string /* x.y.z */;
  registry: string /* https, or http on a loopback host */; upstream?: PinUpstream;
  platforms: Partial<Record<Platform, PlatformPin>>; unverifiedPlatforms: Platform[] /* no record; default [] */;
  artifacts: Record<string, string /* sha256 */> /* vendored schema, contract.json; default {} */ }
export const PinSchema: z.ZodType<Pin>;   // strict; paths relative, no empty, '.' or '..' segment, no '\\', NUL or drive prefix; limits/risk notes are not here
export const PinFailures: Failures<{ missing: {}; unsupported_platform: {}; mismatch: { file: string; expected: string; found: string };
  install_failed: {}; contended: {} }> = defineFailures({ missing: z.object({}), unsupported_platform: z.object({}),
  mismatch: z.object({ file: z.string(), expected: z.string(), found: z.string() }), install_failed: z.object({}), contended: z.object({}) });
export interface PinRef { pinFile: URL }
export interface Installed { bin: string; dir: string /* <cacheRoot>/<tool>/<version>/<platform> */; version: string }
export interface LockOptions { root?: string /* default <state>/cli-pin/locks */; wait?: boolean /* default true */; pollMs?: number;
  signal?: AbortSignal /* the wait only; ends it as contended */ }
export interface CacheOptions { cacheRoot?: string /* default <cache>/cli-pin from base/paths; absolute, normalised */; platform?: Platform; fetch?: FetchLike;
  logger?: Logger; clock?: Clock; lock?: LockOptions; signal?: AbortSignal /* the whole install */; stallMs?: number /* default DEFAULT_STALL_MS */ }
export interface InstallOptions extends CacheOptions { force?: boolean }
export const DEFAULT_STALL_MS: number;          // 60_000, an estimate
export const DEFAULT_MAX_TARBALL_BYTES: number; // 1 GiB, an estimate, for a pin without tarballSize
export function defaultCacheRoot(env?, home?): string;   // <cache>/cli-pin
export function defaultLockRoot(env?, home?): string;    // <state>/cli-pin/locks
export function readPin(ref: PinRef): Pin;                                  // InvariantError on a missing or malformed file (packaging bug)
export function resolvePinned(ref, o?: CacheOptions): Result<Installed, PinFailure>;      // sync, no network, hashes every file, refuses extra files and links
export function ensurePinned(ref, o?: CacheOptions): Promise<Result<Installed, PinFailure>>;   // installs only if missing; never overwrites a mismatch
export function installPinned(ref, o?: InstallOptions): Promise<Result<Installed, PinFailure>>; // file-lock, stage, size bound, integrity, extract and hash, folders 0755, folder rename; force quarantines
export function verifyArtifacts(ref, root: URL): Result<void, PinFailure>;
export const PRUNE_ENTRY_KINDS = ["directory", "file", "symlink", "other"] as const;
export type PruneEntryKind = (typeof PRUNE_ENTRY_KINDS)[number];
export interface PruneEntry { path: string /* <tool>/<version>[/<name>] */; kind: PruneEntryKind }
export interface PinKey { tool: string; version: string }
export function planPrune(entries: readonly PruneEntry[], keep: readonly PinKey[]): PruneEntry[]; // pure; only tools named in keep
export interface PruneOptions extends CacheOptions { pins: readonly PinRef[] }
export interface PruneResult { removed: string[]; skipped: string[] /* planned, but held by an installer's lock */ }
export function prunePins(o: PruneOptions): Promise<Result<PruneResult, PinFailure>>; // only when every kept pin resolves; locked entries are listed in skipped
export interface PlatformTarget { spec: string; entry: string }
export interface HashReleaseOptions { ref: PinRef; version?: string; add?: Partial<Record<Platform, PlatformTarget>>;
  fetch?: FetchLike; logger?: Logger; signal?: AbortSignal; stallMs?: number; clock?: Clock }
export function hashRelease(o: HashReleaseOptions): Promise<Result<Pin["platforms"], PinFailure>>; // pin-bump step, writes nothing
// bin keel-pin ensure|verify|path|prune|hash --from <backend package> [--cache <dir>] [--platform p] [--force] [--no-wait | --wait-ms n] [--stall-ms n (ensure and hash)]
//   [--version x.y.z] [--add <p>=<spec>,<entry>] [--upstream-tag t] [--upstream-commit c]; an option outside its commands is a usage error;
//   --from is a package name resolved from the working folder or a path to its folder or pin file, repeatable for prune; exits 0 done, 1 pin failure, 2 usage
```
- **Depends on**: base (FetchLike, Clock, isPlainName, isSafeRelativePath, `./paths` keelPaths, ownDir and keySegment, `./tar` readTar), result, log, file-store (quarantine), file-lock (acquire, tryAcquire), http-guard (isLoopbackHost), zod; test-gate (dev, tempDir).
- **Injected seams**: fetch, cacheRoot, lock root, platform, clock (quarantine stamps, lock age, stall timer), signal, logger.
- **Conformance kit**: tests run against a fake registry built on base/testing/fetch serving fixture tarballs from base/testing/tar. They check that a bad tarball integrity aborts before extraction, that one mismatched, absent or extra file leaves the cache untouched, that concurrent installers converge under file-lock on one download, that no mismatch is overwritten without force, that links, devices, `..` and absolute paths, duplicates and file-folder collisions are refused without a write outside the stage, that an installer never removes another installer's stage, and that prune keeps everything while any pin is missing and skips locked versions. Further tests check that differently spelled or linked cache roots share one lock, that a cancelled or stalled install and a tarball past its recorded size fail as install_failed and release the lock, that folders are 0755 under a 077 umask, and that every hostile member is refused by hashRelease as by an install. The bin is tested in process, with one spawned run. A further test checks that every pin.json in keel parses with real records for linux-x64, linux-arm64 and darwin-arm64; it also reads two fixture pins recorded with hashRelease from the public registry (claude-code 2.1.346 and codex 0.177.4, darwin-x64 listed unverified). The fixture pins carry no tarballSize yet; the next hashRelease refresh adds it.
- **Lineage**:
  - mobile-code `daemon/vendor/CLAUDE_PIN`, `CODEX_PIN`, `daemon/src/claude-bin.ts`, `codex-bin.ts`, `pin-install.ts`, `pin-prune.ts`, `scripts/install-claude.sh:120`, `install-codex.sh:229-282`: kept Codex's per-platform record, the integrity check before extraction, hashed companion binaries, stage-and-swap, no PATH fallback and the pure planPrune. Fixed: two resolvers and two scripts become one. The npm naming difference is now data. The legacy fallback chain, the product cache namespace, the product-prefixed env switches and bash pin parsing are gone. linux-x64-musl is dropped.
- **Not included**: a runtime override or enforcement switch (probe tooling takes a candidate binary through its own flag); auto-update; linux-x64-musl (Codex's linux-x64 package is already musl, and Claude Code on Alpine is unsupported); a cleanup of other installers' stages at install time (prune removes leftover stages and quarantined trees).

### agent-stdio

- **What it is**: the process seam shared by the CLI backends. The root is neutral: minimal stream interfaces, NDJSON framing that never throws, one generation-scoped correlator, a child-environment builder and the ConfigDirs and ChildFs types. The ./node subpath binds Spawner to proc's process-group spawn and kill. Credentials travel on extra file descriptors, never in env. Wrapping for a uid split, a reaper or a container exec stays in wrapSpawner, which rewrites the SpawnRequest before nodeSpawner calls proc's spawnGroup; proc has no wrapper API.
- **Public surface**:
```ts
// "." (neutral)
export interface TextSink { write(text: string): boolean; end(): void }
export interface TextSource { onData(cb: (text: string) => void): Cancel }
export interface ChildLike { readonly pid?: number; stdin: TextSink; stdout: TextSource; stderr: TextSource;
  onExit(cb: (code: number | null, signal: string | null) => void): void; onGone(cb: (e: Error) => void): void; kill(s?: "SIGTERM" | "SIGKILL"): void; stopGroup?(o: { graceMs: number; clock: Clock }): Promise<void> }
export interface SpawnRequest { command: string; args: readonly string[]; cwd: string; env: Readonly<Record<string, string>>; extraFds?: { fd: number; data: string }[] }
export interface Spawner { spawn(r: SpawnRequest): Promise<ChildLike> }
export function wrapSpawner(inner: Spawner, wrap: (r: SpawnRequest) => SpawnRequest | Promise<SpawnRequest>): Spawner; // uid split, reaper, container exec
export function stopChild(child: ChildLike, o: { graceMs: number; clock: Clock }): Promise<void>;
export function readJsonLines(src: TextSource, onValue: (v: unknown) => void, onMalformed?: (raw: string) => void): Cancel;
export function writeJsonLine(sink: TextSink, value: unknown): boolean;
export function tailBuffer(limitBytes: number): { push(c: string): void; text(): string };
export const CorrelatorFailures: Failures<{ timeout: {}; not_running: {}; remote_error: {} }> =
  defineFailures({ timeout: z.object({}), not_running: z.object({}), remote_error: z.object({}) });
export interface Correlator<T = Json> { readonly generation: string; readonly size: number;
  open(timeoutMs: number, id?: string): { key: string; id: string; settled: Promise<Result<T, CorrelatorFailure>> }; // never rejects
  resolve(key: string, v: T): boolean; fail(key: string, message: string): boolean; closeAll(): void }
export function createCorrelator<T>(o: { clock: Clock; ids: IdSource }): Correlator<T>;
export function toSettled<T>(r: Result<T, CorrelatorFailure>): Settled<T>;  // timeout|not_running => refused; remote_error => error
export function buildChildEnv(o: { from: Readonly<Record<string, string | undefined>>; pass: readonly string[]; set?: Readonly<Record<string, string>>; drop?: readonly string[] }): Record<string, string>;
export interface ChildFs { readText(path: string): Promise<string | undefined>; list(dir: string): Promise<{ name: string; mtimeMs: number }[]> }
export interface ConfigDirs { fresh(key: string): Promise<{ path: string; remove(): Promise<void> }>; sessionsStore: string; resolveHome(): string }
// "./node": nodeSpawner (proc spawnGroup with extraFds, killGroup), nodeChildFs, spawnerChildFs(spawner, {clock, timeoutMs})
// "./testing": spawnerContract, describeSpawnerConformance(make, api)
// "./testing/spawner": createReplayChild(lines, dialect), createReplaySpawner(pick), RecordedLine, ReplayDialect
```
- **Depends on**: agent-contract (Settled, types), base, result, log, zod, proc (./node only); contract-kit in ./testing only.
- **Injected seams**: Spawner (owned here), ChildFs, ConfigDirs, Clock, IdSource.
- **Conformance kit**: spawnerContract checks that exit fires once, that a group kill reaps grandchildren, that extraFds arrive and are then closed, that EPIPE surfaces as onGone, and that a wrapper's async step runs before the spawn. Correlator cases: a timeout becomes `timeout`, a stale generation is refused, and closeAll settles every entry as `not_running`. Framing cases: UTF-8 split across chunks, malformed lines, a partial last line. A missing file returns undefined in ChildFs, and nodeChildFs agrees with spawnerChildFs. The Node contract launches real children. stopChild delegates to the optional stopGroup so a leader exit cannot end escalation while descendants survive. Other children get TERM, then KILL after grace. The replay spawner blocks on send slots until the client fills them, and it remaps client-minted ids through each backend's dialect.
- **Lineage**:
  - mobile-code `daemon/src/sessions/claude-process.ts`, `stream-parser.ts`, `pending-rpc.ts`, `driver/codex/rpc.ts`, `test/fixtures/fake-claude.mjs`, `fake-codex.mjs`: kept the minimal process surface, malformed lines that never crash, every pending call settled on exit, and generation keys. Fixed: two correlation primitives become one that returns Result. The env, previously built from login-path and a list of private keys, is now built from an explicit allow-list. Two fake engines become one replay engine with dialects.
  - nestfinder `apps/agent/src/spawn.ts`, `child-processes.ts`, `child-sessions.ts`, `turn-config-dir.ts:16-25`: kept the setpriv uid split, the token on an fd, the bounded stderr tail, reaping before spawn, reads as the child uid, and fresh config dirs with `projects` linked into a persistent store. Fixed: these were tied to the SDK and now serve every backend through wrapSpawner, ChildFs and ConfigDirs.
- **Not included**: login-shell PATH discovery (the caller passes `from`); Windows process groups (no target needs them); its own kill or group logic (proc owns it).

### agent-claude-wire

- **What it is**: the Claude stream-json vocabulary that the CLI and SDK backends share. It provides lenient frame schemas, one fold from frames to AgentEventBody, control builders typed from the pin's contract.json, the tool catalog, the risk and policy-bypass tables, and the AskUserQuestion mapping. Presentation text is redacted with log/redact. Native payloads are never redacted.
- **Public surface**:
```ts
export const ClaudeFrameSchema: z.ZodType<ClaudeFrame>;  // system | stream_event | assistant | user | result | control_request | control_response | unknown
export interface ClaudeFold {
  noteSend(clientId: string, content: readonly Part[], meta?: Record<string, Json>): AgentEventBody[]; // authors the prompt item, unless it was held
  hold(clientId: string, content: readonly Part[], meta?: Record<string, Json>): AgentEventBody[];     // a prompt item that waits, queued
  withdraw(clientId?: string): AgentEventBody[];                                                       // gives back one held message or all
  push(frame: ClaudeFrame): AgentEventBody[];   // api_retry => notice retrying; session_writes_lost => notice storage_loss
  answered(requestKey: string, decision: Decision): AgentEventBody[]; // the backend records an outbound answer here
  settle(reason: "exited" | "lost" | "interrupted"): AgentEventBody[];   // lost: the engine went away and its session can go on
}
export function callIdIn(meta: unknown): { callId?: string };            // the model's call, from the _meta of an in-process tool's request
export function createClaudeFold(o: { idleGatedTurns: boolean; ids: IdSource; redact?: (text: string) => string }): ClaudeFold; // default log/redact
export const CLAUDE_TOOLS: readonly ToolRef[];
export const KNOWN_REASON_TYPES: Readonly<Record<string, Risk>>;  // risk tiers travel with the pin; unknown reason => decision
export function classifyRisk(request: JsonObject): Risk;            // the can_use_tool body; one rule for both adapters, no reason => ordinary
export const modes: readonly ["plan", "default", "acceptEdits", "auto", "bypassPermissions"]; // display order, strictest first
export function offeredModes(o?: { unrestricted?: boolean; autoMode?: boolean }): string[];
export function safeStart(spec: StartSpec, unrestricted?: boolean): StartSpec; // bypassPermissions => default unless allowed
export const POLICY_BYPASSING_SETTINGS: readonly string[][];
export function findPolicyBypass(settings: Json | undefined): string[] | undefined;
export function requestFromCanUseTool(f: ControlRequestFrame): AgentRequest; // AskUserQuestion => question, Question.id = index
export function askUserQuestionAnswer(input: Json, answers: AnswerDecision["answers"]): Json; // AnswerDecision from the agent-contract root; keys by question text, values via joinAnswer
export const ASK_LIMITS: AskLimits;             // the value; the AskLimits type is agent-contract's; SDK tuple bounds and header guidance, toolkit defaults for question, label and preview
export interface ClaudeControlMap { /* generated per pin from contract.json */ }
export function controlRequest<S extends keyof ClaudeControlMap>(requestId: string, subtype: S, payload: ClaudeControlMap[S]["req"]): Json;
export function permissionResponse(requestId: string, d: Decision, originalInput: Json, request?: JsonObject, mode?: string): Json; // pass the request body for toolUseID and session grants; an allow can set the mode
export function userMessage(content: readonly Part[]): Json;
export function parseInitializeReply(r: Json): { models: string[]; permissionModes: string[]; efforts: string[]; mode?: string; autoMode: boolean };
```
- **Risk and modes**: in its default mode the engine asks without naming a reason, so a missing reason is ordinary and a policy may answer. An unknown reason type stays a decision, and so does a reason text without a type. A safety check is at least guarded, and a strict one is a decision. The SDK drops the flag that marks a strict check. The engine also withholds the standing permission there (the probe checks it on one strict case, a file name that ends in a dot), and `suppress_always_allow_rule` does reach the SDK's callback, so it stands in for the flag. A matched ask rule is a decision unless its source is `flagSettings`, since only the adapters write ask rules there. Leaving plan mode is a decision the person can approve on the request. On approval the engine returns to the mode before the plan unless the mode was changed while the plan waited. The probe checks a change on the CLI that is written together with the approval; the way back without a change was tried by hand at the pin. Where a chosen mode still waits for the next turn, the runtime sends it with the approval as a `setMode` permission update, which the engine applies before any later tool of the answer. That was tried by hand with the SDK at the pin; the tests use a scripted query. The shared runtime reads `permissionMode` from every system frame and emits one settings event per change. A report of the mode without checks that the app did not allow leads to a notice of kind `mode_not_offered` and back to `default`.
- **Transcript lookup**: the engine names a project folder after the real path of the cwd and shortens a long name. transcriptFiles therefore reads a session from the folder named after the cwd as given and, when that does not hold it, looks for the id in the other project folders. At the pin the engine resumes a session from any of them.
- **Depends on**: agent-contract (including AnswerDecision and the AskLimits type), base (IdSource), log (./redact), result, zod.
- **Injected seams**: IdSource, redact.
- **Conformance kit**: synthetic CLI and SDK turn fixtures exercise the shared fold. The control map is generated from a curated contract.json with reply keys from the 2.1.326 snapshot and request shapes from the builders. The public SDK 0.3.326 declarations supplement the control fields and specify 1 to 4 questions and 2 to 4 options. They describe a 12-character header. Question, label and preview lengths are toolkit defaults pending backend verification. The backend probe checks catalog coverage and selected control keys. The generated list of typed controls, risk table and ask limits remain curated inputs. As each backend lands, run the fold over every recorded scenario at its own version. The output must pass checkEventInvariants, and each assistant block must yield exactly one item keyed `message.id#index`. A retry or lost-write after result must produce a notice without reopening the turn. Table tests cover KNOWN_REASON_TYPES, findPolicyBypass at any depth, askUserQuestionAnswer (multi-select and other text) and ASK_LIMITS against contract.json. A generation test checks ClaudeControlMap against the committed contract.json.
- **Lineage**:
  - mobile-code `daemon/src/sessions/event-map.ts`, `control.ts`, `control-response.ts`, `session-model/fold.ts`, `bypass-policy.ts`, `docs/research/54-engine-settings-adoption.md`: kept items keyed by message.id plus index, tool results keyed by tool_use_id, the prompt row authored at stdin write, risk tiers from decision_reason_type, and the denyInsteadOfPrompting finding. Fixed: the mapping was shaped by a product event type, and control.ts imported product intents. The cycle with engine.ts is cut.
  - timetracking `session.ts` and `questions.ts`, nestfinder `events.ts` (`createEventMapper`, `Redactor`): kept the same message mapping, question parking and content redaction. Fixed: three mappers of one wire shape become one, with no redaction patterns of its own.
- **Not included**: the JSONL transcript schema (agent-claude-cli, next to its pin); hook, task and workflow output shapes (product concerns, read from native); any dependency on ask; the AskLimits type (agent-contract owns it; this package owns only the ASK_LIMITS value).

### agent-sessions

- **What it is**: a neutral session manager for any AgentBackend, addressed by app `key`. It starts sessions lazily with resume and mints a handle when the backend allows it. It runs the required policy before the app sees a request and fills per-turn input when a send leaves the queue. It queues sends when the backend has no native queue, coalesces deltas, writes through a per-key event-log sink, restarts after a crash through base `retry` under the `restart` policy, and stops idle sessions. `restart.maxAttempts` counts the start attempts after one crash, the first included. ./log-route maps agent bodies to sink operations, and ./http is the one dispatch route.
- **Public surface**:
```ts
export type PolicyVerdict = { verdict: "allow"; scope?: "once" | "session" } | { verdict: "deny"; message: string; forPerson?: string } | { verdict: "ask" };
export interface DeclaredTool { family?: ToolFamily; askFirst?: boolean }   // what the app said about its own tool
export interface PolicyContext { key: string; cwd: string; settings: Settings; declared?: DeclaredTool } // declared is absent for a tool the app did not supply
export type PermissionPolicy = (req: AgentRequest, ctx: PolicyContext) => PolicyVerdict | Promise<PolicyVerdict>; // permission requests only
export const denyAll: PermissionPolicy;
export function allowTools(sel: readonly ToolSelector[], otherwise: PermissionPolicy): PermissionPolicy;
export function byRisk(map: Partial<Record<Risk, PolicyVerdict>>, otherwise: PermissionPolicy): PermissionPolicy;
export function askFor(kinds: readonly RequestKind[], otherwise: PermissionPolicy): PermissionPolicy;
export function firstOf(...p: PermissionPolicy[]): PermissionPolicy;
export function byMode(map: Readonly<Record<string, PermissionPolicy>>, otherwise: PermissionPolicy): PermissionPolicy; // by ctx.settings.mode
export interface SessionModes { readonly ids: readonly string[]; readonly start: string }  // in display order
export const standardPolicies: Readonly<Record<"read" | "auto" | "full", PermissionPolicy>>;
export function standardModes(o?: { full?: boolean }): { modes: SessionModes; policy: PermissionPolicy };
export interface SessionRecord { handle: string; settings?: Settings /* what the person chose */;
  provisional?: true /* no turn has completed under this handle yet, so the engine may not know it */ }
export interface SessionStore { load(key: string): Promise<SessionRecord | undefined>; save(key: string, record: SessionRecord): Promise<void> } // save replaces the record
export interface ManagerOptions {
  backend: AgentBackend; policy: PermissionPolicy;                // required, no default
  modes?: SessionModes;                                           // needs Capabilities.hostPolicy; absent => the engine's own modes
  store: SessionStore;
  sinkFor(key: string): Sink<AgentEventBody>; // app: createSink(log, key, { route: agentLogRoute(...) }); called once per key and cached
  clock: Clock; random: Random; ids: IdSource; logger?: Logger;
  specFor(key: string): StartSpec | Promise<StartSpec>;
  turnFor?(key: string, send: SendCommand, o: { tabId?: string }): TurnInput | Promise<TurnInput>; // at dequeue; replaces send.turn
  requestTimeoutMs: Partial<Record<RequestKind, number | null>>; // null = no timeout; expiry => deny + request_closed expired
  policyTimeoutMs?: number;                                       // default 30 s, an estimate; then the request is denied as unchecked
  ownsRequest?(key: string, requestKey: string): boolean;        // approval-gate supplies it
  taps?: ((key: string, bodies: readonly AgentEventBody[]) => void | Promise<void>)[]; // budget meter, gate observe, product taps
  idleStopMs: number; readyTimeoutMs: number; restart: BackoffPolicy; maxQueued: number;
  coalesce?: { windowMs: number; maxBytes: number }; onPhase?(key: string, phase: Phase): void;
}
export interface SessionManager {
  readonly shuttingDown?: boolean;
  dispatch(key: string, c: AgentCommand, o?: { tabId?: string }): Promise<Settled>; // never rejects; owned requests => refused rejected
  ownerRespond(key: string, requestKey: string, d: Decision): Promise<Settled>;    // the owner's path (gate.approve / gate.reject); runs checkDecision;
                                                                                   // refused unknown_request when the request is not open or ownsRequest(key, requestKey)
                                                                                   // is false; approval-gate binds GateOptions.respond to it
  phase(key: string): Phase; setPolicyOverride(key: string, p?: PermissionPolicy): void;
  stop(key: string, graceMs?: number): Promise<void>; shutdown(graceMs: number): Promise<void>;
}
export function createSessionManager(o: ManagerOptions): SessionManager;
export interface EndUnfinishedOptions { log: Pick<EventLog, "read">; keys: Iterable<string> | AsyncIterable<string>; sinkFor(key: string): Sink<AgentEventBody> }
export function endUnfinished(o: EndUnfinishedOptions): Promise<void>;  // at app start: the end of every chat a dead process left open
export function createDeltaCoalescer(o: { windowMs; maxBytes; clock: Clock; flush(b: AgentEventBody[]): Promise<void> }): { push(b): void; drain(): Promise<void> };
// "./log-route": agentLogRoute({ deltas: "extend" | "publish" } = { deltas: "extend" }): (b: AgentEventBody) => readonly SinkOp<AgentEventBody>[]  // SinkOp from the event-log root
// "./http": DispatchAuthFailures: Failures<{ unauthorized: {}; forbidden: {} }> = defineFailures({...}); type DispatchAuthFailure
//   createDispatchHandler(manager, { authorize(req: Request): Promise<Result<{ key: string; principal: string }, DispatchAuthFailure>>; logger? })
//            : (req: Request) => Promise<Response>
// "./testing": sessionStoreContract, describeSessionStoreConformance;  "./testing/session-store": memorySessionStore()
```
- **Depends on**: agent-contract, event-log (root Sink and SinkOp types), base, result (and ./http), log, zod (dispatch failure schemas); contract-kit in ./testing only.
- **Injected seams**: AgentBackend, PermissionPolicy, SessionStore (owned here), `sinkFor(key)` (event-log Sink per key), turnFor, ownsRequest, taps, Clock, Random, IdSource, Logger.
- **Conformance kit**: the manager's own tests use createScriptedBackend on base/testing/clock and cover the following. The policy answers before the app sees a request, and the manager stamps `request_open.by` and `request_closed.by`. A policy that throws or gives no verdict denies that one request, and one that was thinking during a mode change is asked again. After a change of the host's mode an open permission request is judged again and an allow of the person waits for that verdict. A request whose turn or session ends while the policy is thinking never opens. A chat whose session stopped or crashed before its first answer goes on. Request timeouts are applied per kind, and null never expires. A failed checkDecision is refused rejected. The FIFO is used only when midTurnSend is none, survives a failed turn and is bounded. withdraw works, turnFor runs at dequeue, and an unsupported per-turn field is refused unsupported. A minted handle is saved before start. A crash settles open items, requests and the turn before restart. A message that waits at an interrupt, in the queue, in turnFor or during a restart, lands withdrawn, starts no answer and is accepted when it is sent again. A shutdown reads as interrupted and a stop as stopped. endUnfinished closes a request, a tool, a waiting message and the answer once. auth_required, engine_mismatch and spec_rejected are never retried. Idle stop is followed by a resume. A rejected append stops the session. A respond to an owned request outside ownerRespond is refused rejected, and ownerRespond for a request that is not open or not owned is refused unknown_request. sinkFor is called once per key. The manager registers `sinkFor(key).beforeWrite(() => coalescer.drain())` on first use of a key and cancels it on stop(key). The coalescer drains in that hook before any write to the scope it did not originate, and drain resolves only after the flushed write has landed, so a delta never lands after a request_open it preceded. Taps run after their bodies' write has landed. sessionStoreContract runs against any app store. Every cell of the mode table is tested, as are an app's deny and allow at each risk, a mode change within a turn, a mode kept by a new manager on the same store, and rejected saved settings.
- **Design notes**: in extend mode the route writes item_delta as an extend on key `<itemId>/<channel>`, field `text`. item_final becomes an append plus removes for its channel keys (the final carries no channel and absent keys cost no seq), and everything else is appended. In publish mode, deltas go through EventLog.publish without a seq, and the fold sees only finals. The default is extend, and galley uses extend. The coalescer bounds the write rate. The manager calls sinkFor once per key and caches the Sink. On first use of a key it registers `sinkFor(key).beforeWrite(() => coalescer.drain())` and cancels that hook on stop(key). drain resolves after the flushed write lands, and taps run after the write of their bodies has landed. The dispatch handler validates DispatchRequest, calls authorize and passes tabId to turnFor. It answers 200 with Settled. Otherwise it answers ErrorBody: 400 invalid (a DispatchRequest that fails the schema), 401 unauthorized, 403 forbidden, or 409 shutting_down (the manager is shutting down). The app's authorize maps auth's unauthenticated and ambiguous_auth to unauthorized, and wrong_audience and no_access to forbidden. Hono mounts it directly, and node:http mounts it through http-guard/node toRequest.
- **Policy and delivery**. The first allow or deny wins in `firstOf`. Passing through every policy asks the person. The policy answers permission requests only; questions and forms go to the person whatever it says. A deny counts at every risk, because an app's "never" must hold where an engine gives no reason and the rating falls back to decision. An allow counts unless the request is rated decision. A policy that throws or returns no verdict denies that one request (`session.policy_failed`): asking the person instead could allow what the app forbids. A policy that gives no verdict within `policyTimeoutMs` has failed the same way. Events wait for the verdict, so the wait also ends when the engine takes the request back, the turn is interrupted, the session exits or the slot stops. The manager watches for that as events are emitted, since they land only after the request ahead of them. Such a request lands neither its opening nor its close. When the mode changed while the policy was thinking, it is asked again. Because the verdict is known before `request_open` lands, the event says `by: "policy"` once the answer has reached the engine, and a screen needs no wait to know that nobody is asked. Missing and null deadlines have no timer. On expiry the manager uses deny where offered, otherwise cancel, with an interrupt if the request cannot be closed. An accepted local queue entry waits in memory until dequeue. A saved handle wins over startup handle and fork options. Without coalescing settings the manager flushes immediately.
- **Endings**. An interrupt, of a person or of an expired request, first takes back what waits in the manager's own queue and lands it as a prompt item with the delivery `withdrawn`. A send that is still being prepared, because `turnFor` or the start of the engine takes time, compares the number of interrupts when it was sent with the number now and takes itself back the same way. A withdrawn clientId is not kept among the accepted ones, so the message can be sent again. Stop and shutdown give back the queue too. A crash with a resumable session and a planned shutdown end the running answer with the reason `lost`, unless a person had stopped it before. endUnfinished does the same from the log for a process that died without a word, with the same rule for what an open item ends as.
- **Modes**. With `modes` the manager owns the mode, sets `hostPolicy` in the StartSpec and keeps the engine in the capability's mode, where it asks about every tool call that may change something. A manager over a backend without hostPolicy throws at creation, since a mode would not hold there. The manager answers a configure that carries a mode itself, after the backend took the other fields, writes its own ids over the engine's in session_ready and settings events, and hides allow_session, which would stop the engine from asking in a stricter mode later. An engine that leaves the mode is put back, and stopped if it refuses. A permission request that is open when the mode changes goes to the policy again, or a question opened in a free mode could still be approved in a strict one. From the moment the change is dispatched, an allow of the person waits, first for the change to hold or fail and then for the new verdict, and is refused with the policy's message after a deny; a deny or cancel never waits. If the verdict is an allow while the person's own allow waits, the person's goes to the engine, since it may carry an edited input. A deny that does not reach the engine leaves the request open, but no allow passes it. Requests with an owner are left to the owner. Without `modes` the engine asked, so its open question stays with the person. standardPolicies reads the marks of in-process tools from the StartSpec, never from the request: a connected service that calls its tool a reading one gets no credit for it.
- **Tool titles**. The manager puts the title of the app's own tool on its call, in item_open, item_final and request_open, on every backend. A title from anywhere else is dropped, because a model or a connected server could name its step for something it does not do.
- **Provisional handles**. Claude and Codex write a session down only with its first turn, but choosing a mode already starts one. A handle that was minted, forked or first reported by the engine is therefore saved as provisional until a turn completes. A start that finds the mark asks `readHistory`. On `not_found` it starts from specFor under a new handle and keeps the chosen settings. Otherwise it resumes. If the history cannot answer or the backend has none, and the backend rejects the handle, the manager starts from specFor as well. If that start is rejected too, the old record is put back, because its handle may still hold a first message. `readHistory` has to look in the home the session runs in, or a false `not_found` drops that message.
- **Chosen settings**. Model, effort and mode from a configure are kept in SessionRecord and win over specFor field by field. An inherited mode that the engine changes itself, or starts in although another was saved, is saved the same way. A spec_rejected exit before session_ready with saved settings starts again without model and effort, and only then without an inherited mode, because a chosen restriction must not vanish with a model that is gone. A dropped mode lands one `mode_not_offered` notice. Every rejected start is logged as a warning (`session.start_rejected`), only the last one lands its session_exited, and the command that caused the start is refused with the same message. The record is cleaned once a start succeeds. The host's own mode is no engine setting, so it stays until the host stops offering it. The chat then gets the same notice and goes on in the start mode.
- **Lineage**:
  - timetracking `src/app/agent/session.ts:280-357`, `questions.ts`: kept the per-thread FIFO that survives a failed turn, the resume id re-captured on every init, and questions that wait without limit (now `question: null`). Fixed: an allow-everything canUseTool becomes a required policy, and the per-turn rebuild becomes turnFor.
  - nestfinder `apps/agent/src/turn.ts:186-330`: kept fresh per-turn instructions, a bounded shutdown and approval expiry. Fixed: options assembled inline in one route become turnFor plus the dispatch handler.
  - mobile-code `daemon/src/sessions/bypass-policy.ts`, `session-model/coalesce.ts`, doc 40 §2.1: kept unknown reasons treated as asks, open rows settled as aborted after a crash, the per-session override and the measured coalescing window. Fixed: risk now sits on the request, and coalescing has one owner. Resume with backoff and idle stop are new.
- **Not included**: a default policy (an explicit one is required); seq stamping and persistence (event-log); a boot restore queue (the app dispatches the keys it wants warm); exclusivity across keys (an app rule); Postgres stores (written in galley against sessionStoreContract, lifted out when a second app needs one).

### mcp-kit

- **What it is**: the one MCP layer. It implements agent-contract's McpClientFactory for stdio and http servers, and agent-messages uses it. serveInprocTools exposes InprocTool[] as an MCP server over Streamable HTTP (on Request/Response) or stdio. This is the path for in-process tools on a backend that cannot serve them through mcp_message, and the same tool code then runs on every backend. Tools of family read or search are listed with the standard read-only hint, unless they are marked askFirst. A tool's content goes through agent-contract's toolContent, so a tool that returns a string or plain JSON is answered with a text block. It also ships the bounded stdin-EOF exit with a watchdog that plugin MCP servers need.
- **Public surface**:
```ts
// "." (neutral)
export function createMcpClientFactory(o: { connectors: { http?: HttpConnector; stdio?: StdioConnector }; clock: Clock; logger?: Logger }): McpClientFactory;
export function httpConnector(o: { fetch: FetchLike }): HttpConnector;
export function serveInprocTools(tools: readonly InprocTool[], o: { name: string; version: string; context?(req: Request): Record<string, Json>;
  bearer?: string; logger?: Logger }): (req: Request) => Promise<Response>;  // Streamable HTTP handler
// "./node"
export function stdioConnector(o: { spawner: Spawner; env: Readonly<Record<string, string>> }): StdioConnector; // via agent-stdio over proc
export function serveInprocToolsStdio(tools: readonly InprocTool[], o): { close(): Promise<void> };
export function listenLoopback(handler: (req: Request) => Promise<Response>, o: { random: Random }): Promise<{ url: string; bearer: string; close(): Promise<void> }>;
export function exitOnStdinEnd(o: { graceMs: number; watchdog: boolean; onClose?(): Promise<void>; clock: Clock }): Cancel; // bounded, SIGKILL watchdog
```
- **Depends on**: agent-contract (McpServerSpec, InprocTool, ./messages McpClientFactory), agent-stdio (Spawner, ./node), base, result, log, @modelcontextprotocol/sdk (exact); contract-kit (dev).
- **Injected seams**: connectors, Spawner, FetchLike, Clock, Random, Logger. The HTTP handler uses stateless JSON responses. The loopback listener checks the bearer, Host and any Origin. The HTTP connector aborts the original POST on cancellation so the request signal reaches the running tool. The stdio connector applies the server environment over the supplied base. The EOF helper accepts stdin and exit overrides for tests.
- **Conformance kit**: runs agent-contract's mcpClientFactoryContract against createMcpClientFactory with both connectors, through describeMcpClientFactoryConformance with contract-kit's vitestApi. A loopback round trip runs serveInprocTools against the http connector. exitOnStdinEnd is tested with a fake clock and a fake stdin.
- **Lineage**:
  - the platform repository's MCP servers (spawnWatchdog): kept the bounded EOF exit and the detached SIGKILL watchdog. Fixed: drifting copies and one unbounded variant become one.
  - timetracking `tools.ts:804`, nestfinder in-process app tools: kept one tool definition with per-turn context. Fixed: tools no longer depend on one SDK's in-process server.
- **Not included**: pid locks and persistent browser profiles for MCP servers (file-lock and browser own them); start.sh bootstrap (plugin code); McpServerSpec and InprocTool (agent-contract owns them); the McpClientFactory contract and fake (agent-contract/testing owns them).

### agent-conformance

[Package guide](../../packages/agent-conformance/README.md). The recorder taps an existing child in memory. It stops at maxBytes (8 MiB by default), exposes truncated() and restores the original stdin writer. The snapshot command is `keel-agent-snapshot committed.json live.json`. Detailed mutation vectors stay with agent-contract. The tooling suite injects a broken event stream in every role through the re-exports.

- **What it is**: record and scrub tooling, the pin-bump snapshot gate, mutation self-tests and one-import re-exports. It records sessions from a real CLI into scrubbed fixtures, gates pin-bump contract snapshots, and runs mutation self-tests proving that a broken backend fails every invariant and role. It re-exports the contract, the scripted backend, the replay spawner, the snapshot diff and base's fake clock, so a backend's tests have one import.
- **Public surface**:
```ts
export { backendContract, describeBackendConformance, checkEventInvariants, CONFORMANCE_ROLES } from "agent-contract/testing";
export { createScriptedBackend } from "agent-contract/testing/backend";
export { createReplaySpawner, createReplayChild } from "agent-stdio/testing/spawner";
export { fakeClock } from "base/testing/clock";
export interface Scrubber { name: string; apply(line: RecordedLine): RecordedLine | null }
export const scrub: { homeDir(home: string): Scrubber; dropInit(): Scrubber; dropFields(path: string[]): Scrubber; secrets(values: string[]): Scrubber }; // secrets via log/redact
export function recordSession(o: { child: ChildLike; scrubbers: Scrubber[]; clock: Clock }): { lines(): RecordedLine[]; stop(): void };
// "./snapshot": the pin-bump gate; CLI exits 0 same, 1 drift, 2 tooling error
export { ContractSnapshot, SnapshotDiff, diffSnapshot, formatDiff } from "agent-contract/testing/snapshot";
export function checkSnapshot(o: { file: URL; live: ContractSnapshot; env: Record<string, string | undefined> }): Result<{ written: boolean }, SnapshotFailure>;
  // diffSnapshot plus the gate on guards/snapshot compareSnapshot
```
- **Depends on**: agent-contract, agent-stdio, base, result (Result type), log (./redact), contract-kit, guards (./snapshot).
- **Injected seams**: none of its own; it consumes the seams of agent-contract and agent-stdio.
- **Conformance kit**: self-tests run backendContract against createScriptedBackend, and mutation tests break each invariant and role in turn.
- **Lineage**:
  - mobile-code `daemon/test/fixtures/record-scenario.mjs`, `scenarios/README.md`, `scripts/lib/contract-snapshot.mjs`, `scrub-capture.mjs`: kept wire shapes recorded rather than guessed, privacy scrubbing and the 0/1/2 diff exits. Fixed: product env hooks are removed, and the exit code helper is not exported.
  - nestfinder `apps/agent/src/turn-runner.test.ts`, `app.test.ts`: the injected-query tests become the shared roles interrupt_mid_turn, history and resume_after_idle_stop.
- **Not included**: real-engine smoke tests (each backend's ./probe, run manually at a bump); UI assertions (chat-ui); fakes of seams it does not own; the ContractSnapshot type and structured diff (agent-contract/testing/snapshot owns them); a re-export of vitestApi or nodeTestApi (contract-kit owns them, and backends import them from there).

### agent-claude-cli

- **What it is**: an AgentBackend that drives the interactive Claude Code CLI over stream-json as a long-lived process under the login the operator has already set up in the CLI on their own machine, for personal use; products use the API-key backends. It ships its own pin.json and contract.json. At 2.1.326 the adapter serves in-process tools through mcp_message. The initialize reply unlocks sending. The first prompt triggers system init, which must echo the expected UUID. The adapter serializes queued sends after each result to preserve their client ids. A queued send is a prompt item at once, a withdraw takes it back, and an interrupt gives back all of them before the engine is asked to stop. History reads through a persistent sessions store, and power specific to the CLI goes through a typed control client.
- **Public surface**:
```ts
export const pin: PinRef;                                     // each adapter release selects one exact CLI version
export function ensureEngine(o: CacheOptions): Promise<Result<Installed, PinFailure>>;
export interface ClaudeCliOptions {
  cacheRoot?: string; spawner: Spawner; configDirs?: ConfigDirs; fs?: ChildFs;
  settings?: Json;                                            // policy-bypassing keys => spec_rejected
  unrestricted?: boolean;                                     // also offer bypassPermissions; off => such a start becomes default plus a notice
  entrypoint: string;                                         // CLAUDE_CODE_ENTRYPOINT, supplied by the app
  stream?: { subagentText?: boolean; hookEvents?: boolean; thinking?: "summarized" | "omitted" };
  controlTimeoutMs?: number; stopGraceMs?: number; logger?: Logger;
  rawTap?(frame: ClaudeFrame | Json, dir: "in" | "out"): void; // product folds: hooks, tasks, peer messages
}
export interface ClaudeControlClient {
  request<S extends keyof ClaudeControlMap>(s: S, p: ClaudeControlMap[S]["req"], timeoutMs?: number): Promise<Result<ClaudeControlMap[S]["res"], CorrelatorFailure>>;
  onFrame(fn: (f: ClaudeFrame) => void): Cancel;
}
export interface ClaudeCliSession extends AgentSession { readonly control: ClaudeControlClient; readonly pid?: number }
export function createClaudeCliBackend(o: ClaudeCliOptions): AgentBackend & { start(s: StartSpec, d: BackendDeps): ClaudeCliSession };
export function buildArgv(spec: StartSpec, o: Pick<ClaudeCliOptions, "settings" | "stream" | "unrestricted">): string[]; // restrictive flags, plus the one that allows the switch when unrestricted
export function resolveHome(env: Readonly<Record<string, string | undefined>>): string;              // CLAUDE_CONFIG_DIR or ~/.claude
export function createConfigDirs(o: { root?: string; sessionsStore?: string; env }): ConfigDirs;        // default under <state>/agent-claude-cli/
// "./testing": scenarios, claudeDialect, conformance (make + spec per role)
// "./probe": bins keel-claude-probe [--candidate <bin>] [--snapshot] [--isolation] [--limits] [--cache <dir>];
//            probeContract(o): Promise<ContractSnapshot>  // ContractSnapshot from agent-contract/testing/snapshot
//            unsafeRawControl(session, subtype, payload)   // probes only
```
- **Modes**: offers are `plan`, `default`, `acceptEdits`, `auto` (unless the engine's model list says that no model supports it) and, with `unrestricted`, `bypassPermissions`. The initialize reply names the mode the person's settings start in, and that is the first `settings.mode`. A process that came up in `bypassPermissions` could be sent back there without the launch flag, so the adapter leaves the mode before `session_ready` and refuses it in configure and in the control client. `hostPolicy` is `{ mode: "default" }`. In that mode the engine by itself does not ask about scheduled prompts, worktree changes, agent messages, fetches from documentation sites it trusts and reads of connected servers' resources. `spec.hostPolicy` adds a permission ask rule for each of them, so their requests reach the host too. The probe checks a scheduled prompt and a trusted page with the rules in place; the others were tried by hand at the pin. Web search and web sockets ask by themselves. Ask rules do not hold against a person's automatic sandbox. So with `spec.hostPolicy` any `settingSources` but `[]` ends in `spec_rejected` with a message. Starting a subagent asks nothing, because its calls ask one by one.
- **Subagents**: a subagent runs in the background and goes on when the main answer has ended. The engine keeps waiting for the answer to its question, so the question and the call stay open past `turn_ended`, and the answer starts a turn because the subagent works again. An interrupt stops every subagent, and the engine withdraws their questions with `control_cancel_request`. When only subagents were at work it reports no result, so the adapter ends the turn once the engine has confirmed the interrupt. All of this was tried by hand at the pin and is not part of the probe.
- **Depends on**: agent-contract, agent-claude-wire, agent-stdio, proc, cli-pin, base, result, log; agent-conformance (dev), contract-kit (dev).
- **Injected seams**: Spawner, ConfigDirs, ChildFs, rawTap, entrypoint, Logger.
- **Conformance kit**: The shared contract runs on synthetic scenarios through claudeDialect. A separate scrubbed plain turn captured from the real interactive process replays through the same adapter. The unpublished test/record.ts records plain_turn and inproc_tool through agent-conformance and prints the observation. The probe compares contract.json against observed init, get_settings, catalog, isolation and limit results plus the typed control names, enumerations, reason table and ask defaults. It enters every offered mode on the real engine and waits for the report, checks that `bypassPermissions` is refused without the launch flag, denies and allows an in-process tool by policy, records which timer and web calls a policy may answer, checks that a mode chosen while a plan waits for approval holds for the next tool, and checks that a strict safety check carries `suppress_always_allow_rule`. Tests run checkSnapshot against the saved observation, compare versions and check CLAUDE_TOOLS coverage.
- **Lineage**:
  - mobile-code `daemon/src/sessions/claude-process.ts:81-97,243-346`, `engine.ts`, `driver/claude/*`, `daemon/vendor/CLAUDE_CONTRACT.json`, `scripts/probe-cc.mjs`, `.claude/skills/cc-pin-bump`, `native-homes.ts`: kept the interactive stream-json session, `--session-id` and `--fork-session`, bounded async control, queued sends, a probe and fixtures at every bump, and no fallback. Fixed: interactive sessions had no isolation, and isolation is now chosen per field. Product env is gone. The control client is typed. The routine branch's `--max-turns` gets a keel path through the limits probe, and the native-home lookup becomes resolveHome.
  - nestfinder `turn-config-dir.ts`, `options.ts`, `spawn.ts`, `child-sessions.ts`: these SDK-only lessons apply to the CLI through ConfigDirs, ChildFs and wrapSpawner.
- **Not included**: `-p` mode; the prompt-delivery journal (product work); maxBudgetUsd until probed; `--worktree` (no neutral consumer); hook helpers (backends expose only rawTap and settings).

### agent-claude-sdk

- **What it is**: an AgentBackend over the Claude Agent SDK, used for production with API keys. Each turn is one resumed query, and the streaming-input prompt is held open until the session reports idle. Per-turn input and hooks apply on every turn. canUseTool becomes a request, and in-process tools are served through createSdkMcpServer. It is pinned by an exact SDK dependency, and an OAuth-format token is refused at start.
- **Public surface**:
```ts
export interface ApiKeyCredential { kind: "api_key"; read(): Promise<string> } // OAuth-format => session_exited auth_required
export interface TurnHookContext { key: string; turnId: string; context?: TurnInput["context"] }
export interface ClaudeSdkOptions {
  credential: ApiKeyCredential; query?: QueryFactory; // query parameters, async messages, interrupt, setPermissionMode and close
  history?: { listSessions: typeof listSessions; getSessionMessages: typeof getSessionMessages }; // run as the child uid
  spawner?: Spawner; configDirs?: ConfigDirs; settings?: Json;
  unrestricted?: boolean;                             // also offer bypassPermissions
  hooks?(turn: TurnHookContext): Options["hooks"];   // built per turn, typed by the pinned SDK
  interruptFallbackMs?: number;                       // default 10_000, then abort
  logger?: Logger;
}
export function createClaudeSdkBackend(o: ClaudeSdkOptions): AgentBackend;
export const ENGINE: { name: "claude-agent-sdk"; version: string; cliVersion: string };
// "./testing": createRecordedQuery(fixture: URL), conformance
```
- **Modes**: the same offers and the same safe start as agent-claude-cli. No personal settings are read, so a session starts in the spec's mode or `default`. Every turn passes the current mode, which includes a change the engine made in the turn before. A change during a turn waits for the next one, except when the person approves a plan: then it goes out with the approval. The callback's fields are passed on under their wire names, the reason type and code included, which the SDK passes at runtime but leaves out of its types. So classifyRisk applies unchanged and the same calls reach the person as on the CLI.
- **Depends on**: agent-contract, agent-claude-wire, agent-stdio (Spawner, ConfigDirs), proc, base, result, log, zod, @modelcontextprotocol/sdk, @anthropic-ai/claude-agent-sdk (exact); agent-conformance (dev), contract-kit (dev).
- **Injected seams**: query, history readers, Spawner, ApiKeyCredential, ConfigDirs, per-turn hooks, Logger.
- **Conformance kit**: passes backendContract with synthetic queries plus a separate scrubbed plain-turn replay, run by describeBackendConformance with contract-kit's vitestApi. It announces midTurnSend none, persistentProcess false, perTurn of systemPromptAppend, tools and context, mcpTransports of stdio, http and inproc, and history true. Settings come back pending until the next turn. session_ready is re-emitted when the handle changes. An unknown resume handle exits spec_rejected. per_turn_input narrows for one turn and then restores. The SDK manifest and native package version are verified at startup. The SDK CLI uses a fresh home per query and reads the key on descriptor 3. Inherited environment passes PATH, LANG, LC_ALL, TZ and TMPDIR. External settings sources and ambient MCP servers are disabled. History defaults to the persistent projects tree and can instead run through injected readers.
- **Lineage**:
  - nestfinder `apps/agent/src/turn-runner.ts`, `options.ts:164-213`, `turn.ts:186-330`: kept the idle-gated turn end, interrupt with an abort fallback, usage from the last result, settingSources [] with strict MCP, and per-turn hooks. Fixed: hard-coded bypassPermissions is replaced by the policy.
  - timetracking `session.ts`, `sdk-options.ts:48-55`, `tools.ts:804`: kept AskUserQuestion parked through canUseTool and the in-process server. Fixed: it no longer points at an auto-updating user CLI; only the SDK's bundled CLI is used.
- **Not included**: subscription or OAuth credentials; cli-pin (the SDK ships and verifies its own CLI).

### Claude pin evidence and adoption

The SDK dependency 0.3.326 bundles CLI 2.1.326, the version of the shared control contract. The interactive package hashes the corresponding npm release independently for Linux x64, Linux arm64 and macOS arm64. The SDK resolves its own bundled executable. Neither backend uses PATH to select an engine.

Both adapters announce `callIds`. The pinned engine, which is the same binary for the CLI and the SDK, puts the id of the model's call as `claudecode/toolUseId` into the `_meta` of every `tools/call`, the in-process ones included. The SDK passes `_meta` on to the tool's handler. This was read from the installed packages and has not been observed in a run, so check it in a live run when the pinned engine version changes. Should the engine leave the id out, the tool gets no `callId`. The engine keeps its own conversation, so neither adapter announces `recoversCalls`.

Offline on macOS arm64, both real engines ran against a loopback provider returning fixed stream events. A fresh directory linked to persistent projects supported resume after removal. The CLI minted and forked distinct handles. Assistant message ids matched saved history. Both engines served in-process, HTTP and stdio tools, accepted permission replies, aborted an in-flight local tool on interrupt and stopped at one model step with maxTurns set to one. The tool completed before the expected limit failure. A second SDK query reported cumulative cost. No paid inference or account login was tested.

Both advertise env, tools, settingSources, mcp and systemPromptAppend. The tool filter intersects requested catalogs. Only whole remote servers can be selected. A named exclusion suppresses that server. Restrictive plugin lists and write fences are rejected. The CLI probe starts and switches in the offered modes offline, with a policy that allows and one that denies an in-process tool. The SDK adapter was tried in the same modes by hand; its tests use synthetic queries. `auto` was entered and reported, but its safety check does not run in that setup and stays untested. Tool availability does not guarantee a permission callback for every native operation. The SDK rejects nonempty settings sources. Configure one CLI field at a time. The SDK defers changes to the next turn. History reconstructs prompts and assistant blocks from messages, using synthetic turn boundaries. Use the event log for authoritative outcomes, usage, decisions and client ids.

For mobile-code, install the engine during provisioning, inject the daemon spawner, entrypoint and native history location, then replace process launch and control correlation behind the existing driver. Keep the product queue journal, peer delivery, hooks and extra frames in the daemon. Compare isolated replay and fresh-session restart behavior before switching the driver. Keep the API-key path separate.

### agent-codex

- **What it is**: an AgentBackend that drives `codex app-server` over JSON-RPC on stdio, with one owner process per thread and the experimental API always on. It ships its own pin.json covering companion binaries and one vendored schema. It also holds zod schemas for the subset in use (checked against that schema), a fold to events, a risk table with the pin, captures and probes, and an RPC client generated from the schema.
- **Public surface**:
```ts
export const pin: PinRef;
export function ensureEngine(o: CacheOptions): Promise<Result<Installed, PinFailure>>;
export interface CodexOptions { cacheRoot?: string; spawner: Spawner; fs?: ChildFs; rpcTimeoutMs?: number; maxHeldSends?: number /* 8 */;
  logger?: Logger; rawTap?(msg: Json, dir: "in" | "out"): void;
  unrestricted?: boolean /* also offer full-access */ }
export interface CodexMethods { /* generated per pin from vendor/<version>/*.schemas.json */ }
export interface CodexRpcClient { readonly generation: string;
  call<M extends keyof CodexMethods>(m: M, p: CodexMethods[M]["params"], timeoutMs?: number): Promise<Result<CodexMethods[M]["result"], CorrelatorFailure>>;
  onNotification(fn: (n: CodexNotification) => void): Cancel }
export interface CodexSession extends AgentSession { readonly rpc: CodexRpcClient; readonly threadId: Promise<string | undefined> }
export function createCodexBackend(o: CodexOptions): AgentBackend & { start(s: StartSpec, d: BackendDeps): CodexSession };
export const CODEX_TOOLS: readonly ToolRef[];        // commandExecution: shell, fileChange: write, mcpToolCall: mcp, webSearch: web, unknown: other
export function resolveHome(env: Readonly<Record<string, string | undefined>>): string; // CODEX_HOME or ~/.codex
// "./protocol": zod schemas for the used subset;  "./testing": codexDialect, captures, conformance
// "./probe": bin keel-codex-probe [--candidate <bin>] [--snapshot]; probeContract(o): Promise<ContractSnapshot>  // from agent-contract/testing/snapshot
//            unsafeRawCall(session, method, params)  // probes only
```
- **Depends on**: agent-contract, agent-stdio, cli-pin, proc (Node probe), base, result, log, zod; agent-conformance (dev), contract-kit (dev).
- **Injected seams**: Spawner, ChildFs, rawTap, Logger.
- **Conformance kit**: passes backendContract with replayed captures, run by describeBackendConformance with contract-kit's vitestApi. Start is a synchronous mint with the handshake inside, and sends are held meanwhile. midTurnSend is steer. liveSettings is true: a change between turns applies once the engine confirms it, and one during a turn is pending until that turn ends. Usage comes without cost. outputDelta becomes a tool_output delta. availableDecisions becomes `offered`. Rate-limit updates and willRetry errors become notices. Fork uses thread/fork and history uses thread/items/list. mcpTransports are stdio and http. Async question ids map onto Question.id, with asyncAnswerKey distinguishing repeated wording. The protocol test validates every schema against the vendored schema hashed in pin.json, and the drift tests cover the generated maps and CODEX_TOOLS. The contract-snapshot drift gate runs in the package's dev tests through agent-conformance/snapshot checkSnapshot.
- **Lineage**:
  - mobile-code `daemon/src/sessions/driver/codex/{rpc,protocol,vocabulary,controls,session-driver,orchestrator,history,async-questions}.ts`, `session-model/codex-fold.ts`, `daemon/vendor/CODEX_PIN`, `CODEX_CONTRACT.json`, `.claude/skills/codex-pin-bump`: kept shape-classified NDJSON, generation-scoped answers, synchronous mint with held sends, steer, one owner per thread, explicit offered decisions and strict schemas. Fixed: the 3765-line driver kept only the thread, turn, item and request protocol, and product methods use the typed client. Tools stop impersonating Claude names. The experimentalApi switch and the dual schemas are removed.
- **Modes**: one table maps `plan`, `read-only`, `auto` and `full-access` to approval policy, permission profile and collaboration mode, and reads them back from the thread replies and `thread/settings/updated`. Any other combination is `custom`. The start leaves approval and sandbox to the person's settings. A named mode, a named effort and the way out of full access without `unrestricted` (approval on-request counts too, since the engine then runs commands without a sandbox and without asking) are applied with `thread/settings/update` before session_ready, so no turn runs earlier. `turn/start` carries no settings. Plan is offered only when `collaborationMode/list` names it. hostPolicy is absent because Codex decides about some tool calls by itself. A workspace that includes `/` is `custom`, so the way out of full access then goes on to `read-only`, and the session ends if that does not hold either. A model outside `models` gives way to the first of them, also before session_ready.
- **Connected servers**: an `mcpServer/elicitation/request` of approval kind `mcp_tool_call` becomes a permission request of family mcp, tied to the running item with the same server and tool. Without such an item, and for any other elicitation, the request stays unsupported, so a server cannot raise an approval for a call that does not run. Only allow_once and deny are offered, because the engine keeps an approval for the session through a change to a stricter mode. A tool item without an end gets one before turn_ended, since the engine sends none for a call whose question was open. A shell command that a completed turn leaves in the background keeps its item open, because its real end follows. `serverRequest/resolved` closes a request the engine takes back. An mcpToolCall item carries the tool's own name, server and arguments. The input of a call keeps only what the call does: the engine's own bookkeeping fields and nulls are left out, and one changed file reads as its path, kind and diff. A command or file approval repeats the input of its running item, so the question names the command or the file.
- **Not included**: Codex-only slash operations in the neutral union (typed client instead); non-experimental initialisation; peer delivery, directive hooks and prompt suggestions (mobile-code product).

**Pin observations and adoption.** The 0.177.4 experimental adapter generates method fields from a projection of the vendor schema. Nested provider payloads remain JSON. CLI provisioning covers the complete platform directory. The macOS arm64 probe used an isolated HOME and CODEX_HOME with a synthetic loopback Responses service. It verified held send, same-turn steer with both client IDs, usage, rate-limit update, resume, fork to a distinct ID and thread/items/list from a new process. Local HTTP and stdio MCP servers both connected. The pin merges configuration, so strict MCP rejects inherited entries and verifies the effective names. An observed command approval offered accept, an amendment and cancel. The neutral request offered only allow_once and cancel. Decline is covered by replay. A truncated SSE stream produced willRetry notices and recovered. Async questions on a completed message are item enrichment keyed by item and ordinal. Pending tool questions use the engine's original IDs.

The probe also takes every mode there and back, changes one during a turn, starts from settings that name the mode without checks and resumes the results. `thread/settings/update` answers before its notification.

Tried by hand at the pin and not part of the probe: an update that changes nothing sends no notification. Plan survives a resume, not a fork. A workspace-write sandbox set as `sandboxPolicy` or at `thread/start` does not survive a resume: the thread comes back with the configured sandbox, which was full access under such settings. The same sandbox set through the `:workspace` permission profile does survive, so the adapter sets profiles.

A connected server with one marked and one unmarked tool ran in all four modes. The engine asked about the unmarked tool in every mode except full access and never about the marked one. Tried by hand, an approval for the session lasted through a change of mode and ended with the process. A thread is stored with its first turn, and `thread/items/list` answers "not supported yet" for a thread the engine does not know, so the adapter asks `thread/read` to tell `not_found` from `unreadable`.

For mobile-code, stage the backend behind the existing engine selection. Keep the current daemon routing, storage and UI. Compare scrubbed local replays, verify approvals and history for each deployed platform and confirm access to the intended home before switching a thread. Keep the current driver available for rollback. No account-backed turn or migration has been run.

### agent-messages

- **What it is**: an AgentBackend over the plain Messages API with no engine process. It runs the tool loop over the same McpServerSpec every backend receives. In-process tools run directly, and stdio or http servers go through an injected McpClientFactory. Every call of a listed tool raises a permission request, so the session's policy decides about all of them (`hostPolicy: {}`). It offers allow_once and deny, because no approval outlasts a call and a cancel would equal a deny. Tool results go through agent-contract's toolContent: the model gets text and the API's image types as blocks and any other block as its JSON without binary data. An injected ModelStepMeter can reserve and charge each model step. Question requests are built with ask.parseAsk. The exact conversation lives in an injected store, because no engine holds it.
- **Public surface**:
```ts
export interface ConversationStore {                   // API message params, never redacted; user rows can follow each other
  load(handle: string): Promise<readonly Json[] | undefined>;   // undefined => session_exited spec_rejected
  append(handle: string, messages: readonly Json[]): Promise<void>;
  list?(): AsyncIterable<{ handle: string; summary?: string; updatedAt?: string }>;
}
export interface MessagesOptions {
  client: MessagesClient; store: ConversationStore; mcp?: McpClientFactory; meter?: ModelStepMeter; // all from agent-contract/messages
  ask?: { tool: string; limits: AskLimits };          // enables requestKinds "question" via ask.parseAsk; apps pass agent-claude-wire's ASK_LIMITS or their own AskLimits
  models: string[]; maxTokens: number; maxToolRounds: number; systemPrompt: string; ids: IdSource; logger?: Logger;
}
export function createMessagesBackend(o: MessagesOptions): AgentBackend;
// "./testing": conformance, conversationStoreContract, describeConversationStoreConformance
// "./testing/conversation-store": memoryConversationStore()
```
- **Depends on**: agent-contract (./messages), ask, base, result, log; contract-kit in ./testing only; agent-conformance (dev). It does not depend on llm-client or mcp-kit; both are injected.
- **Injected seams**: MessagesClient, ConversationStore (owned here), McpClientFactory, ModelStepMeter, IdSource, Logger.
- **Conformance kit**: passes backendContract with recorded streams from agent-contract/testing/messages-client recordedMessagesClient. Announced isolation is exactly what it enforces: the tool catalog is the connected tools narrowed by selectors, only strict servers exist, and systemPromptAppend is honoured. settingSources and plugins are trivially honoured, env is listed only when the factory applies it, and writeFence is never listed. For the roles whose tools run unasked, the factory adds a host that allows every tool. A deny becomes a tool_result error with its message, and a call of an unlisted tool is refused without a request. A tool name over the API's 64 characters, server prefix included, exits spec_rejected with a message that names it. A meter refusal ends the turn failed with the reason limit, and so does a round of tools over maxToolRounds. afterResponse is awaited before any tool runs. Resume rebuilds the request from the store. The package's own tests cover a host that dies between two calls, a result that could not be stored, a conversation that ends in a message without an answer, messages read between steps and after the last one, a message with its own tools, a stop during a call and a limit that is raised.
- **Storing and recovery**: the store only appends, so each row is written as soon as it is known. The assistant's message goes in before its tools run and each result right after its call, because the next call may wait for a person until the host is gone. For a request the rows are joined: user rows that follow each other become one message with the results first, as the API demands. This also covers conversations stored earlier that end in a bare user message. When the next message arrives, each call of the last step without a result gets one through lostCallResult and is never run again. A recorded result also goes to the log as a second end of the item, whose ID is the callId so that a later session can name it. After a failed append the conversation is read from the store again, since the rows may have landed. A stop stores what a tool returned in spite of it. A call that the stop cut off while it ran stays open like a lost one, since it may have taken effect, and a call that had not started is stored as not run.
- **Messages during an answer**: midTurnSend is steer. What waits is put into the next model step. It counts as read, and is stored, only once the meter has accepted that step, so a refusal gives it back. A message that arrives during the last step keeps the turn going, and the rounds of tools count from anew. A message with its own tools or systemPromptAppend ends what can be read and gets a turn of its own afterwards. An interrupt, a limit and a failure withdraw everything that waits.
- **Lineage**:
  - Designed new.
- **Not included**: sub-agents, hooks, compaction and permission modes (the API has none, and capabilities say so); non-Anthropic request shapes; a MessagesClient fake of its own (agent-contract/testing/messages-client owns it).

**Adoption.** For galley, inject the Messages client, MCP factory, store and step meter behind an explicit backend choice. Keep API message rows separate from projected events, serialize one writer per handle and use a stable turn context key. Test resume on copies of synthetic rows before adopting. Keep SDK handles on the SDK.

## Vocabulary shared with other domains

Defined here and imported elsewhere:
- **agent-contract** root: AgentEventBody (and each arm's event type), AgentCommand, Settled, Outcome, AgentRequest, Decision, AnswerDecision, Question, QuestionOption, QuestionAnswer, AskLimits, DecidedBy, Settings, Offers, Notice, Part, Usage (with its documented semantics), ToolRef, ToolSelector, ToolCall, TurnInput, ToolsSpec, ToolsOnly, SendCommand, InprocTool, McpServerSpec, RunLimits, StartSpec, Capabilities, AgentBackend, HistoryFailures, HistoryEntry, every closed set, TERMINAL_TOOL_STATUSES and isTerminalToolStatus, AGENT_EVENT_SCHEMAS, a schema for every data type, agentEventTypes, checkSpec, checkDecision, joinAnswer, lostCallResult, UNKNOWN_OUTCOME, callsTool, stepsTool, isStepsCall and STEPS_TOOL. These are used by ask, approval-gate, model-budget, structured-call, chat-state, chat-ui, agent-view and app-shell.
- **agent-contract/transcript**: LoggedEvent (`LogRow<AgentEventBody>`), Transcript (with offers), TranscriptItem, TranscriptRequest, TranscriptTurn, TranscriptNotice, TranscriptExit, TranscriptEntry, emptyTranscript, applyEvents, endingOf and stepsOf, used by chat-state, and neverRan with ItemRequest, used by agent-sessions.
- **agent-contract/messages**: MessagesClient, MessagesRequest, MessagesChunk, MessagesTool, MessagesToolChoice, MessagesFailures, MessagesFailure, MessagesWireFailure, ModelStep, ModelStepMeter, StepMeterFailures, McpClientFactory, McpConnection, McpToolInfo, McpCallResult, McpRemoteServerSpec and McpFailures, plus the ./testing contracts (messagesClientContract, mcpClientFactoryContract with MCP_CONFORMANCE_TOOLS, modelStepMeterContract) and fakes (recordedMessagesClient, fakeMcpClientFactory, fakeModelStepMeter). llm-client, mcp-kit and model-budget implement them, and structured-call, model-budget/agent and agent-messages consume them.
- **agent-contract/testing/backend**: createScriptedBackend, ROLE_SCRIPTS and scriptedBackendFactory, used by agent-sessions, structured-call, chat-state (ROW_GOLDENS) and agent-conformance.
- **agent-contract/testing/snapshot**: ContractSnapshot, ContractSnapshotSchema, SnapshotDiff, diffSnapshot, isEmptyDiff, formatDiff and formatSnapshot, used by the backends' ./probe subpaths and agent-conformance.
- **agent-contract/wire**: DispatchRequest, DispatchRequestSchema and SettledSchema, used by chat-state httpTransport and agent-sessions ./http.
- **agent-sessions**: PermissionPolicy, PolicyContext and the combinators, SessionModes, standardModes and standardPolicies, SessionManager (including ownerRespond and the ownsRequest option for approval-gate), requestTimeoutMs per kind for ask's suspend mode, agentLogRoute, DispatchAuthFailures and createDispatchHandler.
- **agent-claude-wire**: ASK_LIMITS, the default limits for apps that copy Claude's ask tool.
- **mcp-kit**: createMcpClientFactory and serveInprocTools.

Imported from other domains:
- base: Json, Cancel, Clock, every, Random, IdSource, BackoffPolicy, backoffDelay and retry, KeyedLane, withTimeout, FetchLike, jsonEqual, stableStringify, isPlainName, isSafeRelativePath, ./paths keelPaths, ownDir and keySegment, ./tar readTar, and the fakes in base/testing.
- result: Result, defineFailures, InvariantError, and ./http ErrorBody with toErrorBody.
- log: Logger, and ./redact (the only redaction).
- event-log: defineEventTypes, EventTypeRegistry (with parseStoredBody), Sink (with beforeWrite) and SinkOp from the root; LogRow from ./feed.
- contract-kit: Contract, runContract, vitestApi and nodeTestApi (the backends and mcp-kit import vitestApi as a dev dependency to run the describe*Conformance wrappers).
- guards ./snapshot: compareSnapshot, used only by agent-conformance.
- proc: group spawn and kill. file-store: quarantine. file-lock: install locks. http-guard: isLoopbackHost. test-gate: tempDir (dev).
- ask: parseAsk, used by agent-messages.

Event types: the 13 agent arms have bare names and are registered first, in agent-contract. The fold ignores the `log.`, `ask.`, `proposal.` and `ui.` prefixes and every app prefix.

## Measurement protocol and remaining checks

- **Isolation at the Claude pin** (`keel-claude-probe --isolation`). Run the interactive stream-json CLI in a throwaway HOME seeded with a user CLAUDE.md, a hook, a plugin and an MCP server. Verify from the init frame, get_settings and behaviour that `--setting-sources ''`, `--tools`, `--strict-mcp-config`, `--append-system-prompt` and the write fence each take effect. Also verify that every tool that is available but not auto-approved raises can_use_tool under a deny-all policy (`--tools` versus `--allowedTools`). A value that fails stays out of capabilities.isolation, and restrictive specs that depend on it are rejected until it passes.
- **mcp_message in-process tools** on the interactive CLI: routing, cancellation on interrupt, and behaviour across resume. If this fails, an app serves InprocTool through mcp-kit serveInprocTools on loopback http.
- **maxTurns at the pin** in interactive mode. If it passes, limits becomes `['maxTurns']`, which serves mobile-code's routine generation.
- **Handles**: `--session-id` with `--resume` and `--fork-session`. Confirm that a minted handle equals the init session_id and that a fork yields a new one. If not, mintHandle and fork stay false.
- **Resume after idle stop** with the fresh dir removed, once under the uid split with spawnerChildFs. A failure means ConfigDirs must keep dirs until the session is dropped.
- **Cold-resume latency** from spawn to session_ready, for 50-turn and 500-turn sessions. The result sets the first app's idleStopMs.
- **Delta volume on the SDK** with partial messages, compared with the CLI baseline (391 deltas coalesced to about 119 writes), and extend-write rate against the event-log NOTIFY budget. This confirms the coalescer window and maxBytes. If the rate is too high, galley switches the route to `publish` without code changes.
- **Mid-turn sends**: two sends during a turn map back to both clientIds on the CLI, and Codex steer is checked the same way.
- **Codex**: offered decisions with and without decline, rate-limit notices and willRetry errors at the pin.
- **Pin install in an image build**: time, size, per-platform resolution and concurrent-install convergence for codex on linux-x64 and linux-arm64. Measured at codex 0.177.4 on a development machine (Apple silicon), each run a `docker run` of node:26-alpine with the workspace mounted read-only, as a build step would run it: `keel-pin ensure --cache /opt/agent-cli` started three times at once, while a watcher listed the version folder every 100 ms and counted distinct stage folders, one per download. On linux-arm64 (native) all three exited 0 with the same bin in 20 to 30 s (network-bound; a single installer took 14 to 20 s), one stage was seen, and the folder held 45 files, 410,872 KiB by du; `keel-pin verify` passed and `codex --version` named the pinned version. On linux-x64 (emulated) the same run took 23 to 29 s with one stage, 45 files and 409,736 KiB, and verify and `codex --version` passed. Two containers sharing one cache volume, each with its own HOME and so its own lock folder, both exited 0 with the same tree after two downloads and left nothing behind. On macOS (darwin-arm64) one install through the bin took about 17 s for codex and for claude-code 2.1.346, with a peak RSS of about 200 MB; the tarball streams and is never held whole. hashRelease of three platforms over the public registry took 44 s (claude-code) and 46 s (codex), network-bound, writing nothing. Unmeasured: a real linux-x64 host.
- **resolvePinned cost**: it hashes every installed file at each engine start, never per turn. Measured in process, seven runs each with a warm page cache (a cold cache needs root to purge and stays unmeasured): on macOS (APFS) codex 0.177.4, 43 files, 378,524 KiB, took 176 to 196 ms and claude-code 2.1.346, 4 files, 319,132 KiB, took 151 to 152 ms; in a linux-arm64 container codex, 45 files, 410,872 KiB, took 205 to 237 ms, on the overlay and on a named volume alike. Under linux-x64 emulation `keel-pin path` took about 2.3 s beyond Node's start, which says nothing about a real x64 host. Reads of 64 KiB, 1 MiB and 4 MiB hashed the 288 MB codex binary in 135 to 151 ms each, so the reader keeps 1 MiB. An estimate, unmeasured: a host without SHA-256 instructions or four times slower takes roughly 0.8 to 1 s per resolve of codex.
- **Transcript fold cost**: measured in process on a development machine: 25,001 rows (session_ready, then 500 turns of 4 text items, each with 10 deltas and a final) fold in one applyEvents call in 27 ms, and one more single-row call on the resulting 2,000-item transcript takes 0.14 ms, the per-call copy of its maps. No value in the code depends on it.
- **Crash-resume loop** on the replay fake and once on the real CLI: settle events, backoff schedule and stable item ids.
- **Claude JSONL history**: re-run the wire-to-file join at the current pin before readHistory is enabled.

## Open decisions

None are specific to this domain. The backend choices are settled: the CLI backend serves single-operator personal use; nestfinder uses the SDK with an API key. agent-claude-sdk refuses OAuth tokens. galley's API-key path is the Agent SDK first and agent-messages later, and agent-codex follows both Claude backends. Risk tiers travel with the pin. Publication of wave 4 and later waits on keel's release workflow, which this domain does not own. The Claude, Codex and Messages adapters are built and unpublished. Adoption in source projects remains separate.
