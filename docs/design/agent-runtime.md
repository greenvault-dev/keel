# Agent runtime

This domain runs coding and chat agents behind one neutral contract. Every backend (the interactive Claude Code CLI, the Claude Agent SDK, the Codex app-server, the plain Messages API) emits one closed event stream. Each item in it is keyed by the backend's own id: open, delta, final, enrich. The app's event log assigns seq and time, and one pure fold turns log rows into a transcript. Commands are few (send, interrupt, withdraw, respond, configure). Dispatch returns an outcome value and never throws. Isolation is an explicit choice per field, and a restrictive value counts only once a probe has proven it. One package version pins exactly one CLI version. Seams come in through deps objects, and every backend passes the same conformance contract against recorded fakes.

## Packages

| package | layer | wave | purpose |
|---|---|---|---|
| agent-contract | core | 4 | Neutral session vocabulary: commands, events, requests, decisions, joinAnswer, AnswerDecision, AskLimits, the event-type registry, LoggedEvent, ./transcript fold, ./messages, ./wire, and the backend, MessagesClient and McpClientFactory contracts and fakes, ./testing/snapshot. |
| cli-pin | adapter | 4 | Installs, verifies, resolves and prunes exactly one pinned agent CLI per backend pin.json; the keel-pin bin. |
| agent-stdio | adapter | 5 | Process seam for CLI backends: Spawner over proc, NDJSON framing, correlator, child environment builder, ChildFs, ConfigDirs, and the replay spawner. |
| agent-claude-wire | core | 5 | Claude stream-json vocabulary shared by both Claude backends: frames, fold to events, control builders, tool and risk tables, ASK_LIMITS. |
| agent-sessions | core | 5 | Session manager above any backend: lazy resume, queues, required policy, per-kind request timeouts, coalescing, ./log-route, ./http dispatch handler. |
| mcp-kit | adapter | 5 | MCP client factory (stdio, http), serveInprocTools over Streamable HTTP or stdio, stdio exit-on-EOF watchdog. |
| agent-conformance | tooling | 6 | Record and scrub tooling, pin-bump snapshot gate, mutation self-tests, one-import re-exports. |
| agent-claude-cli | adapter | 7 | AgentBackend over the interactive Claude Code CLI with its own pin, isolation probes, in-process tools and resolveHome. |
| agent-claude-sdk | adapter | 7 | AgentBackend over the Claude Agent SDK for API-key production use; refuses OAuth tokens. |
| agent-codex | adapter | 8 | AgentBackend over codex app-server JSON-RPC with its own pin, vendored schema, fold, probes and resolveHome. |
| agent-messages | adapter | 8 | AgentBackend over the plain Messages API: tool loop over McpServerSpec, policy before each call, injected client, step meter and conversation store. |

### agent-contract

- **What it is**: the single owner of the agent vocabulary. Every type has a zod 4 schema, and the root is pure and neutral (no timers, no Node, no DOM). Content is keyed by native item id. The first item_open fixes the item's position, deltas append to it, item_final carries the complete content, and item_enrich never replaces content. The prompt item's item_open carries `clientId` and `meta?: Record<string, Json>`, copied verbatim from the send command. The agent event types are registered first in the shared log registry under the bare prefix. The fold skips gaps and any type outside that registry.
- **Public surface**:
```ts
// "."  (closed sets, each `as const`; types are z.infer of <X>Schema)
ITEM_KINDS prompt|text|reasoning|tool|boundary   TOOL_FAMILIES shell|read|write|search|web|mcp|agent|other
TOOL_STATUSES pending|running|background|completed|failed|denied|cancelled   REQUEST_KINDS permission|question|form
OFFERED allow_once|allow_session|deny|cancel   RISKS ordinary|guarded|decision   DELIVERIES queued|started|steered|delivered|withdrawn|failed
NOTICE_KINDS retrying|rate_limited|storage_loss|safety|other   DELTA_CHANNELS text|tool_input|tool_output   TURN_OUTCOMES completed|interrupted|failed
EXIT_REASONS stopped|idle|crashed|spawn_failed|handshake_failed|auth_required|engine_mismatch|spec_rejected
REFUSALS unsupported|not_ready|not_running|busy|unknown_request|rejected|timeout   PHASES dormant|starting|idle|working|needs_input|backing_off|failed
ISOLATION tools|settingSources|plugins|mcp|systemPromptAppend|env|writeFence   DecidedBy = "person"|"policy"|"backend"
interface Usage { inputTokens?; outputTokens?; cacheReadTokens?; cacheWriteTokens?; contextTokens? } // input excludes cache reads/writes; reasoning is in output
interface Question { id: string; prompt: string; header?: string; multiSelect: boolean; allowOther: boolean;
  options: { label: string; description?: string; preview?: string }[] }      // id = native id or index, never the text
interface AskLimits { questions; optionsMin; optionsMax; header; question; label; preview: number }
interface AgentRequest { requestKey; kind; itemId?; tool?: ToolCall; risk?; offered: Offered[]; questions?: Question[]; schema?: Json; title?; native?: Json }
type Decision = allow{scope, updatedInput?} | deny{message} | cancel | answer{answers: Record<id,{selected: string[]; other?: string}>} | submit{content}
type AnswerDecision = Extract<Decision, { kind: "answer" }>
type AgentEventBody = session_ready{handle, settings, offers?} | settings{settings, pending?} | turn_started{turnId, clientIds}
  | item_open | item_delta{itemId, channel, text} | item_final | item_enrich | tool_update | request_open{request}
  | request_closed{requestKey, how: answered|cancelled|expired, decision?, by?: DecidedBy} | notice | turn_ended{usage?, costUsd?} | session_exited{reason, resumable}
  // the prompt item's item_open carries clientId and meta?: Record<string, Json>, copied verbatim from the send
type AgentCommand = send{clientId, content: Part[], meta?, turn?: TurnInput} | interrupt | withdraw{clientId} | respond{requestKey, decision} | configure{settings}
type Settled<T = Json> = { status: "ok"; delivery?; data?: T } | { status: "refused"; reason: Refusal; message? } | { status: "error"; message }
type Outcome = Settled | { status: "pending"; settled: Promise<Settled> }        // never rejects, bounded by the backend
interface StartSpec { cwd; handle?; resume?; fork?; settings?; limits?; tools: inherit | only{allow, deny?}; settingSources; plugins;
  mcp: "inherit" | { strict: Record<string, McpServerSpec> }; systemPromptAppend?; writeFence: "cwd"|"none"; env }
type McpServerSpec = stdio{command,args,env} | http{url,headers?} | inproc{tools: InprocTool[]}
interface BackendDeps { emit(b: AgentEventBody): void; clock: Clock; ids: IdSource; logger?: Logger }
interface AgentSession { dispatch(c: AgentCommand): Outcome; stop(graceMs?: number): Promise<void> } // resolves after session_exited
interface AgentBackend { id; capabilities(): Capabilities; start(spec, deps): AgentSession; readHistory?; listHistory? }
const agentEventTypes: EventTypeRegistry;                 // defineEventTypes({ prefix: "", version: 1, types: AGENT_EVENT_SCHEMAS })
                                                          // AGENT_EVENT_SCHEMAS: record from each of the 13 arm names to its zod schema
function checkSpec(spec, caps): readonly string[];        // all problems at once; [] = acceptable
const DecisionFailures: Failures<{ not_offered: {}; unknown_option: {}; other_not_allowed: {}; wrong_kind: {} }> = defineFailures({...}); type DecisionFailure
function checkDecision(req, d): Result<Decision, DecisionFailure>;
function joinAnswer(selected: readonly string[], other?: string): string; // "A, B, own words"
// "./transcript": type LoggedEvent = LogRow<AgentEventBody>; Transcript { items, order, phase, settings, offers?, notices, lastTurn?, head }
//   applyEvents(t, rows): Transcript   // reads each body through agentEventTypes.parseStoredBody(body, v); an Err makes the row a
//                                       // skipped foreign row, with head still advancing; seq <= head is a no-op
// "./messages": MessagesClient, MessagesRequest{toolChoice?}, MessagesChunk (done carries stopReason, usage; terminal { type: "error"; error: MessagesWireFailure }),
//   MessagesFailures: Failures<{ rate_limited: {retryAfterMs?: number}; overloaded: {retryAfterMs?: number}; auth: {}; invalid: {status: number};
//     network: {}; aborted: {} }> = defineFailures({...}),
//   type MessagesFailure, type MessagesWireFailure = ReturnType<typeof MessagesFailures.toWire>;
//   MessagesClient.stream(req, signal) never throws and ends after exactly one done or error chunk, with nothing after it;
//   ModelStepMeter{beforeRequest, afterResponse}, McpClientFactory, McpConnection, McpFailures
// "./wire": DispatchRequestSchema {key, command, tabId?}, SettledSchema (200); ErrorBody from result/http otherwise
// "./testing": backendContract, describeBackendConformance(make, api), checkEventInvariants, CONFORMANCE_ROLES,
//   messagesClientContract, describeMessagesClientConformance(make, api), mcpClientFactoryContract, describeMcpClientFactoryConformance(make, api)
// "./testing/backend": createScriptedBackend({ capabilities, scripts })
// "./testing/messages-client": recordedMessagesClient(fixtures: readonly RecordedStream[]): MessagesClient
// "./testing/mcp-client-factory": fakeMcpClientFactory(servers: Record<string, FakeMcpServer>): McpClientFactory
// "./testing/snapshot" (neutral, pure): interface ContractSnapshot { engine: string; version: string; sections: Record<string, Record<string, unknown>> },
//   type SnapshotDiff, diffSnapshot(committed: ContractSnapshot, live: ContractSnapshot): SnapshotDiff, formatDiff(d: SnapshotDiff): string
```
- **Depends on**: base, result, log (Logger type), event-log (root defineEventTypes at run time, ./feed LogRow), zod; contract-kit in ./testing only.
- **Injected seams**: AgentBackend, MessagesClient and McpClientFactory (owned here; keel.seams ['backend','messages-client','mcp-client-factory']), BackendDeps.emit, Clock, IdSource, Logger.
- **Conformance kit**: backendContract is a contract-kit Contract run by describeBackendConformance(make, api), with vitestApi or nodeTestApi. Its roles are plain_turn (the prompt item carries the send meta), tool_auto, permission_allow, permission_deny, question, answer_validation, interrupt_mid_turn, send_mid_turn, crash_mid_turn, resume, resume_after_idle_stop, mint_handle, fork, configure, auth_required, isolation_rejected, inproc_tool, per_turn_input, notice_after_turn_end and history. A role is excused only when a capability says it does not apply. The contract asserts that dispatch never throws, that pending outcomes settle within the bound, and that undeclared commands are refused. A failed checkSpec exits spec_rejected. A respond that fails checkDecision is refused rejected and leaves the request open. stop() resolves after session_exited. messagesClientContract, run by describeMessagesClientConformance(make, api), checks the terminal rule (stream never throws and ends after exactly one done or error chunk, with nothing after it; the error chunk carries a MessagesWireFailure), that an abort maps to `aborted`, and that usage arrives on done. mcpClientFactoryContract, run by describeMcpClientFactoryConformance(make, api), checks list and call round trips, isError passthrough, abort on signal, close idempotence, and a connect failure returned as an McpFailures kind rather than thrown. recordedMessagesClient and fakeMcpClientFactory pass their own contracts. The package also ships golden fold tests (idempotent open, a final superseding deltas, enrich never downgrading content, terminal status never regressing, a notice after turn_ended, seq gaps, foreign prefixed types, extend-collapsed deltas, rows from older registry versions) and exhaustiveness fixtures for every closed set.
- **Lineage**:
  - mobile-code `daemon/src/sessions/driver/types.ts`, `shared/src/session-model.ts`: kept outcome-as-value, closed refusals, announced capabilities, `settings{pending}`, rows keyed by native id, and Codex's offered list. Fixed: 33 product commands became 5, and 20 observation arms became 13 neutral ones. Codex tools no longer use Claude names. Store positions stay out of the contract.
  - timetracking `src/app/agent/session.ts`, `questions.ts`: kept one replayable stream with product events interleaved, and option snapshots that validate answers. Fixed: deltas were unkeyed, and product arms sat in the agent union.
  - nestfinder `packages/sdk/src/agent-wire.ts`, `apps/agent/src/events.ts`: kept keyed deltas beside finals, and turn context. Fixed: `agent.summary` and `ui.notify` are now product types under the app's prefix.
- **Not included**: seq and timestamp stamping (event-log); delta coalescing (agent-sessions); store positions and revisions; product arms; hook bindings (Claude backends take per-turn hook functions); a blob seam (images travel inline until a consumer needs one); a string-keyed native command arm (each backend has typed extensions instead); a generic `WireFailure` type (result owns it; this package names its own shape MessagesWireFailure).

### cli-pin

- **What it is**: one implementation that installs and resolves the exact CLI version recorded in a backend package's pin.json. The pin holds an exact npm spec and an entry path for each platform. A bump is a package release. Nothing falls back to another version or to PATH. The default cache root is <cache>/cli-pin from base/paths; an explicit `--cache <dir>` or cacheRoot outside the keel roots (for example /opt/agent-cli in an image build) is a caller override.
- **Public surface**:
```ts
export const PLATFORMS = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"] as const;
export const PinSchema: z.ZodType<Pin>;   // tool, version (x.y.z), registry, upstream?, platforms{spec, entry, tarballIntegrity, files{sha256}},
                                          // unverifiedPlatforms, artifacts (vendored schema, contract.json => sha256), limits/risk notes are not here
export const PinFailures: Failures<{ missing: {}; unsupported_platform: {}; mismatch: { file: string; expected: string; found: string };
  install_failed: {}; contended: {} }> = defineFailures({ missing: z.object({}), unsupported_platform: z.object({}),
  mismatch: z.object({ file: z.string(), expected: z.string(), found: z.string() }), install_failed: z.object({}), contended: z.object({}) });
export interface PinRef { pinFile: URL }
export interface Installed { bin: string; dir: string; version: string }
export interface CacheOptions { cacheRoot?: string /* default <cache>/cli-pin from base/paths */; platform?: Platform; fetch?: FetchLike; logger?: Logger }
export function readPin(ref: PinRef): Pin;                                  // InvariantError on a malformed file (packaging bug)
export function resolvePinned(ref, o): Result<Installed, PinFailure>;      // sync, no network, hashes every file
export function ensurePinned(ref, o): Promise<Result<Installed, PinFailure>>;   // installs only if missing; never overwrites a mismatch
export function installPinned(ref, o & { force?: boolean }): Promise<Result<Installed, PinFailure>>; // file-lock, stage, verify, writeFileAtomic rename
export function verifyArtifacts(ref, root: URL): Result<void, PinFailure>;
export function planPrune(entries, keep): PruneEntry[];                     // pure
export function prunePins(o): Promise<Result<{ removed: string[] }, PinFailure>>; // only when every kept pin resolves
export function hashRelease(o): Promise<Pin["platforms"]>;                 // pin-bump step
// bin keel-pin ensure|verify|path|prune|hash --from <backend package> [--cache <dir>] [--platform p] [--force]
```
- **Depends on**: base (FetchLike, paths), result, log, file-store (writeFileAtomic, quarantine), file-lock, zod.
- **Injected seams**: fetch, cacheRoot, platform, logger.
- **Conformance kit**: tests run against a fake registry built on base/testing/fetch serving fixture tarballs. They check that a bad tarball integrity aborts before extraction, that one mismatched file leaves the cache untouched, that concurrent installers converge under file-lock, that no mismatch is overwritten without force, and that prune keeps everything while any pin is missing. A further test checks that every pin.json in keel parses with real records for linux-x64, linux-arm64 and darwin-arm64.
- **Lineage**:
  - mobile-code `daemon/vendor/CLAUDE_PIN`, `CODEX_PIN`, `daemon/src/claude-bin.ts`, `codex-bin.ts`, `pin-install.ts`, `pin-prune.ts`, `scripts/install-claude.sh:120`, `install-codex.sh:229-282`: kept Codex's per-platform record, the integrity check before extraction, hashed companion binaries, stage-and-swap, no PATH fallback and the pure planPrune. Fixed: two resolvers and two scripts become one. The npm naming difference is now data. The legacy fallback chain, the product cache namespace, the product-prefixed env switches and bash pin parsing are gone. linux-x64-musl is dropped.
- **Not included**: a runtime override or enforcement switch (probe tooling takes a candidate binary through its own flag); auto-update; linux-x64-musl (Codex's linux-x64 package is already musl).

### agent-stdio

- **What it is**: the process seam shared by the CLI backends. The root is neutral: minimal stream interfaces, NDJSON framing that never throws, one generation-scoped correlator, a child-environment builder and the ConfigDirs and ChildFs types. The ./node subpath binds Spawner to proc's process-group spawn and kill. Credentials travel on extra file descriptors, never in env. Wrapping for a uid split, a reaper or a container exec stays in wrapSpawner, which rewrites the SpawnRequest before nodeSpawner calls proc's spawnGroup; proc has no wrapper API.
- **Public surface**:
```ts
// "." (neutral)
export interface TextSink { write(text: string): boolean; end(): void }
export interface TextSource { onData(cb: (text: string) => void): Cancel }
export interface ChildLike { readonly pid?: number; stdin: TextSink; stdout: TextSource; stderr: TextSource;
  onExit(cb: (code: number | null, signal: string | null) => void): void; onGone(cb: (e: Error) => void): void; kill(s?: "SIGTERM" | "SIGKILL"): void }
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
export function buildChildEnv(o: { from: Readonly<Record<string, string | undefined>>; pass: readonly string[]; set?; drop? }): Record<string, string>;
export interface ChildFs { readText(path: string): Promise<string | undefined>; list(dir: string): Promise<{ name: string; mtimeMs: number }[]> }
export interface ConfigDirs { fresh(key: string): Promise<{ path: string; remove(): Promise<void> }>; sessionsStore: string; resolveHome(): string }
// "./node": nodeSpawner (proc spawnGroup with extraFds, killGroup), nodeChildFs, spawnerChildFs(spawner, {clock, timeoutMs})
// "./testing": spawnerContract, describeSpawnerConformance(make, api)
// "./testing/spawner": createReplayChild(lines, dialect), createReplaySpawner(pick), RecordedLine, ReplayDialect
```
- **Depends on**: agent-contract (Settled, types), base, result, log, proc (./node only); contract-kit in ./testing only.
- **Injected seams**: Spawner (owned here), ChildFs, ConfigDirs, Clock, IdSource.
- **Conformance kit**: spawnerContract checks that exit fires once, that a group kill reaps grandchildren, that extraFds arrive and are then closed, that EPIPE surfaces as onGone, and that a wrapper's async step runs before the spawn. Correlator cases: a timeout becomes `timeout`, a stale generation is refused, and closeAll settles every entry as `not_running`. Framing cases: UTF-8 split across chunks, malformed lines, a partial last line. A missing file returns undefined in ChildFs, and nodeChildFs agrees with spawnerChildFs. The replay spawner blocks on send slots until the client fills them, and it remaps client-minted ids through each backend's dialect.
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
  noteSend(clientId: string, content: Part[], meta?: Record<string, Json>): AgentEventBody[]; // authors the prompt item
  push(frame: ClaudeFrame): AgentEventBody[];   // api_retry => notice retrying; session_writes_lost => notice storage_loss
  settle(reason: "exited" | "interrupted"): AgentEventBody[];
}
export function createClaudeFold(o: { idleGatedTurns: boolean; ids: IdSource; redact?: (text: string) => string }): ClaudeFold; // default log/redact
export const CLAUDE_TOOLS: readonly ToolRef[];
export const KNOWN_REASON_TYPES: Readonly<Record<string, Risk>>;  // risk tiers travel with the pin; unknown reason => decision
export function classifyRisk(reasonType?: string, classifierApprovable?: boolean): Risk;
export const POLICY_BYPASSING_SETTINGS: readonly string[][];
export function findPolicyBypass(settings: Json | undefined): string[] | undefined;
export function requestFromCanUseTool(f: ControlRequestFrame): AgentRequest; // AskUserQuestion => question, Question.id = index
export function askUserQuestionAnswer(input: Json, answers: AnswerDecision["answers"]): Json; // AnswerDecision from the agent-contract root; keys by question text, values via joinAnswer
export const ASK_LIMITS: AskLimits;             // the value; the AskLimits type is agent-contract's; pinned AskUserQuestion bounds, re-checked at each bump
export interface ClaudeControlMap { /* generated per pin from contract.json */ }
export function controlRequest<S extends keyof ClaudeControlMap>(requestId: string, subtype: S, payload: ClaudeControlMap[S]["req"]): Json;
export function permissionResponse(requestId: string, d: Decision, originalInput: Json): Json;
export function userMessage(content: Part[]): Json;
export function parseInitializeReply(r: Json): { models: string[]; permissionModes: string[]; efforts: string[] };
```
- **Depends on**: agent-contract (including AnswerDecision and the AskLimits type), base (IdSource), log (./redact), zod.
- **Injected seams**: IdSource, redact.
- **Conformance kit**: golden fold tests run over every recorded scenario of both Claude backends, each at its own version. The output must pass checkEventInvariants, and each assistant block must yield exactly one item keyed `message.id#index`. A retry or lost-write after result must produce a notice without reopening the turn. Table tests cover KNOWN_REASON_TYPES, findPolicyBypass at any depth, askUserQuestionAnswer (multi-select and other text) and ASK_LIMITS against contract.json. A generation test checks ClaudeControlMap against the committed contract.json.
- **Lineage**:
  - mobile-code `daemon/src/sessions/event-map.ts`, `control.ts`, `control-response.ts`, `session-model/fold.ts`, `bypass-policy.ts`, `docs/research/54-engine-settings-adoption.md`: kept items keyed by message.id plus index, tool results keyed by tool_use_id, the prompt row authored at stdin write, risk tiers from decision_reason_type, and the denyInsteadOfPrompting finding. Fixed: the mapping was shaped by a product event type, and control.ts imported product intents. The cycle with engine.ts is cut.
  - timetracking `session.ts` and `questions.ts`, nestfinder `events.ts` (`createEventMapper`, `Redactor`): kept the same message mapping, question parking and content redaction. Fixed: three mappers of one wire shape become one, with no redaction patterns of its own.
- **Not included**: the JSONL transcript schema (agent-claude-cli, next to its pin); hook, task and workflow output shapes (product concerns, read from native); any dependency on ask; the AskLimits type (agent-contract owns it; this package owns only the ASK_LIMITS value).

### agent-sessions

- **What it is**: a neutral session manager for any AgentBackend, addressed by app `key`. It starts sessions lazily with resume and mints a handle when the backend allows it. It runs the required policy before the app sees a request and fills per-turn input when a send leaves the queue. It queues sends when the backend has no native queue, coalesces deltas, writes through a per-key event-log sink, restarts after a crash through base `retry` under the `restart` policy, and stops idle sessions. `restart.maxAttempts` counts the start attempts after one crash, the first included. ./log-route maps agent bodies to sink operations, and ./http is the one dispatch route.
- **Public surface**:
```ts
export type PolicyVerdict = { verdict: "allow"; scope?: "once" | "session" } | { verdict: "deny"; message: string } | { verdict: "ask" };
export type PermissionPolicy = (req: AgentRequest, ctx: { key: string; cwd: string; settings: Settings }) => PolicyVerdict | Promise<PolicyVerdict>;
export const denyAll: PermissionPolicy;
export function allowTools(sel: readonly ToolSelector[], otherwise: PermissionPolicy): PermissionPolicy;
export function byRisk(map: Partial<Record<Risk, PolicyVerdict>>, otherwise: PermissionPolicy): PermissionPolicy;
export function askFor(kinds: readonly RequestKind[], otherwise: PermissionPolicy): PermissionPolicy;
export function firstOf(...p: PermissionPolicy[]): PermissionPolicy;
export interface SessionStore { load(key: string): Promise<SessionRecord | undefined>; save(key: string, patch: SessionRecord): Promise<void> }
export interface ManagerOptions {
  backend: AgentBackend; policy: PermissionPolicy;                // required, no default
  store: SessionStore;
  sinkFor(key: string): Sink<AgentEventBody>; // app: createSink(log, key, { route: agentLogRoute(...) }); called once per key and cached
  clock: Clock; random: Random; ids: IdSource; logger?: Logger;
  specFor(key: string): StartSpec | Promise<StartSpec>;
  turnFor?(key: string, send: SendCommand, o: { tabId?: string }): TurnInput | Promise<TurnInput>; // at dequeue; replaces send.turn
  requestTimeoutMs: Partial<Record<RequestKind, number | null>>; // null = no timeout; expiry => deny + request_closed expired
  ownsRequest?(key: string, requestKey: string): boolean;        // approval-gate supplies it
  taps?: ((key: string, bodies: readonly AgentEventBody[]) => void | Promise<void>)[]; // budget meter, gate observe, product taps
  idleStopMs: number; readyTimeoutMs: number; restart: BackoffPolicy; maxQueued: number;
  coalesce?: { windowMs: number; maxBytes: number }; onPhase?(key: string, phase: Phase): void;
}
export interface SessionManager {
  dispatch(key: string, c: AgentCommand, o?: { tabId?: string }): Promise<Settled>; // never rejects; owned requests => refused rejected
  ownerRespond(key: string, requestKey: string, d: Decision): Promise<Settled>;    // the owner's path (gate.approve / gate.reject); runs checkDecision;
                                                                                   // refused unknown_request when the request is not open or ownsRequest(key, requestKey)
                                                                                   // is false; approval-gate binds GateOptions.respond to it
  phase(key: string): Phase; setPolicyOverride(key: string, p?: PermissionPolicy): void;
  stop(key: string, graceMs?: number): Promise<void>; shutdown(graceMs: number): Promise<void>;
}
export function createSessionManager(o: ManagerOptions): SessionManager;
export function createDeltaCoalescer(o: { windowMs; maxBytes; clock: Clock; flush(b: AgentEventBody[]): Promise<void> }): { push(b): void; drain(): Promise<void> };
// "./log-route": agentLogRoute({ deltas: "extend" | "publish" } = { deltas: "extend" }): (b: AgentEventBody) => readonly SinkOp<AgentEventBody>[]  // SinkOp from the event-log root
// "./http": DispatchAuthFailures: Failures<{ unauthorized: {}; forbidden: {} }> = defineFailures({...}); type DispatchAuthFailure
//   createDispatchHandler(manager, { authorize(req: Request): Promise<Result<{ key: string; principal: string }, DispatchAuthFailure>>; logger? })
//            : (req: Request) => Promise<Response>
// "./testing": sessionStoreContract, describeSessionStoreConformance;  "./testing/session-store": memorySessionStore()
```
- **Depends on**: agent-contract, event-log (root Sink and SinkOp types), base, result (and ./http), log; contract-kit in ./testing only.
- **Injected seams**: AgentBackend, PermissionPolicy, SessionStore (owned here), `sinkFor(key)` (event-log Sink per key), turnFor, ownsRequest, taps, Clock, Random, IdSource, Logger.
- **Conformance kit**: the manager's own tests use createScriptedBackend on base/testing/clock and cover the following. The policy answers before the app sees a request, and the manager stamps `request_closed.by`. Request timeouts are applied per kind, and null never expires. A failed checkDecision is refused rejected. The FIFO is used only when midTurnSend is none, survives a failed turn and is bounded. withdraw works, turnFor runs at dequeue, and an unsupported per-turn field is refused unsupported. A minted handle is saved before start. A crash settles open items, requests and the turn before restart. auth_required, engine_mismatch and spec_rejected are never retried. Idle stop is followed by a resume. A rejected append stops the session. A respond to an owned request outside ownerRespond is refused rejected, and ownerRespond for a request that is not open or not owned is refused unknown_request. sinkFor is called once per key. The manager registers `sinkFor(key).beforeWrite(() => coalescer.drain())` on first use of a key and cancels it on stop(key). The coalescer drains in that hook before any write to the scope it did not originate, and drain resolves only after the flushed write has landed, so a delta never lands after a request_open it preceded. Taps run after their bodies' write has landed. sessionStoreContract runs against any app store.
- **Design notes**: in extend mode the route writes item_delta as an extend on key `<itemId>/<channel>`, field `text`. item_final becomes an append plus a remove of that key, and everything else is appended. In publish mode, deltas go through EventLog.publish without a seq, and the fold sees only finals. The default is extend, and galley uses extend. The coalescer bounds the write rate. The manager calls sinkFor once per key and caches the Sink. On first use of a key it registers `sinkFor(key).beforeWrite(() => coalescer.drain())` and cancels that hook on stop(key). drain resolves after the flushed write lands, and taps run after the write of their bodies has landed. The dispatch handler validates DispatchRequest, calls authorize and passes tabId to turnFor. It answers 200 with Settled. Otherwise it answers ErrorBody: 400 invalid (a DispatchRequest that fails the schema), 401 unauthorized, 403 forbidden, or 409 shutting_down (the manager is shutting down). The app's authorize maps auth's unauthenticated and ambiguous_auth to unauthorized, and wrong_audience and no_access to forbidden. Hono mounts it directly, and node:http mounts it through http-guard/node toRequest.
- **Lineage**:
  - timetracking `src/app/agent/session.ts:280-357`, `questions.ts`: kept the per-thread FIFO that survives a failed turn, the resume id re-captured on every init, and questions that wait without limit (now `question: null`). Fixed: an allow-everything canUseTool becomes a required policy, and the per-turn rebuild becomes turnFor.
  - nestfinder `apps/agent/src/turn.ts:186-330`: kept fresh per-turn instructions, a bounded shutdown and approval expiry. Fixed: options assembled inline in one route become turnFor plus the dispatch handler.
  - mobile-code `daemon/src/sessions/bypass-policy.ts`, `session-model/coalesce.ts`, doc 40 §2.1: kept unknown reasons treated as asks, open rows settled as aborted after a crash, the per-session override and the measured coalescing window. Fixed: risk now sits on the request, and coalescing has one owner. Resume with backoff and idle stop are new.
- **Not included**: a default policy (an explicit one is required); seq stamping and persistence (event-log); a boot restore queue (the app dispatches the keys it wants warm); exclusivity across keys (an app rule); Postgres stores (written in galley against sessionStoreContract, lifted out when a second app needs one).

### mcp-kit

- **What it is**: the one MCP layer. It implements agent-contract's McpClientFactory for stdio and http servers, and agent-messages uses it. serveInprocTools exposes InprocTool[] as an MCP server over Streamable HTTP (on Request/Response) or stdio. This is the path for in-process tools on a backend that cannot serve them through mcp_message, and the same tool code then runs on every backend. It also ships the bounded stdin-EOF exit with a watchdog that plugin MCP servers need.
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
- **Injected seams**: connectors, Spawner, FetchLike, Clock, Random, Logger.
- **Conformance kit**: runs agent-contract's mcpClientFactoryContract against createMcpClientFactory with both connectors, through describeMcpClientFactoryConformance with contract-kit's vitestApi. A loopback round trip runs serveInprocTools against the http connector. exitOnStdinEnd is tested with a fake clock and a fake stdin.
- **Lineage**:
  - the platform repository's MCP servers (spawnWatchdog): kept the bounded EOF exit and the detached SIGKILL watchdog. Fixed: drifting copies and one unbounded variant become one.
  - timetracking `tools.ts:804`, nestfinder in-process app tools: kept one tool definition with per-turn context. Fixed: tools no longer depend on one SDK's in-process server.
- **Not included**: pid locks and persistent browser profiles for MCP servers (file-lock and browser own them); start.sh bootstrap (plugin code); McpServerSpec and InprocTool (agent-contract owns them); the McpClientFactory contract and fake (agent-contract/testing owns them).

### agent-conformance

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

- **What it is**: an AgentBackend that drives the interactive Claude Code CLI over stream-json as a long-lived process under the login the operator has already set up in the CLI on their own machine, for personal use; products use the API-key backends. It ships its own pin.json and contract.json. Each restrictive isolation flag is enabled only once the probe has proven it, and in-process tools are served through mcp_message once that is proven. History reads through a persistent sessions store, and power specific to the CLI goes through a typed control client.
- **Public surface**:
```ts
export const pin: PinRef;                                     // this package version == this CLI version
export function ensureEngine(o: CacheOptions): Promise<Result<Installed, PinFailure>>;
export interface ClaudeCliOptions {
  cacheRoot?: string; spawner: Spawner; configDirs?: ConfigDirs; fs?: ChildFs;
  settings?: Json;                                            // policy-bypassing keys => spec_rejected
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
export function buildArgv(spec: StartSpec, o: Pick<ClaudeCliOptions, "settings" | "stream">): string[]; // restrictive flags only
export function resolveHome(env: Readonly<Record<string, string | undefined>>): string;              // CLAUDE_CONFIG_DIR or ~/.claude
export function createConfigDirs(o: { root: string; sessionsStore: string; env }): ConfigDirs;        // default under <state>/agent-claude-cli/
// "./testing": scenarios, claudeDialect, conformance (make + spec per role)
// "./probe": bins keel-claude-probe [--candidate <bin>] [--snapshot] [--isolation] [--limits], keel-claude-record <role>;
//            probeContract(o): Promise<ContractSnapshot>  // ContractSnapshot from agent-contract/testing/snapshot
//            unsafeRawControl(session, subtype, payload)   // probes only
```
- **Depends on**: agent-contract, agent-claude-wire, agent-stdio, cli-pin, base, result, log; agent-conformance (dev), contract-kit (dev).
- **Injected seams**: Spawner, ConfigDirs, ChildFs, rawTap, entrypoint, Logger.
- **Conformance kit**: passes backendContract through claudeDialect, with a recorded scenario for every role, run by describeBackendConformance with contract-kit's vitestApi. In resume_after_idle_stop the fresh dir is deleted and resume works through the sessions-store link. mint_handle uses `--session-id`, and inproc_tool is excused until the probe proves mcp_message. Argv snapshots cover every isolation choice, including inherit values, which emit no flag. keel-claude-probe diffs contract.json, whose sections are control subtypes, catalog, enums, reason types, isolation, limits and ask limits. The drift gate runs in the package's dev tests through agent-conformance/snapshot checkSnapshot. capabilities.isolation lists only the proven restrictive values. capabilities.limits is `['maxTurns']` once the maxTurns probe passes at the pin, and `[]` before that. Drift tests check that the pin, fixture and contract versions are equal and that CLAUDE_TOOLS covers the probed catalog.
- **Lineage**:
  - mobile-code `daemon/src/sessions/claude-process.ts:81-97,243-346`, `engine.ts`, `driver/claude/*`, `daemon/vendor/CLAUDE_CONTRACT.json`, `scripts/probe-cc.mjs`, `.claude/skills/cc-pin-bump`, `native-homes.ts`: kept the interactive stream-json session, `--session-id` and `--fork-session`, bounded async control, the native queue, a probe and fixtures at every bump, and no fallback. Fixed: interactive sessions had no isolation, and isolation is now chosen per field. Product env is gone. The control client is typed. The routine branch's `--max-turns` gets a keel path through the limits probe, and the native-home lookup becomes resolveHome.
  - nestfinder `turn-config-dir.ts`, `options.ts`, `spawn.ts`, `child-sessions.ts`: these SDK-only lessons apply to the CLI through ConfigDirs, ChildFs and wrapSpawner.
- **Not included**: `-p` mode; the prompt-delivery journal (product work); maxBudgetUsd until probed; `--worktree` (no neutral consumer); hook helpers (backends expose only rawTap and settings).

### agent-claude-sdk

- **What it is**: an AgentBackend over the Claude Agent SDK, used for production with API keys. Each turn is one resumed query, and the streaming-input prompt is held open until the session reports idle. Per-turn input and hooks apply on every turn. canUseTool becomes a request, and in-process tools are served through createSdkMcpServer. It is pinned by an exact SDK dependency, and an OAuth-format token is refused at start.
- **Public surface**:
```ts
export interface ApiKeyCredential { kind: "api_key"; read(): Promise<string> } // OAuth-format => session_exited auth_required
export interface TurnHookContext { key: string; turnId: string; context?: TurnInput["context"] }
export interface ClaudeSdkOptions {
  credential: ApiKeyCredential; query?: typeof sdkQuery;
  history?: { listSessions: typeof listSessions; getSessionMessages: typeof getSessionMessages }; // run as the child uid
  spawner?: Spawner; configDirs?: ConfigDirs; settings?: Json;
  hooks?(turn: TurnHookContext): Options["hooks"];   // built per turn, typed by the pinned SDK
  interruptFallbackMs?: number;                       // default 10_000, then abort
  logger?: Logger;
}
export function createClaudeSdkBackend(o: ClaudeSdkOptions): AgentBackend;
export const ENGINE: { name: "claude-agent-sdk"; version: string; cliVersion: string };
// "./testing": createRecordedQuery(fixture: URL), conformance
```
- **Depends on**: agent-contract, agent-claude-wire, agent-stdio (Spawner, ConfigDirs), base, result, log, @anthropic-ai/claude-agent-sdk (exact); agent-conformance (dev), contract-kit (dev).
- **Injected seams**: query, history readers, Spawner, ApiKeyCredential, ConfigDirs, per-turn hooks, Logger.
- **Conformance kit**: passes backendContract with recorded queries, run by describeBackendConformance with contract-kit's vitestApi. It announces midTurnSend none, persistentProcess false, perTurn of systemPromptAppend, tools and context, mcpTransports of stdio, http and inproc, and history true. Settings come back pending until the next turn. session_ready is re-emitted when the handle changes. An unknown resume handle exits spec_rejected. per_turn_input narrows for one turn and then restores. A drift test at each SDK bump re-runs the fold goldens and checks limits against the pinned Options.
- **Lineage**:
  - nestfinder `apps/agent/src/turn-runner.ts`, `options.ts:164-213`, `turn.ts:186-330`: kept the idle-gated turn end, interrupt with an abort fallback, usage from the last result, settingSources [] with strict MCP, and per-turn hooks. Fixed: hard-coded bypassPermissions is replaced by the policy.
  - timetracking `session.ts`, `sdk-options.ts:48-55`, `tools.ts:804`: kept AskUserQuestion parked through canUseTool and the in-process server. Fixed: it no longer points at an auto-updating user CLI; only the SDK's bundled CLI is used.
- **Not included**: subscription or OAuth credentials; cli-pin (the SDK ships and verifies its own CLI).

### agent-codex

- **What it is**: an AgentBackend that drives `codex app-server` over JSON-RPC on stdio, with one owner process per thread and the experimental API always on. It ships its own pin.json covering companion binaries and one vendored schema. It also holds zod schemas for the subset in use (checked against that schema), a fold to events, a risk table with the pin, captures and probes, and an RPC client generated from the schema.
- **Public surface**:
```ts
export const pin: PinRef;
export function ensureEngine(o: CacheOptions): Promise<Result<Installed, PinFailure>>;
export interface CodexOptions { cacheRoot?: string; spawner: Spawner; fs?: ChildFs; rpcTimeoutMs?: number; maxHeldSends?: number /* 8 */;
  logger?: Logger; rawTap?(msg: Json, dir: "in" | "out"): void }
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
- **Depends on**: agent-contract, agent-stdio, cli-pin, base, result, log, zod; agent-conformance (dev), contract-kit (dev).
- **Injected seams**: Spawner, ChildFs, rawTap, Logger.
- **Conformance kit**: passes backendContract with replayed captures, run by describeBackendConformance with contract-kit's vitestApi. Start is a synchronous mint with the handshake inside, and sends are held meanwhile. midTurnSend is steer. liveSettings is false, so settings come back pending. Usage comes without cost. outputDelta becomes a tool_output delta. availableDecisions becomes `offered`. Rate-limit updates and willRetry errors become notices. Fork uses thread/fork and history uses thread/items/list. mcpTransports are stdio and http. Async question ids map onto Question.id, with asyncAnswerKey distinguishing repeated wording. The protocol test validates every schema against the vendored schema hashed in pin.json, and the drift tests cover the generated maps and CODEX_TOOLS. The contract-snapshot drift gate runs in the package's dev tests through agent-conformance/snapshot checkSnapshot.
- **Lineage**:
  - mobile-code `daemon/src/sessions/driver/codex/{rpc,protocol,vocabulary,controls,session-driver,orchestrator,history,async-questions}.ts`, `session-model/codex-fold.ts`, `daemon/vendor/CODEX_PIN`, `CODEX_CONTRACT.json`, `.claude/skills/codex-pin-bump`: kept shape-classified NDJSON, generation-scoped answers, synchronous mint with held sends, steer, one owner per thread, explicit offered decisions and strict schemas. Fixed: the 3765-line driver kept only the thread, turn, item and request protocol, and product methods use the typed client. Tools stop impersonating Claude names. The experimentalApi switch and the dual schemas are removed.
- **Not included**: Codex-only slash operations in the neutral union (typed client instead); non-experimental initialisation; peer delivery, directive hooks and prompt suggestions (mobile-code product).

### agent-messages

- **What it is**: an AgentBackend over the plain Messages API with no engine process. It runs the tool loop over the same McpServerSpec every backend receives. In-process tools run directly, and stdio or http servers go through an injected McpClientFactory. The policy is asked before each tool call, and an injected ModelStepMeter can reserve and charge each model step. Question requests are built with ask.parseAsk. The exact conversation lives in an injected store, because no engine holds it.
- **Public surface**:
```ts
export interface ConversationStore {                   // API message params verbatim, never redacted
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
- **Conformance kit**: passes backendContract with recorded streams from agent-contract/testing/messages-client recordedMessagesClient. Announced isolation is exactly what it enforces: the tool catalog is the connected tools narrowed by selectors, only strict servers exist, and systemPromptAppend is honoured. settingSources and plugins are trivially honoured, env is listed only when the factory applies it, and writeFence is never listed. A policy deny becomes a tool_result error. A meter refusal ends the turn failed. afterResponse is awaited before any tool runs. Resume rebuilds the request byte for byte from the store.
- **Lineage**:
  - Designed new.
- **Not included**: sub-agents, hooks, compaction and permission modes (the API has none, and capabilities say so); non-Anthropic request shapes; a MessagesClient fake of its own (agent-contract/testing/messages-client owns it).

## Vocabulary shared with other domains

Defined here and imported elsewhere:
- **agent-contract** root: AgentEventBody, AgentCommand, Settled, Outcome, AgentRequest, Decision, AnswerDecision, Question, AskLimits, DecidedBy, Settings, Part, Usage (with its documented semantics), ToolRef, ToolSelector, TurnInput, InprocTool, McpServerSpec, StartSpec, Capabilities, AgentBackend, every closed set, agentEventTypes, checkSpec, checkDecision and joinAnswer. These are used by ask, approval-gate, model-budget, structured-call, chat-state, chat-ui, agent-view and app-shell.
- **agent-contract/transcript**: LoggedEvent (`LogRow<AgentEventBody>`), Transcript (with offers) and applyEvents, used by chat-state.
- **agent-contract/messages**: MessagesClient, MessagesFailures, MessagesFailure, MessagesWireFailure, ModelStepMeter, McpClientFactory and McpFailures, plus the ./testing contracts (messagesClientContract, mcpClientFactoryContract) and fakes (recordedMessagesClient, fakeMcpClientFactory). llm-client and mcp-kit implement them, and structured-call, model-budget/agent and agent-messages consume them.
- **agent-contract/testing/snapshot**: ContractSnapshot, SnapshotDiff, diffSnapshot and formatDiff, used by the backends' ./probe subpaths and agent-conformance.
- **agent-contract/wire**: DispatchRequest and SettledSchema, used by chat-state httpTransport.
- **agent-sessions**: PermissionPolicy and its combinators, SessionManager (including ownerRespond and the ownsRequest option for approval-gate), requestTimeoutMs per kind for ask's suspend mode, agentLogRoute, DispatchAuthFailures and createDispatchHandler.
- **agent-claude-wire**: ASK_LIMITS, the default limits for apps that copy Claude's ask tool.
- **mcp-kit**: createMcpClientFactory and serveInprocTools.

Imported from other domains:
- base: Json, Cancel, Clock, every, Random, IdSource, BackoffPolicy, backoffDelay and retry, KeyedLane, withTimeout, FetchLike, ./paths keelPaths, and the fakes in base/testing.
- result: Result, defineFailures, InvariantError, and ./http ErrorBody with toErrorBody.
- log: Logger, and ./redact (the only redaction).
- event-log: defineEventTypes, EventTypeRegistry (with parseStoredBody), Sink (with beforeWrite) and SinkOp from the root; LogRow from ./feed.
- contract-kit: Contract, runContract, vitestApi and nodeTestApi (the backends and mcp-kit import vitestApi as a dev dependency to run the describe*Conformance wrappers).
- guards ./snapshot: compareSnapshot, used only by agent-conformance.
- proc: group spawn and kill. file-store: writeFileAtomic. file-lock: install locks.
- ask: parseAsk, used by agent-messages.

Event types: the 13 agent arms have bare names and are registered first, in agent-contract. The fold ignores the `log.`, `ask.`, `proposal.` and `ui.` prefixes and every app prefix.

## Measurements before choices are final

- **Isolation at the Claude pin** (`keel-claude-probe --isolation`). Run the interactive stream-json CLI in a throwaway HOME seeded with a user CLAUDE.md, a hook, a plugin and an MCP server. Verify from the init frame, get_settings and behaviour that `--setting-sources ''`, `--tools`, `--strict-mcp-config`, `--append-system-prompt` and the write fence each take effect. Also verify that every tool that is available but not auto-approved raises can_use_tool under a deny-all policy (`--tools` versus `--allowedTools`). A value that fails stays out of capabilities.isolation, and restrictive specs that depend on it are rejected until it passes.
- **mcp_message in-process tools** on the interactive CLI: routing, cancellation on interrupt, and behaviour across resume. If this fails, an app serves InprocTool through mcp-kit serveInprocTools on loopback http.
- **maxTurns at the pin** in interactive mode. If it passes, limits becomes `['maxTurns']`, which serves mobile-code's routine generation.
- **Handles**: `--session-id` with `--resume` and `--fork-session`. Confirm that a minted handle equals the init session_id and that a fork yields a new one. If not, mintHandle and fork stay false.
- **Resume after idle stop** with the fresh dir removed, once under the uid split with spawnerChildFs. A failure means ConfigDirs must keep dirs until the session is dropped.
- **Cold-resume latency** from spawn to session_ready, for 50-turn and 500-turn sessions. The result sets the first app's idleStopMs.
- **Delta volume on the SDK** with partial messages, compared with the CLI baseline (391 deltas coalesced to about 119 writes), and extend-write rate against the event-log NOTIFY budget. This confirms the coalescer window and maxBytes. If the rate is too high, galley switches the route to `publish` without code changes.
- **Mid-turn sends**: two sends during a turn map back to both clientIds on the CLI, and Codex steer is checked the same way.
- **Codex**: offered decisions with and without decline, rate-limit notices and willRetry errors at the pin.
- **Pin install in an image build**: time, size, per-platform resolution and concurrent-install convergence for codex on linux-x64 and linux-arm64.
- **Crash-resume loop** on the replay fake and once on the real CLI: settle events, backoff schedule and stable item ids.
- **Claude JSONL history**: re-run the wire-to-file join at the current pin before readHistory is enabled.

## Open decisions

None are specific to this domain. The backend choices are settled: the CLI backend serves single-operator personal use; nestfinder uses the SDK with an API key. agent-claude-sdk refuses OAuth tokens. galley's API-key path is the Agent SDK first and agent-messages later, and agent-codex follows both Claude backends. Risk tiers travel with the pin. Publication of wave 4 and later waits on keel's release workflow, which this domain does not own.
