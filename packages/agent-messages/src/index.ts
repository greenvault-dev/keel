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
  MINIMAL_CAPABILITIES,
  type Part,
  PartSchema,
  permitsTool,
  type SendCommand,
  type ToolCall,
  toolContent,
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
export interface ConversationStore {
  // API message params verbatim, never redacted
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
type Use = Extract<MessagesChunk, { type: "tool_use" }>;
export function createMessagesBackend(o: MessagesOptions): AgentBackend {
  const caps: Capabilities = {
    ...MINIMAL_CAPABILITIES,
    commands: ["send", "respond", "interrupt"],
    requestKinds: o.ask ? ["permission", "question"] : ["permission"],
    mintHandle: true,
    fork: true,
    isolation: ["tools", "mcp", "plugins", "settingSources", "systemPromptAppend"],
    perTurn: ["tools", "context", "systemPromptAppend"],
    hostPolicy: {},
    mcpTransports: o.mcp ? ["stdio", "http", "inproc"] : ["inproc"],
  };
  return {
    id: "messages",
    capabilities: () => caps,
    start(spec, d) {
      const emit = d.emit.bind(d),
        session = new AbortController(),
        connections: McpConnection[] = [],
        tools = new Map<string, Entry>(),
        seen = new Set<string>();
      let stopping = false;
      let active: AbortController | undefined,
        waiting: { request: AgentRequest; resolve(decision: Decision): void } | undefined;
      let ready = false,
        handle = "",
        messages: Json[] = [],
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
          });
        for (const [server, s] of Object.entries(spec.mcp === "inherit" ? {} : spec.mcp.strict)) {
          const wire = (name: string) => "mcp__" + server + "__" + name;
          if (s.transport === "inproc") {
            for (const t of s.tools)
              add({ ...t, server, name: wire(t.name), run: (input, ctx) => t.run(input, ctx) });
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
      async function execute(
        use: Use,
        entry: Entry | undefined,
        { turnId, promptId }: { turnId: string; promptId: string },
        signal: AbortSignal,
        c: SendCommand,
      ): Promise<Json> {
        const itemId = d.ids.next(),
          tool: ToolCall = {
            name: use.name,
            family: entry?.family ?? "mcp",
            input: use.input,
            ...(entry?.server ? { server: entry.server } : {}),
          };
        emit({ type: "item_open", itemId, kind: "tool", turnId, tool });
        let status: "denied" | "completed" | "failed" | "cancelled" = "denied",
          output: Json = "Tool denied";
        try {
          if (entry && !signal.aborted) {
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
                const r = await entry.run(decision.updatedInput ?? use.input, {
                  signal,
                  turnId,
                  promptId,
                  ...(c.turn?.context ? { context: c.turn.context } : {}),
                });
                output = r.content;
                status = r.isError ? "failed" : "completed";
              } else if (decision.kind === "deny") output = decision.message || output;
            }
          }
        } catch {
          status = "failed";
          output = "Tool failed";
        }
        if (signal.aborted) status = "cancelled";
        emit({ type: "item_final", itemId, status, output });
        return {
          type: "tool_result",
          tool_use_id: use.id,
          is_error: status !== "completed",
          content: resultContent(output, status !== "completed"),
        };
      }
      async function append(...rows: Json[]) {
        await o.store.append(handle, rows);
        messages = [...messages, ...rows];
      }
      async function run(c: SendCommand, signal: AbortSignal) {
        const turnId = d.ids.next(),
          promptId = d.ids.next();
        let usage: Usage = {};
        emit({ type: "turn_started", turnId, clientIds: [c.clientId] });
        emit({
          type: "item_open",
          kind: "prompt",
          itemId: promptId,
          turnId,
          content: c.content,
          clientId: c.clientId,
          ...(c.meta ? { meta: c.meta } : {}),
        });
        const catalog = [...tools.values()].filter((t) =>
          ([spec.tools, c.turn?.tools ?? "inherit"] as const).every((s) =>
            permitsTool(s, {
              name: t.name,
              family: t.family ?? "mcp",
              ...(t.server ? { server: t.server } : {}),
            }),
          ),
        );
        let failure: string | undefined,
          auth = false,
          truncated = false;
        try {
          await append({
            role: "user",
            content: messageContent(c.content),
          });
          for (let step = 1; !signal.aborted; step++) {
            const req = {
              model,
              system: [o.systemPrompt, spec.systemPromptAppend, c.turn?.systemPromptAppend]
                .filter(Boolean)
                .join("\n"),
              messages,
              tools: catalog.map(({ name, inputSchema, description }) => ({
                name,
                inputSchema,
                description,
              })),
              maxTokens: o.maxTokens,
            };
            const ticket = await o.meter?.beforeRequest({
              turnId,
              step,
              request: req,
              ...(c.turn?.context ? { context: c.turn.context } : {}),
            });
            if (ticket && !ticket.ok) {
              failure = "Budget refused";
              break;
            }
            const calls: Use[] = [],
              texts = new Map<number, { itemId: string; text: string }>();
            let done: Extract<MessagesChunk, { type: "done" }> | undefined;
            try {
              if (signal.aborted) break;
              for await (const chunk of o.client.stream(req, signal)) {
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
            if (!calls.length) {
              truncated = done.stopReason === "max_tokens";
              await append(done.message);
              break;
            }
            const results: Json[] = [];
            if (step > o.maxToolRounds) failure = "Tool round limit";
            for (const call of calls)
              results.push(
                await execute(
                  call,
                  failure ? undefined : catalog.find((t) => t.name === call.name),
                  { turnId, promptId },
                  signal,
                  c,
                ),
              );
            await append(done.message, { role: "user", content: results });
            if (failure) break;
          }
        } catch {
          failure = "Conversation step failed";
        }
        // A turn that someone stopped is not a failure, whatever the client says about the cut.
        if (signal.aborted) failure = undefined;
        active = undefined;
        emit({
          type: "turn_ended",
          turnId,
          outcome: signal.aborted ? "interrupted" : failure ? "failed" : "completed",
          usage,
          ...(failure ? { error: failure } : {}),
        });
        if (auth) await exit("auth_required");
        else if (failure || truncated)
          emit({
            type: "notice",
            notice: { kind: "other", message: failure ?? "Output token limit reached" },
          });
      }
      function interrupt() {
        active?.abort();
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
              if (active) return { status: "refused", reason: "busy" };
              seen.add(c.clientId);
              active = new AbortController();
              work = run(c, active.signal);
              return { status: "ok", delivery: "started" };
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
