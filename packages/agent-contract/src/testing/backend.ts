// agent-contract/testing/backend (neutral): createScriptedBackend, an AgentBackend whose engine plays a
// script on the injected clock, and ROLE_SCRIPTS, the scripts of every conformance role. It passes the whole
// backendContract; chat-state records its row goldens from the same scripts.
import type { Json } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { assertNever, err, ok, type Result } from "@keel-kit/result";
import {
  type AgentBackend,
  type AgentSession,
  type BackendDeps,
  type Capabilities,
  type HistoryEntry,
  type HistoryFailure,
  HistoryFailures,
  type InprocTool,
  lostCallResult,
  type Outcome,
  type Settled,
  type StartSpec,
  UNKNOWN_OUTCOME,
} from "../backend.ts";
import { checkSpec } from "../check-spec.ts";
import {
  type BackendFactory,
  CONFORMANCE_SERVER,
  CONFORMANCE_TOOL,
  type ConformanceRole,
} from "../contracts/roles.ts";
import { checkDecision, joinAnswer } from "../decision.ts";
import type { AgentEventBody } from "../events.ts";
import {
  type AgentCommand,
  AgentCommandSchema,
  type AgentRequest,
  type Decision,
  type Notice,
  type Offers,
  type Question,
  type Settings,
  type ToolCall,
  type ToolSelector,
  type ToolsOnly,
  type Usage,
} from "../schemas.ts";
import type {
  ExitReason,
  Refusal,
  Risk,
  TerminalToolStatus,
  TurnEndReason,
  TurnOutcome,
} from "../sets.ts";

/** One thing the engine does within a turn. */
export type TurnStep =
  /** A text item: open, `deltas` text deltas (default 2), final. */
  | { text: string; deltas?: number }
  /** A reasoning item with its whole text in one delta. */
  | { reasoning: string }
  /**
   * A tool item. With `ask`, a permission request comes first: allow runs it, deny ends it denied, cancel
   * ends it cancelled. `status` is its end (default completed).
   */
  | {
      tool: ToolCall;
      output?: Json;
      status?: TerminalToolStatus;
      ask?: boolean;
      risk?: Risk;
      enrich?: Record<string, Json>;
    }
  /** A question request; the answer is echoed as a text item. */
  | { question: readonly Question[] }
  /** A form request; the submitted content is echoed as a text item. */
  | { form: { schema: Json; title?: string } }
  /** Runs an in-process tool of the spec's strict MCP servers with the turn's context. */
  | { inproc: { server: string; tool: string; input: Json } }
  | { notice: Notice }
  /** Waits `ms` on the clock; an interrupt ends the wait. */
  | { wait: number }
  /** The engine dies: session_exited crashed, resumable. */
  | { crash: string }
  /** The turn ends failed with this error, and with `reason` as at a limit. */
  | { fail: string; reason?: TurnEndReason };

/** One turn: its steps, its usage and cost, and notices the engine reports after turn_ended. */
export interface TurnScript {
  steps: readonly TurnStep[];
  usage?: Usage;
  costUsd?: number;
  after?: readonly Notice[];
}

/**
 * What one started session's engine does. `exit` makes the start fail before session_ready (auth_required,
 * spawn_failed, ...). Each send that starts a turn plays the next of `turns`; once they run out, a turn
 * answers with one text item. `settings` and `offers` are announced at session_ready.
 */
export interface BackendScript {
  exit?: { reason: ExitReason; message?: string };
  turns?: readonly TurnScript[];
  settings?: Settings;
  offers?: Offers;
}

export interface ScriptedBackendOptions {
  capabilities: Capabilities;
  /** One script per start, in order; the last repeats. */
  scripts: readonly BackendScript[];
  id?: string;
  /** Sessions that exist before the first start, by handle, for resume and fork. */
  history?: Readonly<Record<string, readonly AgentEventBody[]>>;
  /**
   * Under midTurnSend steer, a message waits until the running step is over instead of being taken at once. One
   * that waits after the last step is read and answered in the same turn.
   */
  readsBetweenSteps?: boolean;
}

/** The backend, the specs it was started with, what its model was given, and the bodies it emitted per handle. */
export interface ScriptedBackend extends AgentBackend {
  readonly starts: readonly StartSpec[];
  /** The results of in-process tool calls as the model got them, those of lost calls included. */
  readonly toolResults: readonly Json[];
  readonly stored: ReadonlyMap<string, readonly AgentEventBody[]>;
}

const DEFAULT_TURN: TurnScript = { steps: [{ text: "Scripted reply." }] };

function refused(reason: Refusal, message?: string): Settled {
  return message === undefined
    ? { status: "refused", reason }
    : { status: "refused", reason, message };
}

function matches(sel: ToolSelector, call: ToolCall): boolean {
  if ("name" in sel) return sel.name === call.name;
  if ("family" in sel) return sel.family === call.family;
  return sel.mcpServer === call.server;
}
/** Whether the tool choice lets `call` run. */
function allowed(tools: ToolsOnly | undefined, call: ToolCall): boolean {
  if (tools === undefined) return true;
  const { allow, deny = [] } = tools.only;
  return allow.some((s) => matches(s, call)) && !deny.some((s) => matches(s, call));
}

/** Splits text into n pieces of about equal length (the last takes the rest). */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * `text` cut into at most `n` pieces between graphemes, so no piece holds half a surrogate pair (which
 * the log cannot store) or half an emoji.
 */
function pieces(text: string, n: number): string[] {
  const points = Array.from(GRAPHEMES.segment(text), (g) => g.segment);
  const count = Math.max(1, Math.min(n, points.length));
  const size = Math.ceil(points.length / count);
  const out: string[] = [];
  for (let i = 0; i < points.length; i += size) out.push(points.slice(i, i + size).join(""));
  return out.length === 0 ? [""] : out;
}

/** Resolves undefined once `signal` aborts (at once when it already has). */
function whenAborted(signal: AbortSignal): Promise<undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(undefined);
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
}

/** How a turn ends. */
interface TurnEnd {
  outcome: TurnOutcome;
  reason?: TurnEndReason;
  error?: string;
}

interface Pending {
  readonly resolve: (s: Settled) => void;
}

/** An in-process call without a result, and its item in the chat. */
interface LostCall {
  server: string;
  tool: string;
  itemId: string;
}

class Interrupted {
  readonly interrupted = true;
}

/**
 * An AgentBackend over scripts. It keeps the contract itself: checkSpec before anything starts (a failure
 * exits spec_rejected), a resume of an unknown handle exits spec_rejected, malformed commands are refused
 * rejected, undeclared ones unsupported, a send whose clientId this handle has already seen rejected,
 * per-turn fields outside capabilities.perTurn unsupported, responds
 * that fail checkDecision rejected with the request left open, mid-turn sends follow midTurnSend (a queued
 * send leaves the queue one per turn, in order, with its own TurnInput, and the session counts as busy until
 * it has; an interrupt closes every message that waits withdrawn and ends a running in-process tool without
 * waiting for it), an in-process call whose host went away gets its result through lostCallResult at the next
 * turn of its handle, settings
 * apply live or at the next turn after capabilities.liveSettings. Everything the engine does runs on
 * deps.clock; ids come from deps.ids.
 */
export function createScriptedBackend(o: ScriptedBackendOptions): ScriptedBackend {
  const caps = o.capabilities;
  const stored = new Map<string, AgentEventBody[]>();
  for (const [handle, bodies] of Object.entries(o.history ?? {})) stored.set(handle, [...bodies]);
  const starts: StartSpec[] = [];
  const toolResults: Json[] = [];
  /** Per handle, the in-process calls that have no result yet, by callId. They outlive the host. */
  const unfinished = new Map<string, Map<string, LostCall>>();
  const callsOf = (h: string): Map<string, LostCall> => {
    const calls = unfinished.get(h) ?? new Map<string, LostCall>();
    unfinished.set(h, calls);
    return calls;
  };

  const readHistory = (
    handle: string,
  ): Promise<Result<readonly AgentEventBody[], HistoryFailure>> => {
    const bodies = stored.get(handle);
    return Promise.resolve(
      bodies === undefined
        ? err(HistoryFailures.make("not_found", `no session ${handle}`))
        : ok([...bodies]),
    );
  };
  async function* listHistory(): AsyncGenerator<HistoryEntry> {
    for (const handle of stored.keys()) yield { handle };
  }

  const backend: ScriptedBackend = {
    id: o.id ?? "scripted",
    starts,
    toolResults,
    stored,
    capabilities: () => structuredClone(caps),
    start(spec, deps) {
      const script = o.scripts[Math.min(starts.length, o.scripts.length - 1)] ?? {};
      starts.push(spec);
      return startSession(spec, deps, script);
    },
    ...(caps.history ? { readHistory, listHistory } : {}),
  };

  function startSession(spec: StartSpec, deps: BackendDeps, script: BackendScript): AgentSession {
    const { clock, ids } = deps;
    let phase: "starting" | "ready" | "exited" = "starting";
    let handle: string | undefined;
    let settings: Settings = { ...script.settings };
    let pendingSettings: Settings | undefined;
    const turns = [...(script.turns ?? [])];
    const cancels = new Set<() => void>();
    const openRequests = new Map<
      string,
      { request: AgentRequest; answer: (d: Decision) => void }
    >();
    const waiting = new Set<Pending>();
    const queue: { clientId: string; itemId: string; turn?: AgentCommand & { op: "send" } }[] = [];
    /** Every clientId with a prompt item in this handle's history; a repeated send is refused. */
    const sent = new Set<string>();
    let turn:
      | {
          id: string;
          promptId?: string;
          abort: AbortController;
          interrupted: boolean;
          context?: Record<string, Json>;
          tools?: ToolsOnly;
          onEnd: (() => void)[];
        }
      | undefined;
    /** True from a turn's end until its after-notices are played and the next queued send has left. */
    let draining = false;
    let stopResolve: (() => void)[] = [];
    const gone = (): boolean => phase === "exited";

    const emit = (b: AgentEventBody): void => {
      if (gone()) return;
      if (handle !== undefined) {
        const list = stored.get(handle) ?? [];
        list.push(b);
        stored.set(handle, list);
      }
      deps.emit(b);
    };
    const later = (fn: () => void, ms = 0): void => {
      const cancel = clock.setTimeout(() => {
        cancels.delete(cancel);
        fn();
      }, ms);
      cancels.add(cancel);
    };
    const pause = (ms = 0): Promise<void> =>
      new Promise((resolve) => {
        if (turn?.interrupted === true) return resolve();
        const t = turn;
        const cancel = clock.setTimeout(() => {
          cancels.delete(cancel);
          resolve();
        }, ms);
        cancels.add(cancel);
        t?.abort.signal.addEventListener(
          "abort",
          () => {
            cancel();
            cancels.delete(cancel);
            resolve();
          },
          { once: true },
        );
      });
    const pending = (): { outcome: Outcome; settle: (s: Settled) => void } => {
      const box: { settle?: (s: Settled) => void } = {};
      const settled = new Promise<Settled>((resolve) => {
        const p: Pending = {
          resolve: (s) => {
            waiting.delete(p);
            resolve(s);
          },
        };
        waiting.add(p);
        box.settle = p.resolve;
      });
      return { outcome: { status: "pending", settled }, settle: (s) => box.settle?.(s) };
    };

    /** Ends the session: emits session_exited, settles everything waiting, stops every timer. */
    const exit = (reason: ExitReason, resumable: boolean, message?: string): void => {
      if (gone()) return;
      emit({
        type: "session_exited",
        reason,
        resumable,
        ...(message === undefined ? {} : { message }),
      });
      phase = "exited";
      turn?.abort.abort();
      for (const c of cancels) c();
      cancels.clear();
      for (const p of waiting) p.resolve(refused("not_running", "the session exited"));
      for (const r of openRequests.values()) r.answer({ kind: "cancel" });
      openRequests.clear();
      for (const r of stopResolve) r();
      stopResolve = [];
    };

    // ---- start ----
    const problems = checkSpec(spec, caps);
    const resumeOf = spec.resume;
    later(() => {
      if (problems.length > 0) return exit("spec_rejected", false, problems.join("; "));
      if (resumeOf !== undefined && !stored.has(resumeOf))
        return exit("spec_rejected", false, `no session ${resumeOf} to resume`);
      if (script.exit !== undefined)
        return exit(script.exit.reason, false, script.exit.message ?? script.exit.reason);
      handle =
        spec.fork === true || resumeOf === undefined ? (spec.handle ?? ids.next()) : resumeOf;
      if (spec.fork === true && resumeOf !== undefined) {
        stored.set(handle, [...(stored.get(resumeOf) ?? [])]);
        unfinished.set(handle, new Map(unfinished.get(resumeOf)));
      }
      for (const b of stored.get(handle) ?? [])
        if (b.type === "item_open" && b.clientId !== undefined) sent.add(b.clientId);
      phase = "ready";
      emit({
        type: "session_ready",
        handle,
        settings: { ...settings },
        ...(script.offers === undefined ? {} : { offers: script.offers }),
      });
    });

    // ---- the turn engine ----
    const request = async (r: AgentRequest): Promise<Decision | Interrupted> => {
      const t = turn;
      if (t === undefined || t.interrupted) return new Interrupted();
      emit({ type: "request_open", request: r });
      return await new Promise<Decision | Interrupted>((resolve) => {
        openRequests.set(r.requestKey, { request: r, answer: resolve });
        t.abort.signal.addEventListener("abort", () => {
          if (!openRequests.delete(r.requestKey)) return;
          if (phase !== "exited")
            emit({
              type: "request_closed",
              requestKey: r.requestKey,
              how: "cancelled",
              by: "backend",
            });
          resolve(new Interrupted());
        });
      });
    };
    const textItem = async (
      kind: "text" | "reasoning",
      body: string,
      deltas: number,
    ): Promise<void> => {
      const t = turn;
      if (t === undefined) return;
      const itemId = ids.next();
      emit({ type: "item_open", itemId, kind, turnId: t.id });
      for (const piece of pieces(body, deltas)) {
        if (t.interrupted || gone()) break;
        emit({ type: "item_delta", itemId, channel: "text", text: piece });
        await pause();
      }
      if (phase !== "exited") emit({ type: "item_final", itemId, text: body });
    };
    const toolItem = async (
      call: ToolCall,
      run: (
        signal: AbortSignal,
        itemId: string,
      ) => Promise<{ output?: Json; status: TerminalToolStatus }>,
      o2: { ask?: boolean; risk?: Risk; enrich?: Record<string, Json> } = {},
    ): Promise<void> => {
      const t = turn;
      if (t === undefined) return;
      const itemId = ids.next();
      emit({ type: "item_open", itemId, kind: "tool", turnId: t.id, tool: call });
      if (o2.enrich !== undefined) emit({ type: "item_enrich", itemId, data: o2.enrich });
      const end = (status: TerminalToolStatus, output?: Json, lost = false): void => {
        if (gone()) return;
        emit({
          type: "item_final",
          itemId,
          tool: call,
          status,
          ...(output === undefined ? {} : { output }),
          ...(lost ? { lost } : {}),
        });
      };
      if (!allowed(t.tools ?? (spec.tools === "inherit" ? undefined : spec.tools), call))
        return end("denied", "the tool choice does not allow this tool");
      if (o2.ask === true) {
        const d = await request({
          requestKey: ids.next(),
          kind: "permission",
          itemId,
          tool: call,
          risk: o2.risk ?? "guarded",
          offered: ["allow_once", "allow_session", "deny", "cancel"],
        });
        if (d instanceof Interrupted) return end("cancelled");
        if (d.kind === "deny") return end("denied", d.message);
        if (d.kind !== "allow") return end("cancelled");
      }
      emit({ type: "tool_update", itemId, status: "running" });
      await pause();
      if (t.interrupted) return end("cancelled");
      // An in-process tool is app code: an interrupt ends the item without waiting for a tool that
      // ignores its signal, so the interrupt settles within settleBoundMs.
      const r = await Promise.race([run(t.abort.signal, itemId), whenAborted(t.abort.signal)]);
      if (r === undefined || t.interrupted) return end("cancelled", undefined, true);
      end(r.status, r.output);
    };
    const inprocTool = (server: string, name: string): InprocTool | undefined => {
      if (spec.mcp === "inherit") return undefined;
      const s = Object.hasOwn(spec.mcp.strict, server) ? spec.mcp.strict[server] : undefined;
      return s?.transport === "inproc" ? s.tools.find((x) => x.name === name) : undefined;
    };

    /** Gives the model a result for every call that the host lost, and runs none of them again. */
    const closeLostCalls = async (signal: AbortSignal, context?: Record<string, Json>) => {
      if (handle === undefined || caps.recoversCalls !== true) return;
      const calls = callsOf(handle);
      for (const [callId, { server, tool, itemId }] of calls) {
        const about = { callId, signal, ...(context === undefined ? {} : { context }) };
        const r = await lostCallResult(inprocTool(server, tool), about);
        const status = r.isError === true ? "failed" : "completed";
        if (r.content !== UNKNOWN_OUTCOME)
          emit({ type: "item_final", itemId, status, output: r.content, lost: true });
        toolResults.push(r.content);
        calls.delete(callId);
      }
    };

    /** Closes the prompt item of every message that still waits. */
    const closeWaiting = (delivery: "steered" | "withdrawn"): void => {
      for (const q of queue.splice(0)) emit({ type: "item_final", itemId: q.itemId, delivery });
    };

    /** Runs one step; returns how the turn ends when the step ends it. */
    const step = async (s: TurnStep): Promise<TurnEnd | "crash" | undefined> => {
      const t = turn;
      if (t === undefined) return undefined;
      if ("text" in s) await textItem("text", s.text, s.deltas ?? 2);
      else if ("reasoning" in s) await textItem("reasoning", s.reasoning, 1);
      else if ("tool" in s) {
        const status = s.status ?? "completed";
        await toolItem(
          s.tool,
          () =>
            Promise.resolve({ status, ...(s.output === undefined ? {} : { output: s.output }) }),
          {
            ...(s.ask === undefined ? {} : { ask: s.ask }),
            ...(s.risk === undefined ? {} : { risk: s.risk }),
            ...(s.enrich === undefined ? {} : { enrich: s.enrich }),
          },
        );
      } else if ("question" in s) {
        const d = await request({
          requestKey: ids.next(),
          kind: "question",
          offered: ["cancel"],
          questions: s.question,
        });
        if (!(d instanceof Interrupted) && d.kind === "answer")
          await textItem(
            "text",
            s.question
              .map((q) => {
                const a = d.answers[q.id];
                return `${q.prompt} ${a === undefined ? "" : joinAnswer(a.selected, a.other)}`;
              })
              .join("\n"),
            1,
          );
      } else if ("form" in s) {
        const d = await request({
          requestKey: ids.next(),
          kind: "form",
          offered: ["cancel"],
          schema: s.form.schema,
          ...(s.form.title === undefined ? {} : { title: s.form.title }),
        });
        if (!(d instanceof Interrupted) && d.kind === "submit")
          await textItem("text", JSON.stringify(d.content), 1);
      } else if ("inproc" in s) {
        const { server, tool, input } = s.inproc;
        const found = inprocTool(server, tool);
        const call: ToolCall = { name: tool, family: found?.family ?? "mcp", input, server };
        await toolItem(call, async (signal, itemId) => {
          if (found === undefined)
            return { status: "failed", output: `no in-process tool ${server}/${tool}` };
          const calls = callsOf(handle ?? "");
          const callId = ids.next();
          calls.set(callId, { server, tool, itemId });
          const end = (status: "completed" | "failed", output: Json) => {
            if (calls.delete(callId)) toolResults.push(output);
            return { status, output };
          };
          // The model of a turn that was stopped knows that the call was cut off, so nothing is lost.
          const cutOff = () => {
            if (!gone()) calls.delete(callId);
          };
          signal.addEventListener("abort", cutOff, { once: true });
          try {
            const r = await found.run(input, {
              signal,
              turnId: t.id,
              ...(t.promptId === undefined ? {} : { promptId: t.promptId }),
              ...(caps.callIds === true ? { callId } : {}),
              ...(t.context === undefined ? {} : { context: t.context }),
            });
            return end(r.isError === true ? "failed" : "completed", r.content);
          } catch (e) {
            return end("failed", String(e));
          }
        });
      } else if ("notice" in s) emit({ type: "notice", notice: s.notice });
      else if ("wait" in s) await pause(s.wait);
      else if ("crash" in s) {
        exit("crashed", true, s.crash);
        return "crash";
      } else
        return {
          outcome: "failed",
          error: s.fail,
          ...(s.reason === undefined ? {} : { reason: s.reason }),
        };
      return undefined;
    };

    const runTurn = async (
      clientIds: string[],
      promptId: string,
      input: (AgentCommand & { op: "send" })["turn"],
      onStart: () => void,
    ): Promise<void> => {
      const script2 = turns.shift() ?? DEFAULT_TURN;
      const t = {
        id: ids.next(),
        promptId,
        abort: new AbortController(),
        interrupted: false,
        onEnd: [] as (() => void)[],
        ...(input?.context === undefined ? {} : { context: input.context }),
        ...(input?.tools === undefined ? {} : { tools: input.tools }),
      };
      turn = t;
      await pause();
      if (gone()) return;
      emit({ type: "turn_started", turnId: t.id, clientIds });
      onStart();
      if (pendingSettings !== undefined) {
        settings = { ...settings, ...pendingSettings };
        pendingSettings = undefined;
        emit({ type: "settings", settings: { ...settings } });
      }
      await closeLostCalls(t.abort.signal, t.context);
      if (gone()) return;
      let end: TurnEnd = { outcome: "completed" };
      const steps = [...script2.steps];
      while (!t.interrupted) {
        const stuck = steps[0] !== undefined && "fail" in steps[0]; // such a step reads nothing
        if (caps.midTurnSend === "steer" && queue.length > 0 && !stuck) {
          closeWaiting("steered");
          if (steps.length === 0) steps.push(...DEFAULT_TURN.steps);
        }
        const s = steps.shift();
        if (s === undefined) break;
        await pause();
        if (gone()) return;
        const r = await step(s);
        if (r === "crash" || gone()) return;
        if (r !== undefined) {
          end = r;
          break;
        }
      }
      if (t.interrupted) end = { outcome: "interrupted" };
      // Nothing reads a message that waited for a step which never came.
      if (caps.midTurnSend === "steer") closeWaiting("withdrawn");
      turn = undefined;
      // The session stays busy while a queued send waits to leave the queue, so a send made from the
      // turn_ended callback or during the after-notices queues behind it instead of overtaking it.
      draining = queue.length > 0;
      emit({
        type: "turn_ended",
        turnId: t.id,
        outcome: end.outcome,
        ...(end.reason === undefined ? {} : { reason: end.reason }),
        ...(end.error === undefined ? {} : { error: end.error }),
        ...(script2.usage === undefined || end.outcome === "interrupted"
          ? {}
          : { usage: script2.usage }),
        ...(script2.costUsd === undefined || end.outcome === "interrupted"
          ? {}
          : { costUsd: script2.costUsd }),
      });
      for (const fn of t.onEnd) fn();
      for (const notice of script2.after ?? []) {
        await pause();
        if (gone()) return;
        emit({ type: "notice", notice });
      }
      draining = false;
      // A turn started meanwhile drains the queue itself when it ends.
      if (turn !== undefined || phase !== "ready") return;
      // One queued send per turn, in order; its TurnInput applies as it leaves the queue.
      const next = queue.shift();
      if (next !== undefined) void runTurn([next.clientId], next.itemId, next.turn?.turn, () => {});
    };

    // ---- commands ----
    const dispatchChecked = (c: AgentCommand): Outcome => {
      if (gone()) return refused("not_running", "the session has exited");
      if (phase === "starting") return refused("not_ready", "the session is starting");
      if (!caps.commands.includes(c.op)) return refused("unsupported", `${c.op} is not supported`);
      switch (c.op) {
        case "send": {
          if (sent.has(c.clientId))
            return refused("rejected", `clientId ${c.clientId} was already sent in this session`);
          for (const [field, value] of Object.entries(c.turn ?? {}))
            if (value !== undefined && !caps.perTurn.some((f) => f === field))
              return refused("unsupported", `turn.${field} is not applied per turn`);
          const busy = turn !== undefined || draining;
          if (busy && caps.midTurnSend === "none") return refused("busy", "a turn is running");
          const itemId = ids.next();
          const waits = caps.midTurnSend === "queue" || o.readsBetweenSteps === true;
          const delivery = busy ? (waits ? "queued" : "steered") : undefined;
          sent.add(c.clientId);
          emit({
            type: "item_open",
            itemId,
            kind: "prompt",
            clientId: c.clientId,
            content: c.content,
            ...(c.meta === undefined ? {} : { meta: c.meta }),
            ...(delivery === undefined ? {} : { delivery }),
          });
          if (delivery === "queued") {
            queue.push({ clientId: c.clientId, itemId, turn: c });
            return { status: "ok", delivery };
          }
          if (delivery === "steered") return { status: "ok", delivery };
          const p = pending();
          void runTurn([c.clientId], itemId, c.turn, () =>
            p.settle({ status: "ok", delivery: "started" }),
          );
          return p.outcome;
        }
        case "interrupt": {
          // What waits goes back to the person, so that a stop never starts another answer.
          closeWaiting("withdrawn");
          const t = turn;
          if (t === undefined) return { status: "ok" };
          const p = pending();
          t.onEnd.push(() => p.settle({ status: "ok" }));
          t.interrupted = true;
          t.abort.abort();
          return p.outcome;
        }
        case "withdraw": {
          const at = queue.findIndex((q) => q.clientId === c.clientId);
          const q = queue[at];
          if (q === undefined)
            return refused("rejected", `${c.clientId} is not waiting in the queue`);
          queue.splice(at, 1);
          emit({ type: "item_final", itemId: q.itemId, delivery: "withdrawn" });
          return { status: "ok", delivery: "withdrawn" };
        }
        case "respond": {
          const open = openRequests.get(c.requestKey);
          if (open === undefined)
            return refused("unknown_request", `no open request ${c.requestKey}`);
          const checked = checkDecision(open.request, c.decision);
          if (!checked.ok) return refused("rejected", checked.error.message);
          openRequests.delete(c.requestKey);
          emit({
            type: "request_closed",
            requestKey: c.requestKey,
            how: "answered",
            decision: c.decision,
          });
          open.answer(c.decision);
          return { status: "ok" };
        }
        case "configure": {
          if (caps.liveSettings) {
            settings = { ...settings, ...c.settings };
            emit({ type: "settings", settings: { ...settings } });
          } else {
            pendingSettings = { ...pendingSettings, ...c.settings };
            emit({ type: "settings", settings: { ...settings }, pending: { ...pendingSettings } });
          }
          return { status: "ok" };
        }
        default:
          return assertNever(c);
      }
    };

    return {
      dispatch(c) {
        try {
          const parsed = AgentCommandSchema.safeParse(c);
          if (!parsed.success)
            return refused("rejected", parsed.error.issues[0]?.message ?? "not a command");
          // The original command, not the parsed copy: meta and content reach the prompt item verbatim.
          return dispatchChecked(c);
        } catch (e) {
          return { status: "error", message: String(e) };
        }
      },
      stop() {
        if (gone()) return Promise.resolve();
        return new Promise<void>((resolve) => {
          stopResolve.push(resolve);
          exit("stopped", phase === "ready");
        });
      },
    };
  }

  return backend;
}

// ---- the conformance roles ----

/** The scripted backend's full capabilities: everything but a write fence, which a script cannot enforce. */
export const SCRIPTED_CAPABILITIES: Capabilities = {
  commands: ["send", "interrupt", "withdraw", "respond", "configure"],
  requestKinds: ["permission", "question", "form"],
  midTurnSend: "queue",
  liveSettings: true,
  persistentProcess: true,
  mintHandle: true,
  fork: true,
  history: true,
  subagents: false,
  hooks: false,
  compaction: false,
  perTurn: ["systemPromptAppend", "tools", "context"],
  mcpTransports: ["inproc"],
  isolation: ["tools", "settingSources", "plugins", "mcp", "systemPromptAppend", "env"],
  limits: [],
  settleBoundMs: 5_000,
  callIds: true,
  recoversCalls: true,
};

/** The handle the resume and fork roles continue; ROLE_HISTORY holds it. */
export const SCRIPTED_RESUME_HANDLE = "scripted-history-1";
/** The handle the mint_handle role asks for. */
export const SCRIPTED_MINTED_HANDLE = "scripted-minted-1";

const BASE_SPEC: StartSpec = {
  cwd: "workspace",
  tools: "inherit",
  settingSources: "inherit",
  plugins: "inherit",
  mcp: "inherit",
  writeFence: "none",
  env: "inherit",
};

const reply = (t: string): TurnScript => ({
  steps: [{ text: t }],
  usage: { inputTokens: 12, outputTokens: 5 },
});
const shell: ToolCall = { name: "run_command", family: "shell", input: { command: "ls" } };
const colour: Question = {
  id: "0",
  prompt: "Which colour?",
  header: "Colour",
  multiSelect: false,
  allowOther: true,
  options: [{ label: "Red" }, { label: "Blue", description: "The calm one" }],
};
const echo = (t: string): TurnStep => ({
  inproc: { server: CONFORMANCE_SERVER, tool: CONFORMANCE_TOOL, input: { text: t } },
});

/** Every role's spec for the scripted backend. */
export const ROLE_SPECS: { readonly [R in ConformanceRole]: StartSpec } = {
  plain_turn: BASE_SPEC,
  tool_auto: BASE_SPEC,
  permission_allow: BASE_SPEC,
  permission_deny: BASE_SPEC,
  permission_interrupt: BASE_SPEC,
  question: BASE_SPEC,
  answer_validation: BASE_SPEC,
  interrupt_mid_turn: BASE_SPEC,
  send_mid_turn: BASE_SPEC,
  interrupt_waiting: BASE_SPEC,
  crash_mid_turn: BASE_SPEC,
  resume: { ...BASE_SPEC, resume: SCRIPTED_RESUME_HANDLE },
  resume_after_idle_stop: BASE_SPEC,
  mint_handle: { ...BASE_SPEC, handle: SCRIPTED_MINTED_HANDLE },
  fork: { ...BASE_SPEC, resume: SCRIPTED_RESUME_HANDLE, fork: true },
  configure: BASE_SPEC,
  auth_required: BASE_SPEC,
  isolation_rejected: BASE_SPEC,
  inproc_tool: BASE_SPEC,
  recover_call: BASE_SPEC,
  per_turn_input: BASE_SPEC,
  notice_after_turn_end: BASE_SPEC,
  history: BASE_SPEC,
};

/** The script of every role: what the engine does when the contract plays that role. */
export const ROLE_SCRIPTS: { readonly [R in ConformanceRole]: readonly BackendScript[] } = {
  plain_turn: [
    {
      turns: [
        {
          steps: [{ text: "Hello from the scripted engine.", deltas: 3 }],
          usage: { inputTokens: 12, outputTokens: 7 },
          costUsd: 0.001,
        },
      ],
    },
  ],
  tool_auto: [
    {
      turns: [
        {
          steps: [
            { reasoning: "The notes file should say." },
            {
              tool: { name: "read_file", family: "read", input: { path: "notes.txt" } },
              output: "notes",
              enrich: { path: "notes.txt" },
            },
            { text: "The notes say: notes." },
          ],
        },
      ],
    },
  ],
  permission_allow: [
    { turns: [{ steps: [{ tool: shell, ask: true, output: "a b" }, { text: "Listed." }] }] },
  ],
  permission_deny: [
    { turns: [{ steps: [{ tool: shell, ask: true, output: "a b" }, { text: "Not listed." }] }] },
  ],
  permission_interrupt: [
    { turns: [{ steps: [{ tool: shell, ask: true, output: "a b" }, { text: "Never said." }] }] },
  ],
  question: [{ turns: [{ steps: [{ question: [colour] }] }] }],
  answer_validation: [{ turns: [{ steps: [{ question: [colour] }] }] }],
  interrupt_mid_turn: [
    {
      turns: [
        { steps: [{ text: "Starting." }, { wait: 600_000 }, { text: "Never said." }] },
        reply("After the interrupt."),
      ],
    },
  ],
  send_mid_turn: [
    {
      turns: [
        { steps: [{ text: "First." }, { wait: 200 }, { text: "Still first." }] },
        reply("Second."),
      ],
    },
  ],
  interrupt_waiting: [
    {
      turns: [
        { steps: [{ text: "Starting." }, { wait: 600_000 }, { text: "Never said." }] },
        reply("After the interrupt."),
      ],
    },
  ],
  crash_mid_turn: [{ turns: [{ steps: [{ text: "Working." }, { crash: "the engine died" }] }] }],
  resume: [{ turns: [reply("Welcome back.")] }],
  resume_after_idle_stop: [{ turns: [reply("First session.")] }, { turns: [reply("Resumed.")] }],
  mint_handle: [{ turns: [reply("Minted.")] }],
  fork: [{ turns: [reply("Forked.")] }],
  configure: [
    {
      settings: { model: "model-a", effort: "low" },
      offers: { models: ["model-a", "model-b"], efforts: ["low", "high"] },
      turns: [reply("Configured.")],
    },
  ],
  auth_required: [{ exit: { reason: "auth_required", message: "sign in first" } }],
  isolation_rejected: [{ turns: [reply("Never reached.")] }],
  inproc_tool: [{ turns: [{ steps: [echo("hello"), { text: "Echoed." }] }] }],
  recover_call: [
    { turns: [{ steps: [echo("hello"), { text: "Never said." }] }] },
    { turns: [reply("Going on.")] },
  ],
  per_turn_input: [
    {
      turns: [
        { steps: [echo("one"), { text: "One." }] },
        { steps: [echo("two"), { text: "Two." }] },
        { steps: [echo("three"), { text: "Three." }] },
      ],
    },
  ],
  notice_after_turn_end: [
    {
      turns: [
        {
          steps: [{ text: "Saved." }],
          after: [{ kind: "storage_loss", message: "a write was lost" }],
        },
      ],
    },
  ],
  history: [{ turns: [reply("Remember this.")] }],
};

/** The session the resume and fork roles continue. */
export const ROLE_HISTORY: Readonly<Record<string, readonly AgentEventBody[]>> = {
  [SCRIPTED_RESUME_HANDLE]: [
    { type: "session_ready", handle: SCRIPTED_RESUME_HANDLE, settings: {} },
    {
      type: "item_open",
      itemId: "h-1",
      kind: "prompt",
      clientId: "h-c1",
      content: [{ type: "text", text: "Earlier." }],
    },
    { type: "turn_started", turnId: "h-t1", clientIds: ["h-c1"] },
    { type: "item_open", itemId: "h-2", kind: "text", turnId: "h-t1" },
    { type: "item_final", itemId: "h-2", text: "Earlier reply." },
    { type: "turn_ended", turnId: "h-t1", outcome: "completed" },
    { type: "session_exited", reason: "stopped", resumable: true },
  ],
};

/**
 * The scripted backend as a backendContract subject: each role gets a fresh backend running its script,
 * its spec and a fresh fake clock. `capabilities` narrows what the backend announces (default
 * SCRIPTED_CAPABILITIES), and `readsBetweenSteps` is that of ScriptedBackendOptions.
 */
export function scriptedBackendFactory(
  o: Pick<ScriptedBackendOptions, "readsBetweenSteps"> & { capabilities?: Capabilities } = {},
): BackendFactory {
  const { capabilities = SCRIPTED_CAPABILITIES, ...how } = o;
  return (role) => {
    const backend = createScriptedBackend({
      ...how,
      capabilities,
      scripts: ROLE_SCRIPTS[role],
      history: ROLE_HISTORY,
    });
    return {
      backend,
      spec: ROLE_SPECS[role],
      clock: fakeClock(),
      toolResults: () => backend.toolResults,
    };
  };
}
