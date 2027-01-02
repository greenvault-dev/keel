# AI and automation

This domain provides the parts of model-driven applications that sit above the agent runtime. It covers questions to a person that may wait across restarts, approval of effects the agent proposes, accounting for money spent on model calls, a streaming LLM HTTP client, one-shot and batched structured calls, rubric judging, a local embedding sidecar, and metrics for rates and recorded conversations. Its packages build on agent-contract and do not run in parallel with it: a live question is an agent request, and an in-turn approval is keyed by the runtime's requestKey. Every edge fails closed. Expected failures are `Result` values declared with `defineFailures`. Money is held as integer micro-units. Approval tokens are minted only by the gate. Pure parts never import Node, a database or a browser engine. Browser automation and PDF rendering are in the `browser` package (interaction drivers).

## Packages

| Package | Layer | Wave | Purpose |
|---|---|---|---|
| metrics | core | 1 | Rates with intervals and comparisons, expected ranges, and silences, waits and outcomes of recorded conversations. |
| ask | core | 5 | Question rules: AskInput parsing, the app-defined ask tool, ./form card state and ./suspend questions answered across restarts. |
| approval-gate | core | 6 | Approval of agent-proposed effects: frozen, hashed, editable proposals, a closed status machine, gate-minted approvals and ownsRequest for in-turn kinds. |
| model-budget | core | 8 | Model-call accounting: dated price tables, integer money, reserve and settle, an idempotent ledger over nested pools, per-turn and per-step meters. |
| llm-client | adapter | 8 | Streaming Anthropic Messages client implementing MessagesClient (failures are agent-contract MessagesFailures) with classified retries and Retry-After. |
| embeddings | adapter | 8 | Local ONNX text-embedding sidecar with a pinned, verified model, and the one client, which refuses any other model or dimension. |
| structured-call | core | 9 | Isolated or batched model calls returning schema-validated values under a limiter, a deadline, classified retries, a model allow-list and budget holds. |
| judge | core | 10 | Rubric scoring with a score gate, and fail-closed classification, on structured-call. |

All packages are TypeScript, ship compiled ESM with `.d.ts`, take zod 4 as a peer, and take `result`, `base` and `log` as caret peers. metrics takes only `result`, and zod for its schemas. Each package records `keel.layer` and a per-subpath `keel.platforms` map. Every package accepts `logger?: Logger` from `log` and gets time, randomness, ids and fetch from `base`. None of them reads `Date.now`, `Math.random`, `setTimeout`, `fetch` or `process.env` outside a `./node` or system entry.

The workspace includes ask, approval-gate, model-budget, llm-client and embeddings. Publication is pending.

### ask

- **What it is**: The question contract beyond what the engines provide natively. It covers the app-defined ask tool (input schema, first-broken-rule refusals, request shape), the text the model reads for an answer, and the pure card form state, which on submission yields a Decision that passes `checkDecision`. It also has a suspend mode. A suspended question is a product event in the app's log: it outlives the turn and the process and is answered by the person's next send. That send carries the answer in its `meta`, and `askCloser`, run as an agent-sessions tap on the server, writes `ask.closed` when the answering prompt lands. The log is the only record that the question is still open.
- **Public surface**:
```ts
import type { AgentRequest, AgentCommand, AgentEventBody, AnswerDecision, AskLimits, DecidedBy, InprocTool, Question } from "agent-contract";
import type { EventTypeRegistry, Sink } from "event-log";  import type { LogRow } from "event-log/feed";
import type { Result, Failures, FailureOf } from "result";  import type { IdSource, Json } from "base";  import type { Logger } from "log";
// "." neutral
export declare const AskFailures: Failures<{ not_an_object: {}; no_questions: {}; too_many_questions: { got: number; max: number };
  blank_question: { question: number }; duplicate_question: { question: number }; too_few_options: { question: number };
  too_many_options: { question: number; got: number; max: number }; blank_label: { question: number; option: number };
  duplicate_label: { question: number; option: number }; too_long: { question: number; option?: number; max: number } }>;
export type AskFailure = FailureOf<typeof AskFailures>;
export declare function askInputJsonSchema(limits: AskLimits): Json;
export declare function parseAsk(input: unknown, limits: AskLimits): Result<Question[], AskFailure>; // first broken rule; ids = indexes
export type RefusalTexts = { readonly [K in AskFailure["kind"]]: (f: Extract<AskFailure, { kind: K }>) => string };
export declare function refusalMessage(f: AskFailure, texts: RefusalTexts): string;
export declare function askRequest(requestKey: string, qs: readonly Question[], o: { allowOther: boolean; itemId?: string; title?: string }): AgentRequest;
export declare function answerForModel(qs: readonly Question[], d: AnswerDecision): Json; // joins via agent-contract joinAnswer; "#<i> <text>" on repeats
export declare function closedForModel(how: "cancelled" | "expired"): Json;
// "./suspend" neutral
export type AskEventBody =
  | { type: "ask.posted"; askId: string; questions: Question[]; allowOther: boolean; title?: string }
  | { type: "ask.closed"; askId: string; how: "answered" | "cancelled" | "superseded"; decision?: AnswerDecision; by: DecidedBy; actor?: string };
export declare const askEventTypes: EventTypeRegistry;               // defineEventTypes({ prefix: "ask.", version: 1, types })
export declare function suspendingAskTool(o: { name: string; description: string; limits: AskLimits; texts: RefusalTexts; note: string; allowOther?: boolean; title?: string;
  ids: IdSource; keyOf(ctx: { context?: Record<string, Json> }): string; sinkFor(key: string): Sink<AskEventBody> }): InprocTool; // awaits the write
export interface OpenAsk { askId: string; questions: Question[]; allowOther: boolean; title?: string; postedSeq: number }
export declare function openAsks(rows: readonly LogRow<unknown>[]): ReadonlyMap<string, OpenAsk>; // reads only "ask." via askEventTypes.parseStoredBody; newer supersedes older; a close of an already closed ask is ignored
export declare const AnswerFailures: Failures<{ unknown_ask: {}; invalid_answer: { reason: string } }>;
export type AnswerFailure = FailureOf<typeof AnswerFailures>;
export declare function answerSend(ask: OpenAsk | undefined, d: AnswerDecision, o: { clientId: string; actor?: string; frame(answer: Json): string }):
  Result<{ send: Extract<AgentCommand, { op: "send" }> }, AnswerFailure>; // send.meta = { askId, askAnswer: d, actor? }
/** An agent-sessions tap. For each prompt item_open whose meta has a string askId and an askAnswer that parses as AnswerDecision,
 *  writes { type: "ask.closed", askId, how: "answered", decision: askAnswer, by: "person", actor } through sinkFor(key). */
export declare function askCloser(o: { sinkFor(key: string): Sink<AskEventBody>; logger?: Logger }):
  (key: string, bodies: readonly AgentEventBody[]) => Promise<void>;
// "./form" neutral, serialisable
export const OTHER = -1;
export interface FormState { selections: Record<string, number[]>; other: Record<string, string>; page: number } // keyed by Question.id
export declare const FormStateSchema: z.ZodType<FormState>;
export declare function newForm(): FormState;  export declare function clampPage(page: number, count: number): number;
export declare function choose(s: FormState, qs: readonly Question[], qid: string, option: number): FormState; // single-select advances
export declare function setOther(s: FormState, qid: string, text: string): FormState;
export declare function goTo(s: FormState, page: number, count: number): FormState;
export declare function isAnswered(s: FormState, q: Question): boolean;  export declare function canSubmit(s: FormState, qs: readonly Question[]): boolean;
export declare function toDecision(s: FormState, qs: readonly Question[]): AnswerDecision;   // requires canSubmit, always passes checkDecision
export declare function fromDecision(qs: readonly Question[], d: AnswerDecision): FormState; // read-only replay
```
- **Depends on**: agent-contract (Question, AnswerDecision, AgentRequest, AgentCommand, AgentEventBody, InprocTool, AskLimits, DecidedBy, joinAnswer, checkDecision), event-log (root defineEventTypes, EventTypeRegistry and Sink types; ./feed LogRow), base, result, log (Logger type), zod, contract-kit (./testing only).
- **Injected seams**: AskLimits (the app's bounds; apps that copy Claude's tool shape pass agent-claude-wire's `ASK_LIMITS`), RefusalTexts (the app's language), `sinkFor` (the key's event-log `Sink<AskEventBody>`), `frame` (the app's wording around the answer), IdSource.
- **Conformance kit**: `askContract` in `./testing`, run through `describeAskConformance(make, api)`, holds the fixtures that agent-messages, chat-state and chat-ui run: every failure kind with only the first one reported, an exhaustive RefusalTexts fixture checked with `satisfies`, a property test that `toDecision` on any reachable submittable FormState passes `checkDecision`, goldens for AskInput to Question[], `answerForModel` with repeated question texts, and an out-of-range draft page. Suspend cases: the tool awaits the write and returns a tool error if it fails; `openAsks` over interleaved foreign rows and older registry versions; supersede; `answerSend` refuses an unknown label, or other-text without allowOther, and the ask stays open; `answerSend` sets `send.meta` to `{ askId, askAnswer, actor? }`; `askCloser` over a prompt item_open carrying that meta writes `ask.closed` and `openAsks` drops the ask; a replayed close is ignored; re-folding the rows simulates a restart and the ask is still open.
- **Input and submission**. A question takes `question`, optional `header` and `multiSelect`, and `options` with a label and optional description and preview. Indexes start at zero. Repeated prompts in model output get a one-based position. Single choices advance on a label and stay on the page for Other. A draft can be incomplete, so call `canSubmit` before `toDecision`. A missing open ask yields `unknown_ask`. The app authenticates actor metadata before dispatch.
- **Lineage**:
  - timetracking `src/app/agent/questions.ts`: keeps `{selected[], other?}` answers validated against the snapshot the person saw, a bad answer leaving the question pending, and no timeout. The in-memory registry is replaced by the runtime's request lifecycle (agent-sessions `requestTimeoutMs` null for questions) or by the suspend mode.
  - mobile-code `web/src/chat/core/question-state.ts`, `shared/src/events.ts:1141-1158`: keeps page clamping, single-select advancing and option previews. State is keyed by Question.id, and agent-codex maps `asyncAnswerKey` onto it.
- **Not included**: a second in-memory registry of live questions, because the runtime already parks and validates them. Persisting a live engine request across process death, because a dead CLI cannot take the answer. Claude's AskUserQuestion bounds, which are a pin fact in agent-claude-wire. The answer-join rule, which is agent-contract's `joinAnswer`. The card component, which belongs to chat-ui. Per-answer notes, because the free-text other covers every case seen.

### approval-gate

[Package guide](../../packages/approval-gate/README.md). Use one gate per key, call recover before taking traffic and connect observe as a manager tap. Deferred kinds with an applier claim the effect on approval. The returned run shares its promise and checks the claim before applying. Deferred kinds without one stay approved until consume wins the version check. Approving a partial or resumable interrupted record resumes it. A failed applier defaults to uncertain. SHA-256 covers the stable JSON pair of kind and selected payload.

- **What it is**: Approval of agent-proposed effects. A proposal is frozen and hashed, and a person may edit it before approving. A closed status machine includes `uncertain`, for an effect that may have landed and needs a person to resolve it. An `Approval` token can only be minted by the gate. Deferred kinds apply after the click. In-turn kinds are keyed by the runtime's requestKey and answered by the gate itself through the manager's `ownerRespond`. The gate supplies agent-sessions' `ownsRequest`, so the only way to answer such a request is `gate.approve` or `gate.reject`.
- **Public surface**:
```ts
import type { AgentEventBody, DecidedBy, Decision, InprocTool, Settled } from "agent-contract";
import type { PermissionPolicy } from "agent-sessions";  import type { Clock, IdSource, Json } from "base";
import type { EventTypeRegistry, Sink } from "event-log";
export const PROPOSAL_STATUSES = ["open","approved","applying","done","partial","interrupted","uncertain","abandoned","rejected","superseded","expired","cancelled"] as const;
export declare const TRANSITIONS: { readonly [S in ProposalStatus]: readonly ProposalStatus[] };   // uncertain -> done | abandoned only
export declare function canonicalJson(v: Json): string;  export declare function hashPayload(kind: string, p: Json): Promise<string>; // sha256, WebCrypto
export interface Approval { readonly [brand]: true; proposalId: string; hash: string; origin: "approve" | "resume" | "consume"; actor: string }
export declare function approvalMatches(a: Approval, p: { id: string; hash: string }): boolean; // fields AND module-private WeakSet
export interface ProposalRecord { id: string; key: string; kind: string; mode: "deferred" | "in_turn"; requestKey?: string; payload: Json; edited?: Json;
  summary: Json; hash: string; status: ProposalStatus; version: number; progress?: Json; supersedes?: string; supersededBy?: string;
  expiresAt?: number; by?: DecidedBy; actor?: string; createdAt: number; updatedAt: number }
export type ProposalView = Omit<ProposalRecord, "payload" | "edited" | "version"> & { editable?: Json; edited: boolean }; // carries requestKey
export declare const ProposalStoreFailures: Failures<{ conflict: {}; missing: {} }>;
export type ProposalStoreFailure = FailureOf<typeof ProposalStoreFailures>;
export interface ProposalStore { create(r: ProposalRecord): Promise<void>; get(id: string): Promise<ProposalRecord | undefined>;
  byRequestKey(key: string, requestKey: string): Promise<ProposalRecord | undefined>;
  list(q: { key?: string; status?: readonly ProposalStatus[] }): Promise<ProposalRecord[]>;
  replace(next: ProposalRecord, expectedVersion: number): Promise<Result<void, ProposalStoreFailure>> }
/** status is proposal domain data and is listed in result's README. */
export type ApplyOutcome = { status: "done" | "partial" | "interrupted" | "uncertain"; progress?: Json };
export interface KindSpec<P extends Json> { mode: "deferred" | "in_turn"; schema: z.ZodType<P>; hashInput?(p: P): Json; editable?: boolean; ttlMs?: number;
  precheck?(p: P): Promise<"allow" | "needs_approval" | "refuse">; afterInterrupt?(progress?: Json): "resumable" | "uncertain";
  apply?(p: P, a: Approval, ctx: { progress(x: Json): Promise<void>; signal: AbortSignal }): Promise<ApplyOutcome> }
export declare function defineKind<P extends Json>(k: KindSpec<P>): KindSpec<Json>;
export declare const GateFailures: Failures<{ missing: {}; wrong_status: {}; stale_hash: {}; tampered: {}; expired: {}; forbidden: {};
  conflict: {}; invalid_payload: {}; not_editable: {}; needs_person: {}; too_many_open: {}; unknown_kind: {}; refused_by_kind: {};
  request_gone: {} }>;
export type GateFailure = FailureOf<typeof GateFailures>;
export type ProposalEventBody = { type: "proposal.opened"; proposal: ProposalView } | { type: "proposal.progress"; id: string; progress: Json };
export declare const proposalEventTypes: EventTypeRegistry;          // prefix "proposal.", version 1
export interface GateOptions { store: ProposalStore; kinds: Readonly<Record<string, KindSpec<Json>>>; clock: Clock; ids: IdSource; maxOpenPerKey: number;
  canDecide(actor: string, p: ProposalView): boolean; sinkFor(key: string): Sink<ProposalEventBody>;
  respond(key: string, requestKey: string, d: Decision): Promise<Settled>; // bound to manager.ownerRespond(key, requestKey, d), never to dispatch
  onSettled?(p: ProposalView): Promise<void>; logger?: Logger }
export interface Gate { propose(i: { key: string; kind: string; payload: Json; summary: Json; supersedes?: string }): Promise<Result<ProposalView, GateFailure>>;
  approve(id: string, postedHash: string, actor: string, o?: { edited?: Json }): Promise<Result<{ proposal: ProposalView; run?: () => Promise<ProposalView> }, GateFailure>>;
  reject(id: string, actor: string, message?: string): Promise<Result<ProposalView, GateFailure>>;
  resolve(id: string, actor: string, how: "landed" | "abandoned"): Promise<Result<ProposalView, GateFailure>>;
  policy(tools: Readonly<Record<string, string>>, otherwise: PermissionPolicy): PermissionPolicy;
  ownsRequest(key: string, requestKey: string): boolean;             // passed to the agent-sessions manager
  consume(key: string, kind: string, payload: Json): Promise<Result<{ approval: Approval; settle(o: ApplyOutcome): Promise<void> }, GateFailure>>;
  observe(key: string, bodies: readonly AgentEventBody[]): Promise<void>; sweep(): Promise<number>; recover(): Promise<ProposalView[]> }
export declare function createGate(o: GateOptions): Gate;
export declare function proposalTool<P extends Json>(o: { name: string; description: string; inputSchema: Json; kind: string; gate: Gate;
  keyOf(ctx: { context?: Record<string, Json> }): string; toPayload(input: Json): P; summarize(p: P): Json; note: string }): InprocTool;
export declare function gatedTool(tool: InprocTool, o: { kind: string; gate: Gate; keyOf(ctx: { context?: Record<string, Json> }): string }): InprocTool;
// ./testing: proposalStoreContract, describeProposalStoreConformance(make, api); ./testing/proposal-store: memoryProposalStore()
```
- **Depends on**: agent-contract, agent-sessions (PermissionPolicy type), event-log (defineEventTypes, EventTypeRegistry and Sink types), base, result, log, zod, contract-kit (./testing only).
- **Injected seams**: ProposalStore (memory store shipped; Postgres and file stores written by the app), KindSpec per kind, canDecide, `sinkFor`, `respond(key, requestKey, d)` (bound to `manager.ownerRespond(key, requestKey, d)`; a dispatch respond to an owned request is refused `rejected`), onSettled, Clock, IdSource, Logger. The app wires both closures: the manager gets `ownsRequest: gate.ownsRequest`, and the gate gets `respond: manager.ownerRespond`.
- **Conformance kit**: `proposalStoreContract` covers ordering, `byRequestKey`, a compare-and-set conflict, two concurrent approvals with exactly one winner, and recovery. It runs against the memory store and against the app's database store. The gate tests cover these cases:
  - A stale posted hash or a tampered stored payload is refused.
  - An edit is validated, rehashed and bound into the Approval, and an edit on a kind that is not editable is refused `not_editable`.
  - `run()` mints once, and `reject` never mints.
  - `uncertain` refuses approve, resume and reject with `needs_person`, and `resolve` ends it.
  - Of two concurrent `consume` calls, only one gets an Approval.
  - In `policy`, a precheck of allow writes no record and refuse denies. needs_approval opens a proposal keyed by requestKey and returns ask.
  - An in-turn approve responds allow, with `updatedInput` set to the edited payload or else the original. An in-turn reject responds deny.
  - An in-turn approve answered through `ownerRespond` settles `ok`.
  - The same decision sent through `manager.dispatch` is refused `rejected`, and the proposal stays open.
  - `ownsRequest` is true for every open in-turn proposal, so a direct respond is refused `rejected`. This is the case "request card and proposal for one requestKey".
  - When `observe` sees request_closed expired or cancelled, the proposal takes the same status, and a later approve is refused `request_gone`.
  - Supersede links both records, and `maxOpenPerKey` is enforced.
  - TRANSITIONS is checked exhaustive.
  - `{...} as Approval` fails `approvalMatches`.
  - Hash vectors are the same for any key order, in Node and in a browser.
- **Lineage**:
  - timetracking `src/app/apply/approval.ts`, `gate.ts`, `proposal-store.ts`, `apply-engine.ts:171-174,284-287`, `src/ui/agent-routes.ts:68-81`: keeps the branded Approval minted only after a hash-bound click, claim then background run, boot recovery, persisted progress, the compose-only tool, one follow-up turn, and a stuck intent that only a person can clear. The `MANUAL_FIX_NEEDED` string marker becomes the `uncertain` status with `resolve` and `afterInterrupt`. The grep test becomes an unexported mint plus a WeakSet provenance check. The per-file lock becomes compare-and-set. The unused auto-apply hook and the `retry` origin are dropped.
  - nestfinder `apps/api/src/agent/approvals.ts` (canonicalJson, precheck at 87-131, edit at 242-256, expireApprovals, consumeApproval, MAX_PENDING_APPROVALS), `apps/api/src/mail/transport.ts:36`: keeps canonical JSON, per-action precheck, rehashed edits that win, a pending cap, single-use consumption, and the rule that an uncertain send is never resent. The approval row and the waiting hook were two lifecycles with separate TTLs. Now the proposal is keyed by requestKey and ends when the request closes.
- **Not included**: cross-process bearer tokens, because the app exposes `consume` behind its own authenticated route. Drift checks against live state, because each applier does its own. An auto-apply allow-list, because precheck covers harmless calls. A TTL for in-turn kinds, because the runtime request owns the deadline. An approval tier that lifts the browser package's request fence (`./fence`): no consumer needs one. A file-backed store subpath: an app without a database implements ProposalStore on file-store and holds it to `proposalStoreContract`. Store adapters are lifted into a separate package when a second app needs one. A scanner for `as Approval` casts: a consumer adds guards ./owners `ownerRule({ id: "approval-cast", pattern: /\bas\s+Approval\b/, ... })`, and the README documents the snippet. `sweep` is registered by the app through `lifecycle.every`.

### model-budget

- **What it is**: Accounting for model calls. It holds dated price tables, computes cost from agent-contract `Usage` in integer micro-units, reserves the worst case and settles it, and keeps an idempotent ledger. Each ledger row counts against nested pools, for example an account's own pool and a pool shared by several accounts. A threshold fires once, because the crossing is computed from the before and after totals of one atomic charge. For agent sessions it provides a per-turn reserve, and where a backend runs its own loop, a per-step meter.
- **Public surface**:
```ts
import type { AgentEventBody, Usage } from "agent-contract";  import type { ModelStepMeter } from "agent-contract/messages";  import type { Json } from "base";
export const CURRENCIES = ["EUR", "USD"] as const;  export interface Money { currency: Currency; micros: number }
export interface TokenRates { input: number; cachedInput: number; cacheWrite?: number; output: number }           // per 1M tokens
export interface PriceEntry { tokens: TokenRates; units?: Readonly<Record<string, number>>; checkedAt: string; source: string }
export interface PriceTable { currency: Currency; models: Readonly<Record<string, PriceEntry>> }
export declare function definePriceTable(t: PriceTable): PriceTable;
export declare function priceFor(t: PriceTable, model: string): PriceEntry | undefined;      // exact id or "<id>-YYYY-MM-DD"
export declare const PriceFailures: Failures<{ unpriced: { models: string[] } }>;
export type PriceFailure = FailureOf<typeof PriceFailures>;
export declare function assertPriced(t: PriceTable, models: readonly string[]): Result<void, PriceFailure>;
export declare function staleEntries(t: PriceTable, nowMs: number, maxAgeDays: number): string[];
export declare function costOf(p: PriceEntry, m: { usage?: Usage; units?: Record<string, number> }, c: Currency): Money;
export declare function worstCase(p: PriceEntry, o: { inputChars: number; images?: number; maxOutputTokens: number; charsPerToken: number; imageTokens: number }, c: Currency): Money;
export interface Fx { convert(m: Money, to: Currency): Money }  export declare function fixedFx(rates: Partial<Record<`${Currency}->${Currency}`, number>>): Fx;
export const PERIODS = ["day", "week", "month", "total"] as const;
export interface BudgetRule { pool: string; limit: Money; period: Period; timeZone: string; thresholds: readonly number[] }
export interface PoolWindow { pool: string; since: number | null; limit: Money }
export interface Charge { key: string; account: string; pools: readonly string[]; amount: Money; at: number; kind: string; details?: Json }
export declare const BudgetFailures: Failures<{ exhausted: { pool: string; status: BudgetStatus } }>;
export type BudgetFailure = FailureOf<typeof BudgetFailures>;
export declare const BudgetStoreFailures: Failures<{ exhausted: { pool: string; spent: Money; held: Money } }>;
export type BudgetStoreFailure = FailureOf<typeof BudgetStoreFailures>;
export interface BudgetStore {                                         // atomic across all windows
  lookup(id: string): Promise<{ account: string; amount: Money } | undefined>; // outstanding amount for unknown usage, including a late settlement
  hold(h: { id: string; account: string; amount: Money; expiresAt: number; windows: readonly PoolWindow[] }): Promise<Result<void, BudgetStoreFailure>>;
  charge(c: Charge, windows: readonly PoolWindow[], holdId?: string): Promise<{ duplicate: boolean; totals: { pool: string; before: Money; after: Money }[] }>;
  release(holdId: string): Promise<void>; totals(pool: string, since: number | null): Promise<{ spent: Money; held: Money }> }
export interface BudgetStatus { percent: number; exhausted: boolean; resetsAt: number | null; pool: string } // never money
export interface ThresholdCrossed { account: string; pool: string; threshold: number; spent: Money; limit: Money; since: number | null }
export interface Budget { reserve(account: string, amount: Money, o: { ttlMs: number }): Promise<Result<{ holdId: string }, BudgetFailure>>;
  settle(holdId: string, c: { key: string; account: string; kind: string; details?: Json; actual: Money | "unknown" | "none" }): Promise<void>;
  charge(c: { key: string; account: string; kind: string; amount: Money; details?: Json }): Promise<{ duplicate: boolean }>;
  status(account: string): Promise<BudgetStatus> }
export declare function createBudget(o: { store: BudgetStore; rules(account: string): readonly BudgetRule[]; clock: Pick<Clock, "now">; ids: IdSource;
  fx?: Fx; onThreshold?(e: ThresholdCrossed): void; onRefused?(account: string, s: BudgetStatus): void; logger?: Logger }): Budget;
// "./agent"
export declare function turnMeter(o: { budget: Budget; account(key: string): string | undefined; prices?: PriceTable; perTurnReserve: Money; holdTtlMs: number }):
  { tap(key: string, bodies: readonly AgentEventBody[]): Promise<void>; admit(key: string): Promise<BudgetStatus | undefined> };
export declare function stepMeter(o: { budget: Budget; account(key: string): string | undefined; prices: PriceTable; charsPerToken: number; imageTokens: number; holdTtlMs: number }): ModelStepMeter;
  // charges each step under <key>:<turnId>:<step>, the key read from ModelStep.context (the turn's context; BackendDeps carries no key)
// "./tables/anthropic", "./tables/openai"; ./testing: budgetStoreContract, describeBudgetStoreConformance; ./testing/budget-store: memoryBudgetStore()
```
- **Depends on**: agent-contract (Usage, AgentEventBody; ./messages ModelStepMeter), base (Json, Clock, IdSource), result, log, contract-kit (./testing only).
- **Injected seams**: BudgetStore (memory store shipped; Postgres written by the app on pg-kit), `rules(account)` (the pools an account counts against), Fx, onThreshold and onRefused, Clock, IdSource, Logger.
- **Conformance kit**: `budgetStoreContract` covers these cases: a repeated charge key returns duplicate; N concurrent holds at the boundary admit exactly what fits; two accounts with their own credit plus one shared pool, where the pool refuses while both own credits still have room and the refusal names the pool; expired holds do not count; release is idempotent; before and after totals stay consistent under concurrency. Budget tests run on base's fake clock and cover these cases:
  - periods in a zone with DST, and the week start.
  - Two concurrent settles crossing 0.8 fire it once.
  - A raised limit fires at the new level, and a lowered limit reports exhausted with no retroactive crossing.
  - An `unknown` settle books the hold.
  - Status names the most-spent pool and carries no money.
  - A USD amount is converted before the store sees it.

  The meter cases are these. A replayed `turn_ended` charges once. `session_exited` with a turn open books the reserve. Each step is charged under its own key. An exhausted pool refuses the next step. stepMeter passes agent-contract's `modelStepMeterContract` through `describeModelStepMeterConformance`, with `exhaust()` exhausting the account's pool and `spent()` reading its total, so a repeated or unknown charge is shown to book nothing. `costOf` has goldens per table entry. Keel CI runs `staleEntries` over the shipped tables and fails at 120 days.
- **Lineage**:
  - Designed new.
- **Not included**: per-step charging for engine backends (Claude CLI, SDK, Codex), because they report usage only per turn and the turn reserve bounds them. Provider clients, which belong to llm-client. Rate limiting by IP or key, which is base's RateLimiter, with http-guard's middleware for inbound requests. Model capability tables, which are product configuration. The Postgres BudgetStore is written in galley against the contract.

Settled behaviour: keel ships the dated list-price tables, and apps may override them with their own prices. For API-key agent turns, `turnMeter` charges the engine's `costUsd` when present, converted with Fx, and otherwise uses the table. Turns without reported cost are charged from the table.

**Adoption.** Start galley with a single ledger currency, one account pool and a shared pool. The store owns atomic hold consumption and duplicate keys. First compare the shipped price entry against recorded usage and run the BudgetStore contract against the proposed persistent store. Enable one meter per backend after concurrency validation. The in-memory store admitted exactly five of fifty concurrent one-unit holds against a five-unit shared limit. Persistent-store verification is still open.

### llm-client

- **What it is**: The streaming Anthropic Messages client that implements agent-contract `./messages` `MessagesClient`, including `toolChoice`, `stop_reason` and usage mapped to agent-contract `Usage` semantics. It classifies failures into agent-contract's `MessagesFailures` and declares no kinds of its own. It retries through base `retry` under its `retry` policy, only before the first streamed event: the hook retries the kinds `RETRYABLE` marks and waits a Retry-After parsed by `parseRetryAfter` in place of the policy's delay. `retry.maxAttempts` counts every request, the first included. agent-messages and structured-call receive a MessagesClient by injection and never import this package.
- **Public surface**:
```ts
import type { MessagesClient, MessagesFailure, MessagesRequest } from "agent-contract/messages";  import { MessagesFailures } from "agent-contract/messages";
import type { Usage } from "agent-contract";
import type { BackoffPolicy, Clock, FetchLike, Json, Limiter, Random } from "base";
export declare const RETRYABLE: Readonly<Record<MessagesFailure["kind"], boolean>>;   // rate_limited, overloaded, network
export declare function classifyResponse(status: number, headers: Headers, body: unknown): MessagesFailure | undefined;
export declare function parseRetryAfter(value: string | null, nowMs: number): number | undefined;      // seconds or HTTP-date
export interface AnthropicOptions { fetch: FetchLike; apiKey: string; baseUrl?: string; retry: BackoffPolicy; clock: Clock; random: Random;
  limiter?: Limiter; logger?: Logger }
/** stream(): a failure ends the iterable with one terminal { type: "error"; error } chunk carrying MessagesFailures.toWire(failure); it never throws.
 *  send(): the same request, collected; stop_reason "max_tokens" is reported, not converted. */
export declare function createAnthropicClient(o: AnthropicOptions): MessagesClient & {
  send(req: MessagesRequest, signal: AbortSignal): Promise<Result<{ message: Json; stopReason: string; usage: Usage }, MessagesFailure>> };
```
- **Depends on**: agent-contract (./messages MessagesClient, MessagesRequest, MessagesFailures; Usage; ./testing messagesClientContract in tests), base, result, log, contract-kit (dev).
- **Injected seams**: FetchLike, Clock, Random, an optional Limiter, the API key, Logger. Request and response logging goes through `log/redact`, which reduces URLs to scheme, host and path.
- **Conformance kit**: the package runs agent-contract's `messagesClientContract` (exported from agent-contract/testing) through `describeMessagesClientConformance(make, vitestApi)`, with `vitestApi` from contract-kit, against `createAnthropicClient`, over a base `fakeFetch` replaying recorded SSE streams; `make` returns a factory that builds a client and request per scenario (reply, tool_use, failure, abort_mid_stream, abort_before). Its own cases cover the classification table per status and body, Retry-After in seconds and as an HTTP-date, no retry after the first streamed event, abort mapping to `aborted`, and usage mapping. A gated live test is accepted under vitest only.
- **Lineage**:
  - Designed new.
- **Not included**: prompt caching policy and model selection, which belong to the caller. Budgets, which belong to model-budget. HTTP server helpers, which belong to http-guard. Other providers: not built until needed. A recorded MessagesClient fake, which agent-contract owns at `./testing/messages-client`.

**Adoption.** For a Messages consumer, inject fetch and a finite retry policy at composition. Compare replayed text, tool input and usage before switching. Keep structured output validation and per-account budgets outside the transport. No hosted model call was made.

### embeddings

- **What it is**: A local text-embedding sidecar and its one client. ONNX Runtime runs a model pinned by revision and sha256 behind `POST /embed` and `GET /health`. The sidecar keeps a content-hash LRU, deduplicates within a batch, and admits one inference at a time through a base limiter. The client refuses any model or dimension other than the one it expects.
- **Public surface**:
```ts
import type { FetchLike, Clock } from "base";
export interface ModelSpec { id: string; revision: string; dim: number; maxTokens: number; pooling: "mean" | "cls"; normalize: boolean;
  files: { model: { name: string; sha256: string }; tokenizer: { name: string; sha256: string } } }
export declare const EmbedFailures: Failures<{ unreachable: {}; timeout: {}; not_ready: {}; bad_reply: {};
  mismatch: { model: string; dim: number }; too_many: { max: number }; busy: {}; aborted: {} }>;
export type EmbedFailure = FailureOf<typeof EmbedFailures>;
export interface Embedder { readonly model: string; readonly dim: number;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<Result<{ model: string; vectors: Float32Array[] }, EmbedFailure>> }
export declare const EmbedRequestSchema: z.ZodType<{ texts: string[]; encoding: "json" | "base64" }>;
export declare const EmbedResponseSchema: z.ZodType<{ model: string; dim: number; vectors: string[] | number[][] }>;
export declare const HealthSchema: z.ZodType<{ ready: boolean; model: string; dim: number; cache: { size: number; hits: number; misses: number } }>;
export declare function encodeVector(v: Float32Array): string;
export declare function decodeVector(b64: string, dim: number): Float32Array | undefined;
export declare function cosine(a: Float32Array, b: Float32Array): number;
// "./client" neutral
export declare function createEmbedClient(o: { fetch: FetchLike; clock: Clock; url: string; expect: { model: string; dim: number }; timeoutMs: number }):
  Embedder & { health(signal?: AbortSignal): Promise<Result<{ model: string; dim: number }, EmbedFailure>> };
// "./server" neutral fetch handler; failures map to result/http ErrorBody
export declare function createEmbedHandler(o: { embedder: Embedder; cacheEntries: number; maxTexts: number; maxTextChars: number;
  maxBodyBytes: number; maxQueue: number; logger?: Logger }): { fetch(req: Request): Promise<Response>; markReady(): void };
// "./onnx" node: verifies both sha256s before loading
export declare const OnnxLoadFailures: Failures<{ checksum: { file: string }; load: { file: string } }>;
export type OnnxLoadFailure = FailureOf<typeof OnnxLoadFailures>;
export declare function loadOnnxEmbedder(dir: string, spec: ModelSpec, o: { batch: number }): Promise<Result<Embedder, OnnxLoadFailure>>;
// ./testing: embedderContract, describeEmbedderConformance; ./testing/embedder: hashEmbedder({ model, dim })
```
- **Depends on**: base, result, log, zod, contract-kit (./testing only); `onnxruntime-node` and `@huggingface/tokenizers` at exact versions in `./onnx` only.
- **Injected seams**: Embedder, ModelSpec (the deployer pins the model), FetchLike, Clock, Logger.
- **Conformance kit**: `embedderContract` (dimension, normalisation, batch order, abort) runs against `hashEmbedder` and, gated, against the ONNX embedder, which must match reference vectors at cosine 0.999 or above and refuse to load on a wrong sha256. The handler cases are 413 for an oversized body, 400 for bad input, deduplication, cache hits, serialised inference, `busy` beyond `maxQueue`, and `not_ready` before `markReady`. The client cases are `mismatch`, timeout and abort mapping, and `bad_reply` for a wrong-length vector.
- **Lineage**:
  - mobile-code `embedder/src/model.ts`, `cache.ts`, `server.ts`, `main.ts`, `Dockerfile.embedder`, `memory-store/src/embedder-client.ts`: keeps MiniLM on CPU ONNX with masked mean pooling and L2 normalisation, a cut that keeps [SEP], length-sorted batches, a content-hash LRU, one inference at a time, base64 float32, weights pinned by revision and sha256, warm-up, and one client for production and evaluation. The hard-coded constants become a ModelSpec. `server.ts:107`, which always reported ready, now reports ready only after warm-up. The client refuses a mismatch. Throws become Results. The node:http server becomes a fetch handler. The ad-hoc gate becomes the base limiter.
- **Not included**: vector storage and ranking, which mobile-code's memory store owns. Prefixes and other model families, because no consumer needs them and ModelSpec leaves room. GPU providers, because CPU inference was measured as sufficient. Weights are fetched at image build with BuildKit `ADD --checksum`, never at runtime.

**Local measurements and adoption.** The verified 384-dimensional quantized MiniLM model loaded and warmed in 102 ms on an Apple silicon laptop. Across 20 batches of short log entries through the in-process handler and client, 8 texts took 14.5/16.0 ms p50/p95 on misses and 1.1/1.4 ms on hits. At 32 texts those pairs were 57.3/59.8 ms and 3.4/3.9 ms. These are local measurements, with a batch size of 16. The gated test compares cosine against a separately tokenized and reduced ONNX reference at 0.999 and rejects either incorrect digest. For mobile-code, compare a parallel index against the existing search results using the same model and preprocessing, validate target-host latency and mismatches, then switch the client and sidecar together. Keep the previous index available until retrieval parity is established.

### structured-call

- **What it is**: An isolated model call, or a batch of calls, that returns schema-validated values. Every call runs under a base limiter with a deadline, classified retries through base `retry`, an exact model allow-list, a check of the returned model identity, and optional budget holds. It runs over a TurnRunner on a backend with proven isolation, or over a MessagesClient with a forced tool. Calls run on API-key plans. A usage limit pauses the caller until it resets.
- **Public surface**:
```ts
import type { AgentBackend, AgentEventBody, Part, StartSpec, Usage } from "agent-contract";  import type { MessagesClient } from "agent-contract/messages";
import type { BackoffPolicy, Clock, IdSource, Json, Limiter, Random } from "base";  import type { Budget, Money, PriceEntry } from "model-budget";
export declare const CallFailures: Failures<{ timeout: {}; rate_limited: { retryAfterMs?: number }; usage_limited: { resetsAt?: number };
  overloaded: {}; truncated: {}; invalid_output: {}; refused: {}; model_mismatch: { got: string }; auth: {}; budget_exhausted: {}; busy: {};
  aborted: {}; unavailable: {}; error: {} }>;
export type CallFailure = FailureOf<typeof CallFailures>;
export declare const RETRYABLE: Readonly<Record<CallFailure["kind"], boolean>>;     // never: usage_limited, timeout, auth, model_mismatch
export interface RawRequest { model: string; system: string; input: Part[]; jsonSchema: Json; maxOutputTokens: number }
export interface Completer { readonly id: string; readonly structured: "native" | "text";
  complete(r: RawRequest, signal: AbortSignal): Promise<Result<{ output: unknown; model: string; usage?: Usage; costUsd?: number }, CallFailure & { usage?: Usage; costUsd?: number; model?: string }>> }
export interface CallRequest<T> { schema: z.ZodType<T>; system: string; input: string | Part[]; model: string; maxOutputTokens: number; timeoutMs: number;
  key?: string; account?: string; signal?: AbortSignal }
export interface CallValue<T> { value: T; model: string; attempts: number; usage?: Usage; cost?: Money; ms: number }
export interface CallerOptions { completer: Completer; limiter: Limiter; retry: BackoffPolicy & { invalidOutputRetries: number }; clock: Clock; random: Random;
  models: readonly string[];
  budget?: { budget: Budget; price(model: string): PriceEntry | undefined; charsPerToken: number; imageTokens: number }; logger?: Logger }
export interface Caller { call<T>(r: CallRequest<T>): Promise<Result<CallValue<T>, CallFailure & { attempts: number }>>;
  batch<T>(items: readonly { id: string; input: string }[], r: Omit<CallRequest<T>, "input">):
    Promise<{ results: Record<string, Result<T, CallFailure>>; prompts: number; usage?: Usage; cost?: Money }>; // one prompt; failed ids retried
  readonly pausedUntil: number | undefined }
export declare function createCaller(o: CallerOptions): Caller;
export declare function inert(tag: string, value: string): string;
export declare function repairStringified(value: unknown, jsonSchema: Json): unknown;
// "./agent"
export interface TurnRunner {
  run(o: { system: string; content: Part[]; model: string; signal: AbortSignal }): Promise<{ bodies: AgentEventBody[]; failure?: CallFailure & { costUsd?: number } }> }
export declare function isolatedSpec(cwd: string, env: Readonly<Record<string, string>>, systemPromptAppend: string): StartSpec;
export declare function isolatedRunner(o: { backend: AgentBackend; clock: Clock; ids?: IdSource; stopGraceMs: number;
  scratch(): Promise<{ cwd: string; env: Record<string, string>; remove(): Promise<void> }> }): TurnRunner; // checkSpec fails => unavailable
export declare function agentCompleter(o: { runner: TurnRunner }): Completer;
export declare function classifyFailureText(text: string): CallFailure;
// "./messages": forced toolChoice; stop_reason max_tokens => truncated
export declare function messagesCompleter(o: { client: MessagesClient; toolName: string }): Completer;
// ./testing exports turnRunnerContract, describeTurnRunnerConformance, completerContract and describeCompleterConformance
// ./testing/completer exports scriptedCompleter(outcomes, o?) and ./testing/turn-runner exports scriptedTurnRunner(turns)
```
- **Depends on**: agent-contract (root, ./messages and ./transcript; ./testing/backend and ./testing/messages-client in tests), base, result, log, model-budget, zod, contract-kit (./testing only).
- **Injected seams**: Completer, TurnRunner (the isolated runner), Limiter, Clock, Random, Budget and price lookup, `scratch` (an empty cwd, a fresh config dir, no persisted session), Logger.
- **Conformance kit**: `turnRunnerContract` checks any runner: a failed `turn_ended` maps through `classifyFailureText`, an abort interrupts, and `run` returns only after `turn_ended`. It runs `isolatedRunner` against agent-contract/testing/backend `createScriptedBackend` and checks that the spec is fully restrictive, that isolation which is not proven returns `unavailable` without starting anything, and that the scratch directory is removed. The caller cases run on `scriptedCompleter`:
  - RETRYABLE is exhaustive.
  - Attempts run through base `retry` with `retry` as the policy, so `maxAttempts` counts every completion, the first included, and `CallValue.attempts` is the number made. The hook retries the kinds RETRYABLE marks, waits a `rate_limited` failure's `retryAfterMs` instead of the policy's delay, and retries `invalid_output` at once, after repair, until `invalidOutputRetries` are spent.
  - `invalid_output` is retried exactly `invalidOutputRetries` times, after repair, when `maxAttempts` leaves room for them.
  - `usage_limited` is never retried, sets `pausedUntil`, and makes later calls fail fast.
  - `batch` validates per item and retries only the failed ids.
  - A timeout aborts the signal.
  - `busy` and `aborted` pass through.
  - A model outside the allow-list is refused, and a different returned model gives `model_mismatch`.
  - Budget reserve and settle work, an `unknown` settle books the hold, and an exhausted budget gives `budget_exhausted`.

  `messagesCompleter` runs against agent-contract/testing/messages-client `recordedMessagesClient`. The same completer contract covers both adapters and the scripted completer. The turn runner contract also runs on the scripted runner.
- **Lineage**:
  - nestfinder `apps/agent/src/judge.ts`: keeps an empty cwd with a fresh config dir removed afterwards, the draft as inert data, a hard timeout, and running the judge as the service identity, not as the identity of the agent it judges. Hand-built options become `isolatedSpec`, which checkSpec must accept.
- **Not included**: streaming partial output, because no caller reads partials. Non-Anthropic completers: not built until needed. Multi-turn tool use, which belongs to agent-sessions.

One-shot and batch calls use API-key plans. The deadline includes time in the limiter queue and backoff. A batch asks for an object keyed by distinct item IDs and keeps validated values when retrying the remaining IDs. A usage limit without a reset time pauses that caller indefinitely. Each attempt reserves its own budget hold using USD prices. A reported dollar cost takes precedence over token pricing. An unknown charge consumes the hold.

The isolated runner requires every restrictive isolation field, including a working-directory write fence, plus an enforced one-turn limit. The current backends lack proof of the full set and return `unavailable` before start. The positive scripted test supplies those capabilities explicitly. Scratch supplies the empty working directory and fresh configuration via the explicit environment. A direct Messages client provides the forced-tool path and enforces the requested output token limit. The agent contract can convey that limit only in the prompt.

### judge

- **What it is**: A small evaluation core on structured-call. It scores subjects against a rubric of criteria with ids, on a bounded scale, and evaluates a score gate (avg, min or all). It also classifies a subject into a closed label set. On any failure, an off-list label or a missing required reason, classification returns the caller's fail-closed label.
- **Public surface**:
```ts
import type { Caller, CallFailure } from "@keel-kit/structured-call";
import type { Money } from "@keel-kit/model-budget";
import type { Result } from "@keel-kit/result";
import type { z } from "zod";
export interface Criterion { id: string; question: string; threshold?: number }
export interface Rubric { scale: { min: number; max: number }; defaultThreshold: number; criteria: readonly Criterion[] }
export interface Subject { label: string; text: string }                          // wrapped by inert()
export interface CriterionScore { id: string; score: number; reasoning: string; threshold: number; passed: boolean }
export declare function scoreSchema(r: Rubric): z.ZodType<{ scores: Record<string, { score: number; reasoning: string }>; narrative: string }>;
export declare function score(caller: Caller, o: { rubric: Rubric; system: string; subjects: readonly Subject[]; model: string;
  maxOutputTokens: number; timeoutMs: number; key?: string; account?: string; signal?: AbortSignal }):
  Promise<Result<{ scores: CriterionScore[]; narrative: string; attempts: number; cost?: Money }, CallFailure>>;
export const SCORE_GATE_MODES = ["avg", "min", "all"] as const;
export interface ScoreGateRule { mode: (typeof SCORE_GATE_MODES)[number]; threshold: number }
export interface ScoreGateResult { verdict: "pass" | "fail" | "none"; avg?: number; min?: number; max?: number }
export declare function evaluateScoreGate(scores: readonly CriterionScore[], rule?: ScoreGateRule): ScoreGateResult;
/** Always returns a label: decided=false means failClosed was applied. */
export declare function classify<const L extends string>(caller: Caller, o: { labels: readonly L[]; failClosed: NoInfer<L>; reasonFor: readonly NoInfer<L>[];
  system: string; rules: readonly string[]; subjects: readonly Subject[]; model: string; maxOutputTokens: number; timeoutMs: number; key?: string; account?: string; signal?: AbortSignal }):
  Promise<{ label: L; reason?: string; decided: true } | { label: L; decided: false; failure: CallFailure }>;
```
- **Gates**: A rule requires nonempty, finite evidence. Compare the decimal mean (`avg`) or the lowest score (`min`) against the inclusive rule threshold. Mode `all` requires the same floor and every individual criterion to pass. Without a rule the verdict is `none`. See the [package example](../../packages/judge/README.md) for a local run.
- **Depends on**: structured-call, model-budget (Money type), result, zod.
- **Injected seams**: Caller (and through it the completer, limiter and budget); the system prompt and rules are the app's words.
- **Conformance kit**: these tests run on structured-call's `scriptedCompleter`. `scoreSchema` rejects unknown ids, missing ids and scores outside the scale. A per-criterion threshold overrides the default. `evaluateScoreGate` has table tests. `classify` returns `failClosed` with `decided: false` for every CallFailure kind, for an off-list label and for a missing required reason. An injection string inside a subject stays inside its inert tag, which a golden prompt checks.
- **Lineage**:
  - nestfinder `apps/agent/src/judge.ts` judgeSystemPrompt and parseVerdict: keeps fixed rules, the draft as data, and allow or block with a reason, with anything else failing closed. The label set and the fail-closed label become generic.
- **Not included**: statistics over many verdicts: counts, intervals and comparisons belong to metrics. Suite runners and aggregation, which are product-specific. Weighted criteria, because no source uses them.

### metrics

- **What it is**: The same definitions for every project that reports how often something happens, above all in recorded conversations. It holds the neutral form of a conversation, and what is measured on it. Everything is closed form: the same input gives the same result, with no random numbers.
- **Public surface** (neutral; only `./schema` imports zod):
```ts
// "."
export interface Rate { k: number; n: number; base?: string }   // whole numbers, 0 <= k <= n; n = 0 is valid and has no interval
// "./conversation"
export const TIME_SOURCES = ["recording", "log", "transcript"] as const;        // TimeSource
export const STEP_OUTCOMES = ["ok", "refused", "failed", "unknown"] as const;   // StepOutcome
export interface Span { from: number; to: number }              // seconds from the start, from < to
export interface Conversation { id: string; startedAt?: string; seconds?: number;
  speech?: { source: TimeSource; complete: boolean; tracks: readonly { speaker: string; spans: readonly Span[] }[] };
  steps?: readonly { name: string; at?: number; seconds?: number; outcome: StepOutcome; source?: TimeSource }[];
  marks?: readonly { kind: string; at?: number; source?: TimeSource }[];
  ending?: { kind: string; at?: number } }
// "./schema"
export const RateSchema: z.ZodType<Rate>; export const ConversationSchema: z.ZodType<Conversation>;
```
- **What is known**: An absent field is not known. An empty list means that nothing of the kind happened. Speech names its source, and each step and mark can name its own, because speech can come from a recording and steps from a log. A failed step counts even when nobody knows when it happened. `refused` is a normal negative answer and `failed` is a fault; platforms can report both as success, so the project's adapter decides from the content of the result. A turn of which only the start is known never becomes a span.
- **No text**: Spoken words, names and numbers are not part of a conversation, and the strict schemas refuse them. Measurements therefore survive when a project deletes personal content.
- **Rates** (root): `share`, `rateInterval` (Wilson), `rateDifference` (Newcombe), `fisherExact`, `holm`, `compareRates` and `rateTable`. One answer to "is this change distinguishable": Fisher's exact test at 5 % with Holm's correction over all comparisons of the call. The interval is shown beside it and does not decide: it covers one comparison alone, and Fisher's test is the more cautious method. An empty base gives no answer.
- **Values**: `percentile`, `spread` and `shareWithin`. Shares within a limit and spreads, never a mean alone.
- **Expected range**: `expectedCount` is a beta-binomial range for the new period's own size, widened by the spread between earlier periods (method of moments). In simulations with 8 to 30 periods, with and without extra spread, 1 to 6 % of new periods fell outside. `expectedValue` is the range of the earlier values. Fewer than 8 periods give `not_enough_history`.
- **Conversations** (`./conversation`): `silences` with who spoke around each, `listened` for how far a gap is one, `waits` between two roles, `openAfter` a mark, `stepOutcomes`, `spoke` and `reviewable` as bases, `collect` and `rateOf` over many conversations. Silence after the last word counts, also when the other person never spoke. Listening stops at the marks named in `until`, such as a handover to a person. Replies with and without a step are kept apart, because steps take longer. `speechFromStates` turns a log of speaking states into spans; recordings are not required.
- **Unknown stays unknown**: a measure is a `Result` whose error names the reason, from the closed set `UNMEASURED`. Incomplete speech gives no number, since a missing utterance looks like a silence. `collect` and `rateOf` count what was left out, by reason.
- **Planned**: a running sum for alarms. In a small simulation (10 % rising to 20 %, 20 conversations a day) a running sum noticed the change after 4 days and a limit on each day's rate after 8. Their false alarms came about every 197 and 366 days.
- **Depends on**: result (the `Result` type and `./invariant`), zod (optional peer, `./schema`).
- **Injected seams**: none.
- **Conformance kit**: intervals, tests and corrections against statsmodels and scipy. Synthetic conversations with known answers. The schemas keep absent and empty apart, and refuse text, spans without length, two tracks for one speaker and impossible counts.
- **Not included**: adapters for any platform. Transcripts and recordings. Server telemetry. Who is alerted, and how.

## Vocabulary shared with other domains

Defined here for other domains:
- ask: `AskFailures`/`AskFailure`, `AnswerFailures`/`AnswerFailure`, `RefusalTexts`, `parseAsk`, `askRequest`, `answerForModel`, `AskEventBody` (`ask.posted`, `ask.closed`) registered as `askEventTypes` under the reserved prefix `ask.`, `openAsks`, `OpenAsk`, `answerSend`, `askCloser`, and `./form` (`FormState`, `OTHER`, `choose`, `setOther`, `toDecision`, `fromDecision`, `clampPage`). chat-state imports `./form` and builds `askProductFold` on `openAsks`. chat-ui renders `ask.posted` and request_open questions through one RequestCard. chat-ui submits through ChatStore.answerAsk, which dispatches answerSend's send; askCloser writes ask.closed on the server. agent-messages builds question requests with `parseAsk`, `askRequest` and `answerForModel`.
- approval-gate: `PROPOSAL_STATUSES`, `TRANSITIONS`, `GateFailures`, `Approval`, `ProposalRecord`, `ProposalView` (carries `requestKey`), `ProposalEventBody` (`proposal.opened`, `proposal.progress`) registered as `proposalEventTypes` under `proposal.`, `canonicalJson`, `hashPayload`, and `Gate.ownsRequest`, which the agent-sessions manager takes as its `ownsRequest` option. chat-state hides a request row whose requestKey has an open in-turn proposal and renders the proposal row instead. The app routes that card's answers to `gate.approve` or `gate.reject`.
- model-budget: `Money`, `Currency`, `PriceEntry`, `PriceTable`, `BudgetRule` (`pool`), `PoolWindow`, `Charge`, `BudgetStatus` (percent, pool, resetsAt; never money), `ThresholdCrossed`, and `stepMeter` as an implementation of agent-contract `ModelStepMeter`.
- structured-call: `CallFailures`, `RETRYABLE`, `Completer`, `TurnRunner`, `RawRequest`, `inert`.
- llm-client: `createAnthropicClient` (a MessagesClient whose failures are agent-contract MessagesFailures).
- embeddings: `ModelSpec`, `EmbedFailures`, the wire schemas.
- metrics: `Rate`, `Conversation`, `Span`, `TimeSource`, `StepOutcome` and their schemas. figures draws them.

Identifiers. `key` is the session and log partition everywhere in this domain, and event-log's `createSink` maps it 1:1 to `scope`. A proposal id comes from the gate's IdSource. An askId comes from `suspendingAskTool`, and the answering send carries `meta {askId, askAnswer, actor?}`. Charge keys are `${key}:${turnId}` per turn, `${key}:${turnId}:${step}` per step, and `CallRequest.key` for one-shot calls. Budget pools are app strings, such as `shared` or `account:7`. `by` is agent-contract's `DecidedBy`, and `actor` is the auth principal id. Every write of `ask.*` and `proposal.*` goes through a `Sink<B>` that the app builds with event-log `createSink(log, key)`, so the agent-sessions coalescer drains before it through the manager's `beforeWrite` hook.

Imported:
- agent-contract: Question (with `options[].preview`), Decision, AnswerDecision, AgentRequest, AgentCommand, AgentEventBody, InprocTool, StartSpec, AgentBackend, Part, Usage (documented semantics), Settled, `checkDecision`, `checkSpec`, `joinAnswer`, `DecidedBy`, `AskLimits`, and from `./messages` MessagesClient (toolChoice, stop_reason), MessagesFailures and ModelStepMeter; from `./testing` `messagesClientContract`, `describeMessagesClientConformance`, `modelStepMeterContract` and `describeModelStepMeterConformance`, and the fakes `createScriptedBackend` (`./testing/backend`) and `recordedMessagesClient` (`./testing/messages-client`).
- agent-claude-wire: `ASK_LIMITS`, the default limits for apps that copy Claude's tool shape; apps pass it to ask.
- agent-sessions: PermissionPolicy, per-kind `requestTimeoutMs` (null means none), `ownsRequest`, `ownerRespond`, and `taps` (where the app passes `askCloser`).
- event-log: `defineEventTypes`, `EventTypeRegistry` (parseStoredBody method), `Sink`, `./feed` LogRow.
- base: Json, Clock, Random, IdSource, BackoffPolicy, backoffDelay, retry, Limiter, RateLimiter and waitForSlot (for a provider's own request quota), withTimeout, FetchLike, and the fakes in `./testing/*`.
- result: Result, defineFailures, toWire; `result/http` ErrorBody for the embedding server.
- log: Logger, `log/redact`.
- contract-kit: `vitestApi`, which llm-client passes to agent-contract's `describeMessagesClientConformance`.
- lifecycle: the app registers `gate.sweep` through `lifecycle.every`.
- guards: `./owners` `ownerRule`, which a consumer configures for `as Approval` casts.

## Measurements before choices are final

- **Suspend-mode ask on the pinned CLI and SDK.** Run 30 turns that use the ask tool on each engine and measure two shares: turns where the model ends its turn right after the note, and turns where it acts without the answer. If either engine acts without the answer in more than one run, the app interrupts the turn after every `ask.posted`, and ask documents that interrupt as part of the suspend contract.
- **BudgetStore on real Postgres.** Use a pool of at least 2 connections and hold callers at a barrier. Fifty concurrent holds across an account's own pool plus a shared pool must never exceed either limit. A select-then-insert mutation of the store must fail the test. If the test cannot catch that mutation, `budgetStoreContract` gains a barrier case before galley's store ships.
- **Engine costUsd against costOf.** Compare over 50 recorded SDK turns with cache reads and writes. If the difference exceeds 2%, investigate the Usage mapping and the table. turnMeter keeps charging `costUsd`, but CI flags the table entry as untrusted until the two agree.
- **Embedder on the k3s node.** Measure p50 and p95 latency for 8 to 32 texts, cold and warm, and the cache hit rate over a day. If warm p95 exceeds 250 ms for 32 texts, the sidecar's default batch size and `maxQueue` are lowered and the client's timeout is raised.

## Open decisions

None for this domain. Registry and visibility is settled in [ARCHITECTURE.md](../ARCHITECTURE.md): public npm under the scope `@keel-kit`, published from this public repository through keel's release workflow.
