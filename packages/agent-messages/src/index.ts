import {
  type AgentBackend,
  AgentCommandSchema,
  type AgentRequest,
  type AskLimits,
  addUsage,
  blockText,
  type Capabilities,
  checkDecision,
  checkSpec,
  type Decision,
  type ExitReason,
  type InprocTool,
  lostCallResult,
  MINIMAL_CAPABILITIES,
  type Part,
  PartSchema,
  permitsTool,
  type SendCommand,
  type ToolCall,
  type TurnEndReason,
  type TurnInput,
  toolContent,
  UNKNOWN_OUTCOME,
  type Usage,
} from "@keel-kit/agent-contract";
import type {
  McpClientFactory,
  McpConnection,
  MessagesChunk,
  MessagesClient,
  ModelStepMeter,
} from "@keel-kit/agent-contract/messages";
import { messageContent } from "@keel-kit/agent-contract/messages";
import { answerForModel, askInputJsonSchema, askRequest, parseAsk } from "@keel-kit/ask";
import type { IdSource, Json } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { apiMessages, openCalls } from "./conversation.ts";
export interface ConversationStore {
  // API message params, never redacted. A step's message is stored before its tools run and each result right after
  // its call, so user messages can follow each other. The backend joins them when it asks the model.
  load(handle: string): Promise<readonly Json[] | undefined>; // undefined => session_exited spec_rejected
  append(handle: string, messages: readonly Json[]): Promise<void>;
  list?(): AsyncIterable<{ handle: string; summary?: string; updatedAt?: string }>;
}
export interface MessagesOptions {
  client: MessagesClient;
  store: ConversationStore;
  mcp?: McpClientFactory;
  meter?: ModelStepMeter; // all from agent-contract/messages
  ask?: { tool: string; limits: AskLimits }; // enables requestKinds "question" via ask.parseAsk; apps pass agent-claude-wire's ASK_LIMITS or their own AskLimits
  models: string[];
  maxTokens: number;
  maxToolRounds: number;
  systemPrompt: string;
  ids: IdSource;
  logger?: Logger;
}
interface Entry extends InprocTool {
  server?: string;
}
/** A message with its prompt item, which is open already when the message waited. */
interface Prompt {
  send: SendCommand;
  itemId: string;
  waited?: true;
}
/** The turn a call belongs to, as its tool sees it. */
interface Turn {
  turnId: string;
  promptId: string;
  context?: NonNullable<TurnInput["context"]>;
}
/** What the assistant reads as the result of a call that a stop kept from running. Nobody decided against it. */
export const NOT_RUN = "Not run, because the answer was stopped.";
/** What it reads about a question that was open when the host died. No answer can have been lost. */
const NOT_ANSWERED =
  "The app stopped before this question was answered. Ask it again if you still need the answer.";
/**
 * A message that brings its own tools or instructions is held to them for a whole turn. Read within another turn, it
 * would run under that turn's wider choice.
 */
const needsOwnTurn = ({ send: { turn } }: Prompt) =>
  turn?.tools !== undefined || turn?.systemPromptAppend !== undefined;
const userMessage = ({ send }: Prompt): Json => ({
  role: "user",
  content: messageContent(send.content),
});
/** The longest tool name the Messages API accepts. */
const maxToolName = 64;
/**
 * A tool's answer in the API's terms, which are text and images. Any other block is given as its JSON without the
 * binary data, which would only fill the context. The API refuses an empty text block, and one that is stored
 * would fail every later step, so none is sent. A failed call is sent as text only.
 */
function resultContent(output: Json, failed: boolean): Json {
  const parts = toolContent(output).flatMap((b): Part[] => {
    if (b.type === "text") return b.text.trim() ? [{ type: "text", text: b.text }] : [];
    if (b.type === "image" && !failed) {
      const image = PartSchema.safeParse({ type: "image", mediaType: b.mimeType, data: b.data });
      if (image.success) return [image.data];
    }
    return [{ type: "text", text: blockText(b) }];
  });
  if (!parts.length) return failed ? "Tool failed" : "";
  return typeof output === "string" ? output : messageContent(parts);
}
const resultBlock = (callId: string, output: Json, failed: boolean): Json => ({
  type: "tool_result",
  tool_use_id: callId,
  is_error: failed,
  content: resultContent(output, failed),
});
const whenAborted = (signal: AbortSignal) =>
  new Promise<undefined>((resolve) => {
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
type Use = Extract<MessagesChunk, { type: "tool_use" }>;
export function createMessagesBackend(o: MessagesOptions): AgentBackend {
  const caps: Capabilities = {
    ...MINIMAL_CAPABILITIES,
    commands: ["send", "respond", "interrupt", "withdraw"],
    midTurnSend: "steer",
    requestKinds: o.ask ? ["permission", "question"] : ["permission"],
    mintHandle: true,
    fork: true,
    isolation: ["tools", "mcp", "plugins", "settingSources", "systemPromptAppend"],
    perTurn: ["tools", "context", "systemPromptAppend"],
    hostPolicy: {},
    mcpTransports: o.mcp ? ["stdio", "http", "inproc"] : ["inproc"],
    callIds: true,
    recoversCalls: true,
  };
  return {
    id: "messages",
    capabilities: () => caps,
    start(spec, d) {
      const emit = d.emit.bind(d),
        session = new AbortController(),
        connections: McpConnection[] = [],
        tools = new Map<string, Entry>(),
        seen = new Set<string>(),
        queue: Prompt[] = [];
      let stopping = false;
      let active: AbortController | undefined,
        waiting: { request: AgentRequest; resolve(decision: Decision): void } | undefined;
      let ready = false,
        handle = "",
        messages: Json[] = [],
        stale = false,
        work: Promise<void> | undefined,
        problem: string | undefined;
      const model = spec?.settings?.model ?? o.models[0] ?? "";
      async function exit(reason: ExitReason) {
        if (session.signal.aborted) return;
        session.abort();
        await Promise.allSettled(connections.map((c) => c.close()));
        emit({
          type: "session_exited",
          reason,
          resumable: ready,
          ...(problem ? { message: problem } : {}),
        });
      }
      function add(entry: Entry) {
        if (entry.name.length > maxToolName) {
          problem = `the tool name ${entry.name} is longer than ${maxToolName} characters, its server included`;
          throw new Error(problem);
        }
        if (tools.has(entry.name) || !/^[-\w]+$/.test(entry.name)) {
          problem = `the tool name ${entry.name} is taken or has a character other than letters, digits, _ and -`;
          throw new Error(problem);
        }
        tools.set(entry.name, entry);
      }
      function specProblem(): string | undefined {
        const problems = checkSpec(spec, caps);
        if (problems.length) return problems.join(", ");
        if (!o.models.includes(model))
          return `settings.model: ${model || "none"} is not one of the models ${o.models.join(", ")}`;
        for (const field of ["mode", "effort"] as const)
          if (spec.settings?.[field])
            return `settings.${field}: this backend has none, so ${spec.settings[field]} cannot be set`;
        return undefined;
      }
      function reject(why: string) {
        problem = why;
        return exit("spec_rejected");
      }
      async function start() {
        const wrong = specProblem();
        if (wrong) return reject(wrong);
        const previous = spec.resume ? await o.store.load(spec.resume) : [];
        if (!previous)
          return reject(
            "resume: the store has no conversation with this handle. A handle saved by another backend does not work here",
          );
        messages = [...previous];
        handle = spec.resume && !spec.fork ? spec.resume : (spec.handle ?? o.ids.next());
        if (session.signal.aborted || stopping) return;
        if (!spec.resume || spec.fork) {
          if (handle === spec.resume || (await o.store.load(handle)))
            return reject("handle: the store already has a conversation with this handle");
          await o.store.append(handle, messages);
        }
        if (o.ask)
          add({
            name: o.ask.tool,
            description: "Ask the user a question",
            inputSchema: askInputJsonSchema(o.ask.limits),
            async run() {
              return { content: null, isError: true };
            },
            recover: async () => ({ content: NOT_ANSWERED, isError: true }),
          });
        for (const [server, s] of Object.entries(spec.mcp === "inherit" ? {} : spec.mcp.strict)) {
          const wire = (name: string) => "mcp__" + server + "__" + name;
          if (s.transport === "inproc") {
            for (const t of s.tools)
              add({
                ...t,
                server,
                name: wire(t.name),
                run: (input, ctx) => t.run(input, ctx),
                recover: async (ctx) => t.recover?.(ctx),
              });
            continue;
          }
          const r = await o.mcp?.connect(server, s, session.signal);
          if (!r?.ok) return exit("handshake_failed");
          if (session.signal.aborted) return r.value.close();
          connections.push(r.value);
          const listed = await r.value.listTools(session.signal);
          if (!listed.ok) return exit("handshake_failed");
          for (const t of listed.value)
            add({
              server,
              name: wire(t.name),
              description: t.description ?? "",
              inputSchema: t.inputSchema,
              async run(input, { signal }) {
                const result = await r.value.callTool(t.name, input, signal);
                // The server may have done it all the same.
                if (!result.ok && signal.aborted) throw new Error(result.error.kind);
                return result.ok ? result.value : { content: result.error.kind, isError: true };
              },
            });
        }
        if (session.signal.aborted || stopping) return;
        ready = true;
        emit({ type: "session_ready", handle, settings: { model }, offers: { models: o.models } });
      }
      // A store or a service that fails once says nothing about the conversation, so the same start may work later.
      const starting = start().catch(() => exit(problem ? "spec_rejected" : "handshake_failed"));
      function answer(decision: Decision, cancelled = false) {
        const w = waiting;
        if (!w) return;
        waiting = undefined;
        emit({
          type: "request_closed",
          requestKey: w.request.requestKey,
          how: cancelled ? "cancelled" : "answered",
          decision,
        });
        w.resolve(decision);
      }
      function request(req: AgentRequest) {
        return new Promise<Decision>((resolve) => {
          waiting = { request: req, resolve };
          emit({ type: "request_open", request: req });
        });
      }
      /**
       * Carries out one call and returns what the assistant is told about it, or undefined when a stop cut it off while
       * it ran. Such a call may have taken effect, so it stays open like one that died with the host. `refusal` keeps
       * it from running.
       */
      async function execute(
        use: Use,
        entry: Entry | undefined,
        turn: Turn,
        signal: AbortSignal,
        refusal?: string,
      ): Promise<Json | undefined> {
        // A later session finds the item of a lost call by the id that the conversation holds.
        const itemId = use.id,
          tool: ToolCall = {
            name: use.name,
            family: entry?.family ?? "mcp",
            input: use.input,
            ...(entry?.server ? { server: entry.server } : {}),
          };
        emit({ type: "item_open", itemId, kind: "tool", turnId: turn.turnId, tool });
        let status: "denied" | "completed" | "failed" | "cancelled" = "denied",
          output: Json = refusal ?? "Tool denied",
          running = false;
        try {
          if (entry && refusal === undefined && !signal.aborted) {
            const requestKey = d.ids.next();
            if (o.ask && o.ask.tool === use.name) {
              const q = parseAsk(use.input, o.ask.limits);
              if (q.ok) {
                const decision = await request(
                  askRequest(requestKey, q.value, { itemId, allowOther: true }),
                );
                if (decision.kind === "answer") {
                  output = answerForModel(q.value, decision);
                  status = "completed";
                }
              } else {
                status = "failed";
                output = q.error.message;
              }
            } else {
              // Every call is put to the host, reading ones included, so its policy sees all of them.
              const decision = await request({
                kind: "permission",
                requestKey,
                itemId,
                tool,
                // Nothing here outlasts the call, and a cancel would do what a deny does.
                offered: ["allow_once", "deny"],
              });
              if (decision.kind === "allow" && !signal.aborted) {
                running = true;
                const r = await entry.run(decision.updatedInput ?? use.input, {
                  signal,
                  callId: use.id,
                  ...turn,
                });
                output = r.content;
                status = r.isError ? "failed" : "completed";
              } else if (decision.kind === "deny") output = decision.message || output;
            }
          }
        } catch {
          status = signal.aborted && running ? "cancelled" : "failed";
          output = "Tool failed";
        }
        if (status === "cancelled") {
          emit({ type: "item_final", itemId, status, lost: true });
          return undefined;
        }
        // A result that came in spite of the stop is stored as it is, because its effect is there.
        if (signal.aborted && status === "denied") {
          status = "cancelled";
          output = NOT_RUN;
        }
        emit({ type: "item_final", itemId, status, output });
        return resultBlock(use.id, output, status !== "completed");
      }
      async function append(...rows: Json[]) {
        try {
          await o.store.append(handle, rows);
        } catch (e) {
          // Whether the rows are in is unknown, so the store is asked before the next message.
          stale = true;
          throw e;
        }
        messages = [...messages, ...rows];
      }
      /** The results of the calls that have none. No such call is ever run again, and a stop leaves them open. */
      async function closeCalls(
        { context }: Turn,
        signal: AbortSignal,
      ): Promise<Json[] | undefined> {
        const calls = openCalls(messages);
        if (!calls.length) return undefined;
        const closing = calls.map(async ({ callId, name }) => {
          const about = { callId, signal, ...(context ? { context } : {}) };
          return { callId, isError: false, ...(await lostCallResult(tools.get(name), about)) };
        });
        const closed = await Promise.race([Promise.all(closing), whenAborted(signal)]);
        return closed?.map(({ callId, content, isError }) => {
          const status = isError ? "failed" : "completed";
          // The chat shows the call as cut off until somebody knows what became of it.
          if (content !== UNKNOWN_OUTCOME)
            emit({ type: "item_final", itemId: callId, status, output: content, lost: true });
          return resultBlock(callId, content, isError);
        });
      }
      /** Stores the person's message, with the results of open calls before it: the API refuses an open call. */
      async function receive(prompt: Prompt, turn: Turn, signal: AbortSignal) {
        if (stale) {
          const rows = await o.store.load(handle);
          if (!rows) throw new Error("the conversation is gone");
          messages = [...rows];
          stale = false;
        }
        const closed = await closeCalls(turn, signal);
        const results: Json[] = closed ? [{ role: "user", content: closed }] : [];
        await append(...results, userMessage(prompt));
      }
      /** The messages that wait and can join the running turn. They stay in their order. */
      function readable(): Prompt[] {
        const at = queue.findIndex(needsOwnTurn);
        return at < 0 ? [...queue] : queue.slice(0, at);
      }
      function close(prompts: readonly Prompt[], delivery: "steered" | "withdrawn") {
        for (const { itemId } of prompts) emit({ type: "item_final", itemId, delivery });
      }
      function begin(prompt: Prompt) {
        active = new AbortController();
        work = run(prompt, active.signal);
      }
      async function run(prompt: Prompt, signal: AbortSignal) {
        const { send: c, itemId: promptId } = prompt;
        const turnId = d.ids.next();
        const context = c.turn?.context ? { context: c.turn.context } : {};
        const turn: Turn = { turnId, promptId, ...context };
        let usage: Usage = {};
        emit({ type: "turn_started", turnId, clientIds: [c.clientId] });
        if (!prompt.waited) openPrompt(prompt, turnId);
        const catalog = [...tools.values()].filter((t) =>
          ([spec.tools, c.turn?.tools ?? "inherit"] as const).every((s) =>
            permitsTool(s, {
              name: t.name,
              family: t.family ?? "mcp",
              ...(t.server ? { server: t.server } : {}),
            }),
          ),
        );
        const requestWith = (prompts: readonly Prompt[]) => ({
          model,
          system: [o.systemPrompt, spec.systemPromptAppend, c.turn?.systemPromptAppend]
            .filter(Boolean)
            .join("\n"),
          messages: apiMessages([...messages, ...prompts.map(userMessage)]),
          tools: catalog.map(({ name, inputSchema, description }) => ({
            name,
            inputSchema,
            description,
          })),
          maxTokens: o.maxTokens,
        });
        let failure: string | undefined,
          reason: TurnEndReason | undefined,
          auth = false,
          truncated = false;
        try {
          await receive(prompt, turn, signal);
          // `step` counts for the meter. The rounds start again when the person has said something new.
          for (let step = 1, rounds = 0; !signal.aborted; step++) {
            // A message counts as read only once the step that carries it may run, so a refusal gives it back.
            const waits = readable();
            const ticket = await o.meter?.beforeRequest({
              turnId,
              step,
              request: requestWith(waits),
              ...context,
            });
            if (ticket && !ticket.ok) {
              reason = "limit";
              break;
            }
            const calls: Use[] = [],
              texts = new Map<number, { itemId: string; text: string }>();
            let done: Extract<MessagesChunk, { type: "done" }> | undefined;
            try {
              if (signal.aborted) break;
              // One of them may have been withdrawn meanwhile.
              const read = waits.filter((w) => queue.includes(w));
              queue.splice(0, read.length);
              if (read.length) {
                rounds = 0;
                close(read, "steered");
                await append(...read.map(userMessage));
              }
              for await (const chunk of o.client.stream(requestWith([]), signal)) {
                if (chunk.type === "error") {
                  failure = chunk.error.message;
                  auth = chunk.error.kind === "auth";
                  break;
                }
                if (chunk.type === "done") {
                  done = chunk;
                  break;
                }
                if (chunk.type === "tool_use") calls.push(chunk);
                if (chunk.type === "text_delta") {
                  let item = texts.get(chunk.index);
                  if (!item) {
                    item = { itemId: d.ids.next(), text: "" };
                    texts.set(chunk.index, item);
                    emit({ type: "item_open", kind: "text", itemId: item.itemId, turnId });
                  }
                  const { itemId } = item;
                  item.text += chunk.text;
                  emit({ type: "item_delta", channel: "text", itemId, text: chunk.text });
                }
              }
            } finally {
              if (ticket) await o.meter?.afterResponse(ticket.value.ticket, done?.usage);
              for (const item of texts.values()) emit({ type: "item_final", ...item });
            }
            if (!done) {
              failure ??= "Incomplete stream";
              break;
            }
            usage = addUsage(usage, done.usage);
            truncated ||= !calls.length && done.stopReason === "max_tokens";
            await append(done.message);
            if (calls.length && ++rounds > o.maxToolRounds) {
              failure = "Tool round limit";
              reason = "limit";
            }
            for (const call of calls) {
              const entry = catalog.find((t) => t.name === call.name);
              const result = await execute(call, entry, turn, signal, failure);
              // Each result is stored by itself: the next call may wait for a person until the host is gone.
              if (result !== undefined) await append({ role: "user", content: [result] });
            }
            if (failure || (!calls.length && !readable().length)) break;
          }
        } catch {
          failure = "Conversation step failed";
        }
        // A turn that someone stopped is not a failure, whatever the client says about the cut.
        if (signal.aborted) failure = reason = undefined;
        const failed = failure !== undefined || reason !== undefined;
        // What waits would run into the same failure or limit, so it goes back to the person.
        if (failed || auth) close(queue.splice(0), "withdrawn");
        // The session stays busy while something waits, so a send made from the turn_ended callback cannot overtake it.
        const drains = queue.length > 0;
        if (!drains) active = undefined;
        emit({
          type: "turn_ended",
          turnId,
          outcome: signal.aborted ? "interrupted" : failed ? "failed" : "completed",
          usage,
          ...(reason ? { reason } : {}),
          ...(failure ? { error: failure } : {}),
        });
        const message = failure ?? (truncated ? "Output token limit reached" : undefined);
        if (auth) await exit("auth_required");
        else if (message && !reason) emit({ type: "notice", notice: { kind: "other", message } });
        if (!drains) return;
        const next = queue.shift();
        if (next) begin(next);
        else active = undefined;
      }
      function openPrompt({ send: c, itemId }: Prompt, turnId?: string) {
        emit({
          type: "item_open",
          kind: "prompt",
          itemId,
          ...(turnId ? { turnId } : { delivery: "queued" }),
          content: c.content,
          clientId: c.clientId,
          ...(c.meta ? { meta: c.meta } : {}),
        });
      }
      /** Stops the answer. What waits goes back to the person, so that no answer follows by itself. */
      function interrupt() {
        active?.abort();
        close(queue.splice(0), "withdrawn");
        answer({ kind: "cancel" }, true);
      }

      return {
        dispatch(raw) {
          if (stopping || session.signal.aborted)
            return { status: "refused", reason: "not_running" };
          const c = AgentCommandSchema.safeParse(raw).data;
          if (!c) return { status: "refused", reason: "rejected" };
          if (!ready) return { status: "refused", reason: "not_ready" };
          switch (c.op) {
            case "send":
              if (seen.has(c.clientId)) return { status: "refused", reason: "rejected" };
              seen.add(c.clientId);
              if (active) {
                const prompt: Prompt = { send: c, itemId: d.ids.next(), waited: true };
                queue.push(prompt);
                openPrompt(prompt);
                return { status: "ok", delivery: "queued" };
              }
              begin({ send: c, itemId: d.ids.next() });
              return { status: "ok", delivery: "started" };
            case "withdraw": {
              const at = queue.findIndex(({ send }) => send.clientId === c.clientId);
              if (at < 0) return { status: "refused", reason: "rejected" };
              close(queue.splice(at, 1), "withdrawn");
              return { status: "ok", delivery: "withdrawn" };
            }
            case "interrupt":
              interrupt();
              return { status: "ok" };
            case "respond":
              if (waiting?.request.requestKey !== c.requestKey)
                return { status: "refused", reason: "unknown_request" };
              if (!checkDecision(waiting.request, c.decision).ok)
                return { status: "refused", reason: "rejected" };
              answer(c.decision);
              return { status: "ok" };
            default:
              return { status: "refused", reason: "unsupported" };
          }
        },
        async stop() {
          stopping = true;
          interrupt();
          await work;
          await exit("stopped");
          await starting;
        },
      };
    },
  };
}
