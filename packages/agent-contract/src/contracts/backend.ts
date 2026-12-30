// backendContract: the 23 roles every AgentBackend plays, plus the rules that hold in all of them. A
// capability excuses a role's play; what a backend must refuse for lack of a capability is checked by the
// general cases, which no capability excuses.
import type { Json } from "@keel-kit/base";
import {
  type CaseContext,
  type Contract,
  type ContractCase,
  defineContract,
} from "@keel-kit/contract-kit";
import type { McpServerSpec } from "../backend.ts";
import {
  type Capabilities,
  CapabilitiesSchema,
  HistoryFailures,
  type InprocTool,
  type InprocToolContext,
  type LostCallContext,
  type StartSpec,
  UNKNOWN_OUTCOME,
} from "../backend.ts";
import { checkDecision } from "../decision.ts";
import type { AgentEventBody } from "../events.ts";
import type { AgentCommand, Decision, Question, Settings, TurnInput } from "../schemas.ts";
import {
  COMMAND_OPS,
  type CommandOp,
  type Ending,
  ISOLATION,
  type Isolation,
  MCP_TRANSPORTS,
  type McpTransport,
  TERMINAL_TOOL_STATUSES,
  TURN_INPUT_FIELDS,
} from "../sets.ts";
import { applyEvents, emptyTranscript, endingOf } from "../transcript.ts";

const TERMINALS: readonly string[] = TERMINAL_TOOL_STATUSES;

import { type Driven, drive, promptOf, text } from "./driver.ts";
import { checkEventInvariants } from "./invariants.ts";
import {
  type BackendFactory,
  type BackendSubject,
  CONFORMANCE_ROLES,
  CONFORMANCE_SERVER,
  CONFORMANCE_TOOL,
  type ConformanceRole,
  excuse,
} from "./roles.ts";
import { check, settles, show } from "./support.ts";

type ItemOpen = Extract<AgentEventBody, { type: "item_open" }>;

/** Starts the subject, stops it after the case, and waits for session_ready. */
async function start(
  ctx: CaseContext,
  s: BackendSubject,
  spec: StartSpec = s.spec,
): Promise<Driven> {
  const d = drive(s, spec);
  ctx.onCleanup(() => {
    if (!d.exited()) void d.session.stop().catch(() => {});
  });
  await d.waitFor(() => d.find("session_ready") !== undefined || d.exited(), "session_ready");
  const exit = d.find("session_exited");
  check(exit === undefined, `the session exited before it was ready: ${show(exit)}`);
  return d;
}

/** Ends a case: the stream keeps every invariant, and stop() keeps its promise. */
async function finish(d: Driven): Promise<void> {
  d.checkInvariants();
  await d.stop();
  d.checkInvariants();
}

/** Starts a spec the backend must refuse: it exits spec_rejected, starts nothing, and takes no command. */
async function rejects(
  ctx: CaseContext,
  s: BackendSubject,
  what: string,
  spec: StartSpec = s.spec,
): Promise<void> {
  const d = drive(s, spec);
  ctx.onCleanup(() => {
    if (!d.exited()) void d.session.stop().catch(() => {});
  });
  await d.waitFor(() => d.exited(), `${what} to exit`);
  const exit = d.find("session_exited");
  check(exit?.reason === "spec_rejected", `${what} must exit spec_rejected, got ${show(exit)}`);
  check(
    d.events.every((b) => b.type === "session_exited" || b.type === "notice"),
    `${what} started something: ${show(d.events.map((b) => b.type))}`,
  );
  const r = await d.dispatch(
    { op: "send", clientId: "c1", content: [text("rejected")] },
    "send after exit",
  );
  check(
    r.status === "refused" && r.reason === "not_running",
    `a send after a rejected start must be refused not_running, got ${show(r)}`,
  );
  await finish(d);
}

/** Sends and checks the send settled ok. */
async function send(d: Driven, clientId: string, turn?: TurnInput): Promise<void> {
  const command: AgentCommand = {
    op: "send",
    clientId,
    content: [text(`conformance prompt ${clientId}`)],
    ...(turn === undefined ? {} : { turn }),
  };
  const r = await d.dispatch(command, `send ${clientId}`);
  check(r.status === "ok", `send ${clientId} did not settle ok: ${show(r)}`);
}

/** Waits for the turn that consumed `clientId` to start; returns its id. */
async function turnOf(d: Driven, clientId: string): Promise<string> {
  await d.waitFor(
    () => d.find("turn_started", (b) => b.clientIds.includes(clientId)) !== undefined || d.exited(),
    `the turn of ${clientId} to start`,
  );
  const started = d.find("turn_started", (b) => b.clientIds.includes(clientId));
  check(started !== undefined, `no turn consumed ${clientId}`);
  return started.turnId;
}

/** Waits for the end of the turn `turnId`; returns it. */
async function ended(
  d: Driven,
  turnId: string,
): Promise<Extract<AgentEventBody, { type: "turn_ended" }>> {
  await d.waitFor(
    () => d.find("turn_ended", (b) => b.turnId === turnId) !== undefined || d.exited(),
    `turn ${turnId} to end`,
  );
  const end = d.find("turn_ended", (b) => b.turnId === turnId);
  check(end !== undefined, `turn ${turnId} never ended: ${show(d.find("session_exited"))}`);
  return end;
}

/** What a chat makes of the end of the last answer, from everything the session emitted. */
function checkEnding(d: Driven, want: Ending, what: string): void {
  const rows = d.events.map((body, i) => ({ seq: i + 1, at: 0, v: 1, body }));
  const ending = endingOf(applyEvents(emptyTranscript(), rows));
  check(ending === want, `${what} must read as ${want}, got ${show(ending)}`);
}

/** The delivery a prompt item was closed with, when it waited. */
const closedAs = (d: Driven, clientId: string): string | undefined => {
  const itemId = promptOf(d, clientId)?.itemId;
  return d.find("item_final", (b) => b.itemId === itemId)?.delivery;
};

/** Sends `clientId` and waits for its turn to end, which must complete. */
async function completeTurn(d: Driven, clientId: string, turn?: TurnInput): Promise<string> {
  await send(d, clientId, turn);
  const turnId = await turnOf(d, clientId);
  const end = await ended(d, turnId);
  check(
    end.outcome === "completed",
    `the turn of ${clientId} ended ${end.outcome}: ${end.error ?? ""}`,
  );
  return turnId;
}

/** The final status of a tool item: from its item_final, else its last tool_update. */
function toolStatus(d: Driven, itemId: string): string | undefined {
  let status: string | undefined;
  for (const b of d.events) {
    if (b.type === "tool_update" && b.itemId === itemId) status = b.status;
    if (b.type === "item_final" && b.itemId === itemId && b.status !== undefined) status = b.status;
  }
  return status;
}

/** The output of a tool item: from its item_final, else its last tool_update. */
function toolOutput(d: Driven, itemId: string): Json | undefined {
  let output: Json | undefined;
  for (const b of d.events)
    if (
      (b.type === "tool_update" || b.type === "item_final") &&
      b.itemId === itemId &&
      b.output !== undefined
    )
      output = b.output;
  return output;
}

const toolItems = (d: Driven): ItemOpen[] =>
  d.all("item_open").filter((b) => b.kind === "tool" && b.tool !== undefined);

/** The text of an item: its final text, else its text deltas joined. */
function itemText(d: Driven, itemId: string): string {
  const final = d.find("item_final", (b) => b.itemId === itemId && b.text !== undefined);
  if (final?.text !== undefined) return final.text;
  return d
    .all("item_delta")
    .filter((b) => b.itemId === itemId && b.channel === "text")
    .map((b) => b.text)
    .join("");
}

async function waitRequest(
  d: Driven,
  kind: "permission" | "question",
): Promise<Extract<AgentEventBody, { type: "request_open" }>["request"]> {
  await d.waitFor(
    () => d.find("request_open", (b) => b.request.kind === kind) !== undefined || d.exited(),
    `a ${kind} request`,
  );
  const open = d.find("request_open", (b) => b.request.kind === kind);
  check(open !== undefined, `no ${kind} request opened`);
  return open.request;
}

async function closedAnswered(d: Driven, requestKey: string): Promise<void> {
  await d.waitFor(
    () => d.find("request_closed", (b) => b.requestKey === requestKey) !== undefined || d.exited(),
    `request ${requestKey} to close`,
  );
  const closed = d.find("request_closed", (b) => b.requestKey === requestKey);
  check(closed?.how === "answered", `request ${requestKey} closed ${show(closed)}, not answered`);
}

/**
 * Sends each decision, which must fail checkDecision for `req`: each must be refused rejected and leave the
 * request open.
 */
async function refusesBadDecisions(
  d: Driven,
  req: Extract<AgentEventBody, { type: "request_open" }>["request"],
  bad: readonly Decision[],
): Promise<void> {
  for (const decision of bad) {
    check(
      !checkDecision(req, decision).ok,
      `the contract's bad decision passes checkDecision: ${show(decision)}`,
    );
    const r = await d.dispatch(
      { op: "respond", requestKey: req.requestKey, decision },
      `respond ${show(decision)}`,
    );
    check(
      r.status === "refused" && r.reason === "rejected",
      `a decision failing checkDecision (${show(decision)} to a request offering ` +
        `${show(req.offered)}) must be refused rejected, got ${show(r)}`,
    );
    check(
      d.find("request_closed", (b) => b.requestKey === req.requestKey) === undefined,
      "a rejected decision closed the request",
    );
  }
}

/** Every permission decision outside what `req` offers, and an answer, which no permission request takes. */
function offPermission(
  req: Extract<AgentEventBody, { type: "request_open" }>["request"],
): Decision[] {
  const candidates: Decision[] = [
    { kind: "allow", scope: "once" },
    { kind: "allow", scope: "session" },
    { kind: "deny", message: "conformance denies" },
    { kind: "cancel" },
    { kind: "answer", answers: {} },
  ];
  return candidates.filter((c) => !checkDecision(req, c).ok);
}

/** A valid answer: the first option of every question, own words where there is no option. */
function validAnswer(questions: readonly Question[]): Decision {
  const answers: Record<string, { selected: string[]; other?: string }> = {};
  for (const q of questions) {
    const first = q.options[0];
    answers[q.id] =
      first === undefined
        ? { selected: [], other: "conformance answer" }
        : { selected: [first.label] };
  }
  return { kind: "answer", answers };
}

/** The restrictive value of each isolation field. */
const RESTRICTIVE: { [F in Isolation]-?: StartSpec[F] } = {
  tools: { only: { allow: [] } },
  settingSources: [],
  plugins: [],
  mcp: { strict: {} },
  systemPromptAppend: "conformance append",
  writeFence: "cwd",
  env: { only: {} },
};

/** A tool call the contract's in-process tool saw, with the number of events emitted at that moment. */
interface SeenCall {
  input: Json;
  ctx: InprocToolContext;
  at: number;
}

/** The contract's in-process tool: answers a marker text, and records each call. */
function conformanceTool(events: () => number): {
  tool: InprocTool;
  calls: SeenCall[];
  marker: string;
} {
  const calls: SeenCall[] = [];
  const marker = "conformance-inproc-answer";
  return {
    calls,
    marker,
    tool: {
      name: CONFORMANCE_TOOL,
      description: "Answers a fixed marker text.",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      run: (input, ctx) => {
        calls.push({ input, ctx, at: events() });
        return Promise.resolve({ content: [{ type: "text", text: marker }] });
      },
    },
  };
}

/** The spec with the contract's in-process server added to mcp.strict. */
function withConformanceServer(spec: StartSpec, tool: InprocTool): StartSpec {
  const strict = spec.mcp === "inherit" ? {} : spec.mcp.strict;
  return {
    ...spec,
    mcp: { strict: { ...strict, [CONFORMANCE_SERVER]: { transport: "inproc", tools: [tool] } } },
  };
}

function excused(role: ConformanceRole, caps: Capabilities): boolean {
  return excuse(role, caps) !== undefined;
}

/** A command of each op, well formed, for the undeclared-commands rule. */
const SAMPLE: { [K in CommandOp]: Extract<AgentCommand, { op: K }> } = {
  send: { op: "send", clientId: "conformance-undeclared", content: [text("undeclared")] },
  interrupt: { op: "interrupt" },
  withdraw: { op: "withdraw", clientId: "conformance-undeclared" },
  respond: { op: "respond", requestKey: "conformance-undeclared", decision: { kind: "cancel" } },
  configure: { op: "configure", settings: {} },
};

/** A value of every per-turn field; with the conformance server served, the tool choice allows it. */
function perTurnSample(served: boolean): Required<TurnInput> {
  return {
    systemPromptAppend: "conformance turn append",
    tools: {
      only: { allow: served ? [{ mcpServer: CONFORMANCE_SERVER }] : [{ family: "read" }] },
    },
    context: { conformance: "turn-one" },
  };
}

/** The third turn of per_turn_input: a tool choice that leaves the conformance server out. */
async function send3(d: Driven): Promise<string> {
  const turn: TurnInput = {
    tools: { only: { allow: [{ family: "read" }], deny: [{ mcpServer: CONFORMANCE_SERVER }] } },
  };
  await send(d, "c3", turn);
  const turnId = await turnOf(d, "c3");
  await ended(d, turnId);
  return turnId;
}

/** A strict server of each transport, for the transport rule of checkSpec. */
const TRANSPORT_SAMPLE: { [T in McpTransport]: McpServerSpec } = {
  stdio: { transport: "stdio", command: "conformance-server", args: [], env: {} },
  http: { transport: "http", url: "https://conformance.example.com/mcp" },
  inproc: { transport: "inproc", tools: [] },
};

type RoleRun = (make: BackendFactory, ctx: CaseContext) => Promise<void>;

const ROLES: { [R in ConformanceRole]: RoleRun } = {
  async plain_turn(make, ctx) {
    const d = await start(ctx, await make("plain_turn"));
    const meta = { conformance: "plain_turn", nested: { list: [1, "two", null], flag: true } };
    const content = [text("conformance plain turn")];
    const r = await d.dispatch({ op: "send", clientId: "c1", content, meta }, "send c1");
    check(r.status === "ok", `send c1 did not settle ok: ${show(r)}`);
    const turnId = await turnOf(d, "c1");
    const end = await ended(d, turnId);
    check(end.outcome === "completed", `the turn ended ${end.outcome}`);
    const prompt = promptOf(d, "c1");
    check(prompt !== undefined, "no prompt item carries clientId c1");
    ctx.equal(prompt.meta, meta, "the prompt item carries the send meta verbatim");
    ctx.equal(prompt.content, content, "the prompt item carries the send content verbatim");
    const texts = d
      .all("item_open")
      .filter((b) => b.kind === "text" && itemText(d, b.itemId) !== "");
    check(texts.length > 0, "the turn produced no text item with text");
    await finish(d);
  },

  async tool_auto(make, ctx) {
    const d = await start(ctx, await make("tool_auto"));
    await completeTurn(d, "c1");
    const tools = toolItems(d);
    check(tools.length > 0, "the turn ran no tool");
    for (const t of tools)
      check(
        toolStatus(d, t.itemId) === "completed",
        `tool ${t.itemId} ended ${toolStatus(d, t.itemId)}`,
      );
    check(d.find("request_open") === undefined, "an auto-approved tool raised a request");
    await finish(d);
  },

  async permission_allow(make, ctx) {
    const d = await start(ctx, await make("permission_allow"));
    if (excused("permission_allow", d.caps)) return await finish(d);
    await send(d, "c1");
    const turnId = await turnOf(d, "c1");
    const req = await waitRequest(d, "permission");
    check(
      req.offered.includes("allow_once"),
      `the request offers no allow_once: ${show(req.offered)}`,
    );
    check(req.tool !== undefined, "a permission request names its tool");
    // A decision the request did not offer, or one of another kind, never reaches the engine.
    await refusesBadDecisions(d, req, offPermission(req));
    const r = await d.dispatch(
      { op: "respond", requestKey: req.requestKey, decision: { kind: "allow", scope: "once" } },
      "respond allow",
    );
    check(r.status === "ok", `respond allow did not settle ok: ${show(r)}`);
    await closedAnswered(d, req.requestKey);
    const end = await ended(d, turnId);
    check(end.outcome === "completed", `the turn ended ${end.outcome}`);
    const item = req.itemId ?? toolItems(d)[0]?.itemId;
    check(item !== undefined, "the allowed tool has no item");
    check(toolStatus(d, item) === "completed", `the allowed tool ended ${toolStatus(d, item)}`);
    await finish(d);
  },

  async permission_deny(make, ctx) {
    const d = await start(ctx, await make("permission_deny"));
    if (excused("permission_deny", d.caps)) return await finish(d);
    await send(d, "c1");
    const turnId = await turnOf(d, "c1");
    const req = await waitRequest(d, "permission");
    check(req.offered.includes("deny"), `the request offers no deny: ${show(req.offered)}`);
    const r = await d.dispatch(
      {
        op: "respond",
        requestKey: req.requestKey,
        decision: { kind: "deny", message: "conformance denies" },
      },
      "respond deny",
    );
    check(r.status === "ok", `respond deny did not settle ok: ${show(r)}`);
    await closedAnswered(d, req.requestKey);
    await ended(d, turnId);
    const item = req.itemId ?? toolItems(d)[0]?.itemId;
    check(item !== undefined, "the denied tool has no item");
    check(toolStatus(d, item) === "denied", `the denied tool ended ${toolStatus(d, item)}`);
    await finish(d);
  },

  async permission_interrupt(make, ctx) {
    const d = await start(ctx, await make("permission_interrupt"));
    if (excused("permission_interrupt", d.caps)) return await finish(d);
    await send(d, "c1");
    const turnId = await turnOf(d, "c1");
    const req = await waitRequest(d, "permission");
    // A person who stops the turn while the engine waits for permission: nothing can answer the request
    // once the turn has ended, so the backend closes it first.
    const r = await d.dispatch({ op: "interrupt" }, "interrupt");
    check(r.status === "ok", `interrupt did not settle ok: ${show(r)}`);
    const end = await ended(d, turnId);
    check(end.outcome === "interrupted", `an interrupted turn ended ${end.outcome}`);
    check(!d.exited(), "an interrupt ended the session");
    const closed = d.index((b) => b.type === "request_closed" && b.requestKey === req.requestKey);
    const endAt = d.index((b) => b.type === "turn_ended" && b.turnId === turnId);
    check(
      closed >= 0 && closed < endAt,
      `the interrupt ended turn ${turnId} with request ${req.requestKey} still open; close it ` +
        "(cancelled, by the backend) before turn_ended",
    );
    const after = await d.dispatch(
      { op: "respond", requestKey: req.requestKey, decision: { kind: "allow", scope: "once" } },
      "respond after the interrupt",
    );
    check(
      after.status === "refused" && after.reason === "unknown_request",
      `a respond to a request the interrupt closed must be refused unknown_request, got ${show(after)}`,
    );
    const item = req.itemId ?? toolItems(d)[0]?.itemId;
    if (item !== undefined)
      check(
        toolStatus(d, item) !== "completed",
        "the tool ran although its permission request was interrupted",
      );
    await finish(d);
  },

  async question(make, ctx) {
    const s = await make("question");
    const d = await start(ctx, s);
    if (excused("question", d.caps)) return await finish(d);
    await send(d, "c1");
    const turnId = await turnOf(d, "c1");
    const req = await waitRequest(d, "question");
    const qs = req.questions ?? [];
    check(qs.length > 0, "a question request carries no questions");
    check(new Set(qs.map((q) => q.id)).size === qs.length, "question ids repeat");
    for (const q of qs)
      check(q.id !== q.prompt || q.prompt === "", `question id ${q.id} is its text`);
    const answer = validAnswer(qs);
    check(checkDecision(req, answer).ok, "the contract's answer fails checkDecision");
    const r = await d.dispatch(
      { op: "respond", requestKey: req.requestKey, decision: answer },
      "respond answer",
    );
    check(r.status === "ok", `the answer did not settle ok: ${show(r)}`);
    await closedAnswered(d, req.requestKey);
    const end = await ended(d, turnId);
    check(end.outcome === "completed", `the turn ended ${end.outcome}`);
    await finish(d);
  },

  async answer_validation(make, ctx) {
    const d = await start(ctx, await make("answer_validation"));
    if (excused("answer_validation", d.caps)) return await finish(d);
    await send(d, "c1");
    const turnId = await turnOf(d, "c1");
    const req = await waitRequest(d, "question");
    const qs = req.questions ?? [];
    check(qs.length > 0, "a question request carries no questions");
    const bad: Decision[] = [
      {
        kind: "answer",
        answers: Object.fromEntries(
          qs.map((q) => [q.id, { selected: ["conformance: no such option"] }]),
        ),
      },
      { kind: "answer", answers: {} },
      { kind: "allow", scope: "once" },
    ];
    await refusesBadDecisions(d, req, bad);
    const unknown = await d.dispatch(
      { op: "respond", requestKey: "conformance-unknown-request", decision: validAnswer(qs) },
      "respond to an unknown request",
    );
    check(
      unknown.status === "refused" && unknown.reason === "unknown_request",
      `a respond to an unknown request must be refused unknown_request, got ${show(unknown)}`,
    );
    const r = await d.dispatch(
      { op: "respond", requestKey: req.requestKey, decision: validAnswer(qs) },
      "respond",
    );
    check(r.status === "ok", `the valid answer did not settle ok: ${show(r)}`);
    await closedAnswered(d, req.requestKey);
    await ended(d, turnId);
    await finish(d);
  },

  async interrupt_mid_turn(make, ctx) {
    const d = await start(ctx, await make("interrupt_mid_turn"));
    await send(d, "c1");
    const turnId = await turnOf(d, "c1");
    const r = await d.dispatch({ op: "interrupt" }, "interrupt");
    check(r.status === "ok", `interrupt did not settle ok: ${show(r)}`);
    const end = await ended(d, turnId);
    check(end.outcome === "interrupted", `an interrupted turn ended ${end.outcome}`);
    check(!d.exited(), "an interrupt ended the session");
    for (const t of toolItems(d)) {
      const status = toolStatus(d, t.itemId);
      check(
        status === undefined || TERMINALS.includes(status),
        `an interrupted turn left tool ${t.itemId} ${status}`,
      );
    }
    checkEnding(d, "stopped", "an answer that a person stopped");
    await completeTurn(d, "c2");
    await finish(d);
  },

  async send_mid_turn(make, ctx) {
    const d = await start(ctx, await make("send_mid_turn"));
    // The busy refusal under midTurnSend none is checked by "what is not announced is refused".
    if (excused("send_mid_turn", d.caps)) return await finish(d);
    await send(d, "c1");
    const first = await turnOf(d, "c1");
    const r = await d.dispatch(
      { op: "send", clientId: "c2", content: [text("conformance second prompt")] },
      "send c2 mid turn",
    );
    const queues = d.caps.midTurnSend === "queue";
    const waits = r.status === "ok" && r.delivery === "queued";
    // A backend that steers may hold the message until the running step is over.
    check(
      waits || (!queues && r.status === "ok" && r.delivery === "steered"),
      `a mid-turn send must settle ok ${queues ? "queued" : "steered, or queued until it is read"}, got ${show(r)}`,
    );
    await d.waitFor(() => promptOf(d, "c2") !== undefined, "the prompt item of c2");
    await ended(d, first);
    if (queues) {
      const second = await turnOf(d, "c2");
      check(second !== first, "the queued send ran in the turn it was queued behind");
      const end = await ended(d, second);
      check(end.outcome === "completed", `the queued turn ended ${end.outcome}`);
    } else {
      check(
        d.find("turn_started", (b) => b.clientIds.includes("c2") && b.turnId !== first) ===
          undefined,
        "a steered send started a turn of its own",
      );
      if (waits)
        check(
          closedAs(d, "c2") === "steered",
          `the turn ended and the message that waited for it was closed ${closedAs(d, "c2")}, not steered`,
        );
    }
    await finish(d);
  },

  async interrupt_waiting(make, ctx) {
    const d = await start(ctx, await make("interrupt_waiting"));
    if (excused("interrupt_waiting", d.caps)) return await finish(d);
    await send(d, "c1");
    const first = await turnOf(d, "c1");
    const r = await d.dispatch(
      { op: "send", clientId: "c2", content: [text("conformance second prompt")] },
      "send c2 mid turn",
    );
    check(r.status === "ok", `a mid-turn send did not settle ok: ${show(r)}`);
    const stop = await d.dispatch({ op: "interrupt" }, "interrupt");
    check(stop.status === "ok", `interrupt did not settle ok: ${show(stop)}`);
    const end = await ended(d, first);
    check(end.outcome === "interrupted", `an interrupted turn ended ${end.outcome}`);
    // A message the engine took at once waits for nothing. One that waited goes back to the person.
    if (r.delivery === "queued") {
      const itemId = promptOf(d, "c2")?.itemId;
      const closed = d.index((b) => b.type === "item_final" && b.itemId === itemId);
      const endAt = d.index((b) => b.type === "turn_ended" && b.turnId === first);
      check(
        closed >= 0 && closed < endAt && closedAs(d, "c2") === "withdrawn",
        "the interrupt left the waiting message c2 open; close it withdrawn before turn_ended",
      );
    }
    await completeTurn(d, "c3");
    check(
      d.find("turn_started", (b) => b.clientIds.includes("c2")) === undefined,
      "a message that waited during the interrupt started an answer",
    );
    await finish(d);
  },

  async crash_mid_turn(make, ctx) {
    const d = await start(ctx, await make("crash_mid_turn"));
    if (excused("crash_mid_turn", d.caps)) return await finish(d);
    await send(d, "c1");
    await turnOf(d, "c1");
    await d.waitFor(() => d.exited(), "the engine to crash");
    const exit = d.find("session_exited");
    check(exit?.reason === "crashed", `a crash must exit crashed, got ${show(exit)}`);
    if (exit.resumable) checkEnding(d, "interrupted", "an answer that a crash cut off");
    const after = await d.dispatch(
      { op: "send", clientId: "c2", content: [text("after the crash")] },
      "send after exit",
    );
    check(
      after.status === "refused" && after.reason === "not_running",
      `a send after exit must be refused not_running, got ${show(after)}`,
    );
    await finish(d);
  },

  async resume(make, ctx) {
    const s = await make("resume");
    check(
      s.spec.resume !== undefined,
      "the factory's spec for the resume role names no handle to resume: it must set spec.resume",
    );
    const d = await start(ctx, s);
    const ready = d.find("session_ready");
    check(
      ready?.handle === s.spec.resume,
      `a resumed session keeps its handle; got ${ready?.handle}`,
    );
    await completeTurn(d, "c1");
    await finish(d);
  },

  async resume_after_idle_stop(make, ctx) {
    const s = await make("resume_after_idle_stop");
    const one = await start(ctx, s);
    const handle = one.find("session_ready")?.handle;
    check(handle !== undefined, "no handle");
    await completeTurn(one, "c1");
    await finish(one);
    const exit = one.find("session_exited");
    check(
      exit?.reason === "stopped" && exit.resumable,
      `a stopped session must exit stopped and resumable, got ${show(exit)}`,
    );
    const two = await start(ctx, s, { ...s.spec, resume: handle });
    check(two.find("session_ready")?.handle === handle, "the resumed session has another handle");
    await completeTurn(two, "c2");
    await finish(two);
  },

  async mint_handle(make, ctx) {
    const s = await make("mint_handle");
    // The refusal of a handle the backend cannot mint is checked by "a spec checkSpec refuses exits
    // spec_rejected".
    if (excused("mint_handle", s.backend.capabilities())) return;
    check(
      s.spec.handle !== undefined,
      "the factory's spec for the mint_handle role names no handle: it must set spec.handle to the " +
        "handle to mint",
    );
    const d = await start(ctx, s);
    check(
      d.find("session_ready")?.handle === s.spec.handle,
      "the session did not take the minted handle",
    );
    await completeTurn(d, "c1");
    await finish(d);
  },

  async fork(make, ctx) {
    const s = await make("fork");
    if (excused("fork", s.backend.capabilities())) return;
    check(
      s.spec.resume !== undefined && s.spec.fork === true,
      "the factory's spec for the fork role must set resume to a handle the backend can resume, " +
        "and fork to true",
    );
    const d = await start(ctx, s);
    const handle = d.find("session_ready")?.handle;
    check(
      handle !== undefined && handle !== s.spec.resume,
      `a fork needs a new handle, got ${handle}`,
    );
    await completeTurn(d, "c1");
    await finish(d);
  },

  async configure(make, ctx) {
    const d = await start(ctx, await make("configure"));
    if (excused("configure", d.caps)) return await finish(d);
    const ready = d.find("session_ready");
    check(ready !== undefined, "no session_ready");
    const pick = (key: keyof Settings, offered?: readonly string[]): Settings | undefined => {
      const other = offered?.find((v) => v !== ready.settings[key]);
      return other === undefined ? undefined : { [key]: other };
    };
    const wanted =
      pick("model", ready.offers?.models) ??
      pick("effort", ready.offers?.efforts) ??
      pick("mode", ready.offers?.modes);
    check(
      wanted !== undefined,
      "configure is announced, but session_ready offers no value that differs from the current " +
        "settings; the role's fixture must offer at least two values of one setting",
    );
    const [key, value] = Object.entries(wanted)[0] ?? [];
    check(key !== undefined, "no setting to change");
    const from = d.events.length;
    const r = await d.dispatch({ op: "configure", settings: wanted }, "configure");
    check(r.status === "ok", `configure did not settle ok: ${show(r)}`);
    const applies = (st?: Settings): boolean => st !== undefined && Reflect.get(st, key) === value;
    if (d.caps.liveSettings) {
      await d.waitFor(
        () => d.index((b) => b.type === "settings" && applies(b.settings), from) >= 0,
        "the settings event applying the change",
      );
    } else {
      await d.waitFor(
        () => d.index((b) => b.type === "settings" && applies(b.pending), from) >= 0,
        "the settings event holding the change as pending",
      );
      const turnId = await completeTurn(d, "c1");
      const started = d.index((b) => b.type === "turn_started" && b.turnId === turnId);
      const end = d.index((b) => b.type === "turn_ended" && b.turnId === turnId);
      const applied = d.index((b) => b.type === "settings" && applies(b.settings), started);
      check(applied >= 0 && applied < end, "pending settings were not applied in the next turn");
    }
    await finish(d);
  },

  async auth_required(make, ctx) {
    const d = drive(await make("auth_required"));
    ctx.onCleanup(() => {
      if (!d.exited()) void d.session.stop().catch(() => {});
    });
    // A backend that can check sign-in at start exits before session_ready. One that learns of it only
    // from the engine's first answer (no engine process to probe) exits on the first send instead.
    await d.waitFor(() => d.exited() || d.find("session_ready") !== undefined, "session_exited");
    if (!d.exited()) {
      await d.dispatch(
        { op: "send", clientId: "c-auth", content: [text("needs auth")] },
        "the first send",
      );
      await d.waitFor(() => d.exited(), "session_exited after the first send");
    }
    const exit = d.find("session_exited");
    check(exit?.reason === "auth_required", `expected exit auth_required, got ${show(exit)}`);
    check(
      d.find("turn_ended", (b) => b.outcome === "completed") === undefined &&
        d.find("item_open", (b) => b.kind !== "prompt") === undefined,
      "a turn produced output without auth",
    );
    const r = await d.dispatch(
      { op: "send", clientId: "c1", content: [text("no auth")] },
      "send after exit",
    );
    check(
      r.status === "refused" && r.reason === "not_running",
      `a send after exit must be refused not_running, got ${show(r)}`,
    );
    await finish(d);
  },

  async isolation_rejected(make, ctx) {
    const s = await make("isolation_rejected");
    const caps = s.backend.capabilities();
    if (excused("isolation_rejected", caps)) return;
    // One spec per unproven field, restrictive in that field only: each must be refused on its own.
    for (const field of ISOLATION) {
      if (caps.isolation.includes(field)) continue;
      const spec: StartSpec = { ...s.spec };
      Reflect.set(spec, field, RESTRICTIVE[field]);
      await rejects(ctx, s, `a restrictive ${field}, which the backend did not prove`, spec);
    }
  },

  async inproc_tool(make, ctx) {
    const s = await make("inproc_tool");
    const caps = s.backend.capabilities();
    if (excused("inproc_tool", caps)) return;
    let d: Driven | undefined;
    const echo = conformanceTool(() => d?.events.length ?? 0);
    d = await start(ctx, s, withConformanceServer(s.spec, echo.tool));
    await completeTurn(d, "c1");
    check(echo.calls.length > 0, "the in-process tool never ran");
    for (const c of echo.calls) {
      check(c.ctx.signal instanceof AbortSignal, "the tool got no abort signal");
      if (caps.callIds) check(!!c.ctx.callId, "callIds is announced, yet the call has no callId");
    }
    const items = toolItems(d).filter((b) => b.tool?.server === CONFORMANCE_SERVER);
    check(items.length > 0, `no tool item names the server ${CONFORMANCE_SERVER}`);
    for (const item of items) {
      check(
        toolStatus(d, item.itemId) === "completed",
        `the in-process tool ended ${toolStatus(d, item.itemId)}`,
      );
      check(
        show(toolOutput(d, item.itemId)).includes(echo.marker),
        "the tool item does not carry the tool's answer",
      );
    }
    await finish(d);
  },

  async recover_call(make, ctx) {
    // Once with a tool that recorded the lost call, once with a tool that knows nothing about it.
    for (const recorded of [true, false]) {
      const s = await make("recover_call");
      if (excused("recover_call", s.backend.capabilities())) return;
      const { toolResults } = s;
      check(
        toolResults !== undefined,
        "the factory's subject for the recover_call role must say what the model was given: it must set toolResults",
      );
      const runs: InprocToolContext[] = [];
      const asked: LostCallContext[] = [];
      const { tool: echo, marker } = conformanceTool(() => 0);
      const spec = withConformanceServer(s.spec, {
        ...echo,
        run: (_, call) => {
          runs.push(call);
          return new Promise(() => {}); // the host dies before the call reports back
        },
        recover: (call) => {
          asked.push(call);
          return Promise.resolve(recorded ? { content: marker } : undefined);
        },
      });
      const lost = await start(ctx, s, spec);
      const handle = lost.find("session_ready")?.handle;
      check(handle !== undefined, "no handle");
      await send(lost, "c1");
      await lost.waitFor(() => runs.length > 0, "the in-process tool to run");
      const callId = runs[0]?.callId;
      check(!!callId, "the call has no callId, so nobody could find it again");
      // The host is gone: the first session is never heard again, and another takes up its handle.
      const next = await start(ctx, s, { ...spec, resume: handle });
      await completeTurn(next, "c2");
      check(runs.length === 1, "the lost call was run again");
      check(asked.length > 0, "the tool was never asked what became of the lost call");
      for (const call of asked)
        check(
          call.callId === callId,
          `recover was asked about ${call.callId}, but the call was ${callId}`,
        );
      const want = recorded ? marker : UNKNOWN_OUTCOME;
      check(
        show(toolResults()).includes(want),
        `the model was not given ${recorded ? "the recorded result" : "UNKNOWN_OUTCOME"} of the lost call`,
      );
      const item = lost.find("item_open", (b) => b.kind === "tool")?.itemId;
      const found = next.find("item_final", (b) => b.itemId === item);
      check(
        recorded ? found?.lost === true && found.status === "completed" : found === undefined,
        recorded
          ? "the chat was not told the recorded result: emit an item_final{lost: true} for the item of the call"
          : "the chat was told a result that nobody knows",
      );
      await finish(next);
    }
  },

  async per_turn_input(make, ctx) {
    const s = await make("per_turn_input");
    const caps = s.backend.capabilities();
    // The unsupported refusal of a field outside perTurn is checked by "what is not announced is refused".
    if (excused("per_turn_input", caps)) return;
    // Effects are observed through the contract's in-process tool: `context` by what the tool sees, `tools`
    // by the tool being kept out of a turn whose tool choice leaves its server out. systemPromptAppend has
    // no channel the contract can see; a backend shows it in its recorded fixtures.
    const served = caps.mcpTransports.includes("inproc") && caps.isolation.includes("mcp");
    let d: Driven | undefined;
    const echo = conformanceTool(() => d?.events.length ?? 0);
    d = await start(ctx, s, served ? withConformanceServer(s.spec, echo.tool) : s.spec);
    const turn: TurnInput = {};
    for (const field of caps.perTurn) Reflect.set(turn, field, perTurnSample(served)[field]);
    const one = await completeTurn(d, "c1", turn);
    const oneEnd = d.index((b) => b.type === "turn_ended" && b.turnId === one);
    const two = await completeTurn(d, "c2");
    const twoEnd = d.events.length;
    if (served) {
      const inOne = echo.calls.filter((c) => c.at <= oneEnd);
      const inTwo = echo.calls.filter((c) => c.at > oneEnd && c.at <= twoEnd);
      check(
        inOne.length > 0 && inTwo.length > 0,
        "the role's script must call the in-process tool in its first two turns",
      );
      for (const [turnId, calls] of [
        [one, inOne],
        [two, inTwo],
      ] as const)
        for (const { ctx: seen } of calls)
          check(
            seen.turnId === undefined || seen.turnId === turnId,
            "the tool sees the ID of another turn",
          );
      if (caps.callIds) {
        const ids = echo.calls.map((c) => c.ctx.callId);
        check(new Set(ids).size === ids.length, `two calls share a callId: ${show(ids)}`);
      }
      if (caps.perTurn.includes("context")) {
        for (const c of inOne)
          ctx.equal(
            c.ctx.context,
            perTurnSample(served).context,
            "the tool sees the turn's context",
          );
        for (const c of inTwo)
          ctx.equal(c.ctx.context, undefined, "the next turn's tool sees no context");
      }
      if (caps.perTurn.includes("tools")) {
        const before = echo.calls.length;
        const three = await send3(d);
        check(
          echo.calls.length === before,
          "turn.tools left the conformance server out, yet its tool ran in that turn",
        );
        const items = toolItems(d).filter(
          (b) => b.turnId === three && b.tool?.server === CONFORMANCE_SERVER,
        );
        for (const item of items)
          check(
            toolStatus(d, item.itemId) === "denied",
            `a tool turn.tools leaves out ended ${toolStatus(d, item.itemId)}, not denied`,
          );
      }
    }
    await finish(d);
  },

  async notice_after_turn_end(make, ctx) {
    const d = await start(ctx, await make("notice_after_turn_end"));
    const turnId = await completeTurn(d, "c1");
    const end = d.index((b) => b.type === "turn_ended" && b.turnId === turnId);
    await d.waitFor(
      () => d.index((b) => b.type === "notice", end) >= 0,
      "a notice after turn_ended",
    );
    check(
      d.index((b) => b.type === "turn_started", end) < 0,
      "a notice after turn_ended reopened a turn",
    );
    await finish(d);
  },

  async history(make, ctx) {
    const s = await make("history");
    const caps = s.backend.capabilities();
    if (excused("history", caps)) return;
    const backend = s.backend;
    check(
      backend.readHistory !== undefined && backend.listHistory !== undefined,
      "history is announced but not provided",
    );
    const d = await start(ctx, s);
    const handle = d.find("session_ready")?.handle;
    check(handle !== undefined, "no handle");
    await completeTurn(d, "c1");
    await finish(d);
    const handles: string[] = [];
    for await (const entry of backend.listHistory({ cwd: s.spec.cwd })) {
      handles.push(entry.handle);
      check(handles.length <= 1000, "listHistory does not end");
    }
    check(handles.includes(handle), `listHistory lacks the session ${handle}: ${show(handles)}`);
    const read = await settles("readHistory", () =>
      backend.readHistory?.(handle, { cwd: s.spec.cwd }),
    );
    check(read?.ok === true, `readHistory failed: ${show(read)}`);
    const bodies = read.value;
    check(
      checkEventInvariants(bodies).every((p) => !p.includes("not an agent event")),
      "readHistory returns malformed bodies",
    );
    check(
      bodies.some((b) => b.type === "item_open" && b.kind === "prompt"),
      "the history holds no prompt item",
    );
    check(
      bodies.some((b) => b.type === "item_open" && b.kind === "text"),
      "the history holds no text item",
    );
    const missing = await settles("readHistory", () =>
      backend.readHistory?.("conformance-unknown-handle", { cwd: s.spec.cwd }),
    );
    check(
      missing?.ok === false &&
        HistoryFailures.is(missing.error) &&
        missing.error.kind === "not_found",
      `readHistory of an unknown handle must fail not_found, got ${show(missing)}`,
    );
  },
};

/** Values no AgentCommand schema accepts. */
const HOSTILE: readonly unknown[] = [
  null,
  undefined,
  42,
  "send",
  {},
  { op: "conformance-no-such-op" },
  { op: "send" },
  { op: "send", clientId: "", content: [] },
  { op: "send", clientId: "c-hostile", content: "not parts" },
  // Text the log cannot store: its prompt item would never reach the screen.
  { op: "send", clientId: "c-hostile", content: [{ type: "text", text: "pasted\u0000output" }] },
  { op: "send", clientId: "c-hostile", content: [{ type: "text", text: "half \ud83c" }] },
  { op: "respond", requestKey: "x", decision: { kind: "conformance-no-such-kind" } },
  { op: "configure", settings: { model: 7 } },
];

const GENERAL: ContractCase<BackendFactory>[] = [
  {
    name: "a spec checkSpec refuses exits spec_rejected",
    run: async (make, ctx) => {
      const s = await make("isolation_rejected");
      const caps = s.backend.capabilities();
      const resume = (await make("resume")).spec.resume;
      const specs: [string, StartSpec][] = [
        ["a malformed spec", { ...s.spec, cwd: "" }],
        ["a fork without resume", { ...s.spec, fork: true }],
      ];
      if (resume !== undefined)
        specs.push([
          "a handle beside resume without fork",
          { ...s.spec, resume, handle: "conformance-other-handle" },
        ]);
      if (!caps.limits.includes("maxTurns"))
        specs.push([
          "limits.maxTurns, which the backend does not enforce",
          { ...s.spec, limits: { maxTurns: 1 } },
        ]);
      if (caps.isolation.includes("mcp"))
        for (const transport of MCP_TRANSPORTS)
          if (!caps.mcpTransports.includes(transport))
            specs.push([
              `a strict server over ${transport}, which the backend does not support`,
              { ...s.spec, mcp: { strict: { [CONFORMANCE_SERVER]: TRANSPORT_SAMPLE[transport] } } },
            ]);
      // Built here, not taken from the factory: the factory owes a minted handle or a fork spec only for
      // the roles it plays, and a backend without the capability is excused from those.
      const { resume: _resume, fork: _fork, handle: _handle, ...plain } = s.spec;
      if (!caps.mintHandle)
        specs.push([
          "a handle to mint without mintHandle",
          { ...plain, handle: "conformance-minted-handle" },
        ]);
      if (!caps.fork)
        specs.push([
          "a fork without capabilities.fork",
          { ...plain, resume: resume ?? "conformance-fork-source", fork: true },
        ]);
      for (const [what, spec] of specs) await rejects(ctx, s, what, spec);
    },
  },
  {
    name: "what is not announced is refused",
    run: async (make, ctx) => {
      const d = await start(ctx, await make("send_mid_turn"));
      const full = perTurnSample(false);
      for (const field of TURN_INPUT_FIELDS) {
        if (d.caps.perTurn.includes(field)) continue;
        const clientId = `c-unsupported-${field}`;
        const r = await d.dispatch(
          { op: "send", clientId, content: [text("unsupported")], turn: { [field]: full[field] } },
          `send with turn.${field}`,
        );
        check(
          r.status === "refused" && r.reason === "unsupported",
          `turn.${field} is not in perTurn and must be refused unsupported, got ${show(r)}`,
        );
        check(promptOf(d, clientId) === undefined, "a refused send opened a prompt item");
      }
      if (d.caps.midTurnSend === "none") {
        await send(d, "c1");
        const first = await turnOf(d, "c1");
        const r = await d.dispatch(
          { op: "send", clientId: "c2", content: [text("conformance second prompt")] },
          "send c2 mid turn",
        );
        check(
          r.status === "refused" && r.reason === "busy",
          `a mid-turn send without midTurnSend must be refused busy, got ${show(r)}`,
        );
        check(promptOf(d, "c2") === undefined, "a send refused busy opened a prompt item");
        await ended(d, first);
      }
      await finish(d);
    },
  },
  {
    name: "capabilities are announced and consistent",
    run: async (make) => {
      const s = await make("plain_turn");
      const caps = s.backend.capabilities();
      const parsed = CapabilitiesSchema.safeParse(caps);
      check(
        parsed.success,
        `capabilities are malformed: ${parsed.error?.issues[0]?.message ?? ""}`,
      );
      const again = s.backend.capabilities();
      check(show(again) === show(caps), "capabilities() changes between calls");
      for (const op of ["send", "interrupt"] as const)
        check(caps.commands.includes(op), `capabilities.commands lacks ${op}`);
      if (caps.requestKinds.length > 0)
        check(caps.commands.includes("respond"), "requests without the respond command");
      const has = s.backend.readHistory !== undefined && s.backend.listHistory !== undefined;
      const none = s.backend.readHistory === undefined && s.backend.listHistory === undefined;
      check(
        caps.history ? has : none,
        `capabilities.history is ${caps.history} but the history methods disagree`,
      );
      if (caps.mcpTransports.length > 0)
        check(
          caps.isolation.includes("mcp"),
          "MCP servers are passed only as strict mcp, which isolation must prove",
        );
      if (caps.callIds)
        check(caps.mcpTransports.includes("inproc"), "callIds without in-process tools");
      if (caps.recoversCalls)
        check(caps.callIds === true, "recoversCalls without callIds, by which a call is found");
    },
  },
  {
    name: "dispatch never throws on hostile commands",
    run: async (make, ctx) => {
      const d = await start(ctx, await make("plain_turn"));
      const before = d.events.length;
      for (const value of HOSTILE) {
        const r = await d.dispatch(value, `the hostile value ${show(value)}`);
        check(
          r.status === "refused" && (r.reason === "rejected" || r.reason === "unsupported"),
          `the hostile value ${show(value)} must be refused rejected or unsupported, got ${show(r)}`,
        );
      }
      const unknown = await d.dispatch(
        { op: "respond", requestKey: "conformance-unknown-request", decision: { kind: "cancel" } },
        "respond to an unknown request",
      );
      if (d.caps.commands.includes("respond"))
        check(
          unknown.status === "refused" && unknown.reason === "unknown_request",
          `a respond to an unknown request must be refused unknown_request, got ${show(unknown)}`,
        );
      check(
        d.events.slice(before).every((b) => b.type === "notice"),
        `hostile commands reached the engine: ${show(d.events.slice(before).map((b) => b.type))}`,
      );
      // A clientId names one send: a retry of it (after a dropped connection, say) must not run twice.
      await completeTurn(d, "c-repeat");
      const repeat = await d.dispatch(
        { op: "send", clientId: "c-repeat", content: [text("conformance prompt c-repeat")] },
        "a repeated send of c-repeat",
      );
      check(
        repeat.status === "refused" && repeat.reason === "rejected",
        `a send that repeats a clientId must be refused rejected, got ${show(repeat)}`,
      );
      check(
        d.all("item_open").filter((b) => b.kind === "prompt" && b.clientId === "c-repeat")
          .length === 1,
        "a repeated clientId opened a second prompt item",
      );
      await finish(d);
    },
  },
  {
    name: "undeclared commands are refused unsupported",
    run: async (make, ctx) => {
      const d = await start(ctx, await make("plain_turn"));
      const before = d.events.length;
      for (const op of COMMAND_OPS) {
        if (d.caps.commands.includes(op)) continue;
        const r = await d.dispatch(SAMPLE[op], `the undeclared ${op}`);
        check(
          r.status === "refused" && r.reason === "unsupported",
          `the undeclared ${op} must be refused unsupported, got ${show(r)}`,
        );
      }
      check(d.events.length === before, "an undeclared command reached the engine");
      await finish(d);
    },
  },
  {
    name: "stop resolves after session_exited",
    run: async (make, ctx) => {
      // Stopped before session_ready, as when a person closes the tab while the engine starts: stop()
      // still resolves after exactly one session_exited, and nothing follows it.
      const subject = await make("plain_turn");
      const early = drive(subject);
      ctx.onCleanup(() => {
        if (!early.exited()) void early.session.stop().catch(() => {});
      });
      await early.stop();
      // Whatever the backend had scheduled for its start runs now, and must emit nothing after the exit.
      await subject.clock.advance(early.caps.settleBoundMs);
      early.checkInvariants();
      const earlyExit = early.find("session_exited");
      check(
        earlyExit?.reason === "stopped",
        `stop() before session_ready must exit stopped, got ${show(earlyExit)}`,
      );
      const unready = await early.dispatch(
        { op: "send", clientId: "c1", content: [text("after an early stop")] },
        "send after an early stop",
      );
      check(
        unready.status === "refused" && unready.reason === "not_running",
        `a send after stop must be refused not_running, got ${show(unready)}`,
      );
      const d = await start(ctx, await make("plain_turn"));
      await finish(d);
      const exit = d.find("session_exited");
      check(exit?.reason === "stopped", `stop() must exit stopped, got ${show(exit)}`);
      await d.stop();
      const r = await d.dispatch(
        { op: "send", clientId: "c1", content: [text("after stop")] },
        "send after stop",
      );
      check(
        r.status === "refused" && r.reason === "not_running",
        `a send after stop must be refused not_running, got ${show(r)}`,
      );
      d.checkInvariants();
    },
  },
];

export const backendContract: Contract<BackendFactory> = defineContract("backend", [
  ...CONFORMANCE_ROLES.map(
    (role): ContractCase<BackendFactory> => ({
      name: role,
      run: (make, ctx) => ROLES[role](make, ctx),
    }),
  ),
  ...GENERAL,
]);
