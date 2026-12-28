// Runs one chat of the page "Chat modes" in the browser: the real session manager over the Messages backend, a
// scripted model in place of a network call, and a small store that survives a reload.
import {
  type AgentBackend,
  type AgentEventBody,
  AgentEventBodySchema,
  agentEventTypes,
  type Settings,
  SettingsSchema,
  type ToolCall,
  type ToolRef,
} from "@keel-kit/agent-contract";
import type { MessagesChunk, MessagesClient } from "@keel-kit/agent-contract/messages";
import { createMessagesBackend } from "@keel-kit/agent-messages";
import { createSessionManager, type SessionRecord } from "@keel-kit/agent-sessions";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { type Json, sleep, systemClock, systemIds, systemRandom } from "@keel-kit/base";
import { type ChatStore, createChatStore, type ModeOptions } from "@keel-kit/chat-state";
import { composeVersionOf, createEventLog, createSink } from "@keel-kit/event-log";
import { changesToRows, type LogRow } from "@keel-kit/event-log/feed";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { ok } from "@keel-kit/result";
import type { Desk, ModesApp, Task } from "./modes-apps.ts";

const wire = (server: string, tool: string) => "mcp__" + server + "__" + tool;
const PLANNING = "Work out a plan first. Change nothing.";

/** How an engine that brings its own modes behaves, as far as the examples need it. */
export interface Engine {
  /** By mode, the tools it runs without asking. Reading always runs. */
  modes: Readonly<Record<string, readonly string[]>>;
  start: string;
  /** The engine's own name for each tool. With `leave_plan` it asks for approval of a plan. */
  tools: Readonly<Record<string, ToolRef>>;
  /** Whether a new mode counts in the running answer or from the next one. */
  during: boolean;
}

/** Puts an engine's modes in front of a backend: what the engine would run alone never reaches the host. */
function standIn(inner: AgentBackend, server: string, engine: Engine): AgentBackend {
  const { hostPolicy: _, ...caps } = inner.capabilities();
  const names = new Map(
    Object.entries(engine.tools).map(([name, tool]) => [wire(server, name), { name, tool }]),
  );
  /** The body with the tool as the engine names it. */
  function own<T extends { tool?: ToolCall }>(b: T): T {
    const known = b.tool && names.get(b.tool.name)?.tool;
    return known && b.tool ? { ...b, tool: { ...known, input: b.tool.input } } : b;
  }
  return {
    ...inner,
    capabilities: () => ({
      ...caps,
      commands: [...caps.commands, "configure"],
      liveSettings: true,
    }),
    start(spec, deps) {
      const { mode: first, ...settings } = spec.settings ?? {};
      let mode = first ?? engine.start,
        next: string | undefined,
        beforePlan = engine.start,
        plan = "",
        running = false;
      const unasked = new Set<string>();
      const now = (): Settings => ({ ...settings, mode });
      function enter(to: string) {
        if (to === "plan" && mode !== "plan") beforePlan = mode;
        mode = to;
        next = undefined;
        deps.emit({ type: "settings", settings: now() });
      }
      function receive(b: AgentEventBody) {
        switch (b.type) {
          case "session_ready":
            deps.emit({
              ...b,
              settings: { ...b.settings, ...now() },
              offers: { ...b.offers, modes: Object.keys(engine.modes) },
            });
            return;
          case "request_open": {
            const { requestKey, tool } = b.request;
            const name = tool && names.get(tool.name)?.name;
            if (name === "read" || (name && engine.modes[mode]?.includes(name))) {
              unasked.add(requestKey);
              session.dispatch({
                op: "respond",
                requestKey,
                decision: { kind: "allow", scope: "once" },
              });
              return;
            }
            const request = own(b.request);
            if (name === "leave_plan") plan = requestKey;
            deps.emit({
              ...b,
              request: plan === requestKey ? { ...request, risk: "decision" } : request,
            });
            return;
          }
          case "request_closed":
            if (unasked.delete(b.requestKey)) return;
            deps.emit(b);
            // A mode chosen while the plan waited stays.
            if (b.requestKey === plan && b.decision?.kind === "allow" && mode === "plan")
              enter(beforePlan);
            return;
          case "turn_started":
            running = true;
            break;
          case "turn_ended":
            running = false;
            deps.emit(b);
            if (next !== undefined) enter(next);
            return;
          case "item_open":
          case "item_final":
            deps.emit(own(b));
            return;
        }
        deps.emit(b);
      }
      const session = inner.start({ ...spec, settings }, { ...deps, emit: receive });
      return {
        ...session,
        dispatch(c) {
          if (c.op === "send" && mode === "plan")
            return session.dispatch({ ...c, turn: { ...c.turn, systemPromptAppend: PLANNING } });
          if (c.op !== "configure") return session.dispatch(c);
          const to = c.settings.mode;
          if (to === undefined || !Object.hasOwn(engine.modes, to))
            return { status: "refused", reason: "rejected" };
          if (engine.during || !running) enter(to);
          else {
            next = to;
            deps.emit({ type: "settings", settings: now(), pending: { mode: to } });
          }
          return { status: "ok" };
        },
      };
    },
  };
}

function part(v: Json | undefined, key: string): Json | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? v[key] : undefined;
}
/** Why the host refused, for the person. The policy writes its reason for the model, as one sentence and advice. */
function reason(refusal: string) {
  const [why = ""] = refusal.replace("Not run: t", "T").split(/(?<=\.) /);
  return refusal.startsWith("Not run: ")
    ? why + " You can choose another mode under the message."
    : "You decided against it.";
}
/** A model that follows the script of the prompt it was sent, one step per call. */
function scriptedModel(app: ModesApp): MessagesClient {
  function answer(messages: readonly Json[], planning: boolean) {
    let calls = 0,
      last: Json | undefined,
      prompt: Json | undefined;
    for (const message of messages) {
      const content = part(message, "content");
      const first = Array.isArray(content) ? content[0] : undefined;
      if (part(message, "role") !== "user") continue;
      if (part(first, "type") === "tool_result") {
        calls++;
        last = first;
      } else {
        calls = 0;
        last = undefined;
        prompt = part(first, "text");
      }
    }
    const task: Task | undefined = app.tasks.find((t) => t.prompt === prompt);
    if (!task) return { say: "I only know the three prompts on this page." };
    const output = part(last, "content"),
      result = typeof output === "string" ? output : "";
    if (part(last, "is_error")) return { say: task.kept + " " + reason(result) };
    const changes = task.steps.some((s) => s.tool !== "read");
    if (planning && changes) {
      const plan = task.steps.map((s, i) => `${i + 1}. ${s.say}`).join("\n");
      if (!app.engine?.tools["leave_plan"])
        return {
          say: `My plan:\n${plan}\n\nTo carry it out, choose Auto under the message and ask me again.`,
        };
      if (!calls) return { say: "My plan is ready.", tool: "leave_plan", input: { plan } };
      calls--;
    }
    return task.steps[calls] ?? { say: task.done.replace("{result}", result) };
  }
  return {
    async *stream(req, signal): AsyncGenerator<MessagesChunk> {
      const step = answer(req.messages, req.system?.includes(PLANNING) ?? false);
      for (const text of step.say.split(/(?<=\s)/)) {
        await sleep(70, { clock: systemClock, signal });
        if (signal.aborted) {
          yield { type: "error", error: { kind: "aborted", message: "Stopped" } };
          return;
        }
        yield { type: "text_delta", index: 0, text };
      }
      const content: Json[] = [{ type: "text", text: step.say }];
      if ("tool" in step) {
        const { input } = step,
          id = systemIds.next(),
          name = wire(app.id, step.tool);
        content.push({ type: "tool_use", id, name, input });
        yield { type: "tool_use", index: 1, id, name, input };
      }
      const message = { role: "assistant", content };
      yield { type: "done", stopReason: "end_turn", usage: {}, message };
    },
  };
}

/** What a chat without a session offers: the host's modes or the engine's, and the one it starts in. */
export function modesOf(app: ModesApp): { ids: readonly string[]; start: string } {
  return (
    app.host?.modes ?? {
      ids: Object.keys(app.engine?.modes ?? {}),
      start: app.engine?.start ?? "",
    }
  );
}

interface Saved {
  record?: SessionRecord;
  /** The mode kept by "Start again", for a chat whose record holds none. */
  mode?: string;
  desk: Desk;
  /** Absent until the first session has started. */
  messages?: Json[];
  events: AgentEventBody[];
}
const place = (app: ModesApp) => "keel-guide-modes/" + app.id;
function load(app: ModesApp): Saved {
  const fresh: Saved = { desk: { value: app.start, sent: [] }, events: [] };
  try {
    const v: Partial<Saved> = JSON.parse(localStorage.getItem(place(app)) ?? "{}");
    if (v.mode && modesOf(app).ids.includes(v.mode)) fresh.mode = v.mode;
    if (!v.record || !v.desk || !v.messages) return fresh;
    const { settings, ...record } = v.record;
    const events = AgentEventBodySchema.array().parse(v.events);
    // Closing the page ended the session in the middle of an answer.
    if (
      events.findLastIndex((b) => b.type === "turn_started") >
      events.findLastIndex((b) => b.type === "turn_ended")
    )
      events.push({ type: "session_exited", reason: "stopped", resumable: true });
    return {
      ...fresh,
      record: { ...record, ...(settings ? { settings: SettingsSchema.parse(settings) } : {}) },
      desk: v.desk,
      messages: v.messages,
      events,
    };
  } catch {
    return fresh;
  }
}

export interface RunningApp {
  chat: ChatStore;
  modes: ModeOptions;
  desk(this: void): Desk;
  onDesk(this: void, cb: () => void): () => void;
  /** Forgets everything but the mode, which the next run starts in. */
  reset(): Promise<void>;
}
export function runModesApp(app: ModesApp): RunningApp {
  const saved = load(app),
    earlier = [...saved.events],
    watchers = new Set<() => void>();
  let open = true;
  function keep(change: Partial<Saved>) {
    Object.assign(saved, change);
    if (open) localStorage.setItem(place(app), JSON.stringify(saved));
  }
  const records = memoryLogStore<AgentEventBody>({
    clock: systemClock,
    versionOf: composeVersionOf(agentEventTypes),
  });
  const log = createEventLog({
    reader: records,
    writer: records,
    clock: systemClock,
    maxQueued: 256,
    readPage: { limit: 200, maxBytes: 1_000_000 },
  });
  const messages = createMessagesBackend({
    client: scriptedModel(app),
    store: {
      load: async (handle) => (handle === saved.record?.handle ? saved.messages : undefined),
      append: async (_, rows) => keep({ messages: [...(saved.messages ?? []), ...rows] }),
    },
    ids: systemIds,
    models: ["script"],
    maxTokens: 1000,
    maxToolRounds: 6,
    systemPrompt: "",
  });
  const planner = app.engine?.tools["leave_plan"] && {
    name: "leave_plan",
    description: "Show the plan and ask to start",
    inputSchema: { type: "object", properties: { plan: { type: "string" } } },
    run: async () => ({ content: "Go ahead" }),
  };
  const tools = app.tools(
    (next) => {
      keep({ desk: next(saved.desk) });
      for (const cb of watchers) cb();
    },
    () => saved.desk,
  );
  const sinkFor = () => createSink(log, app.id, { route: agentLogRoute() });
  const manager = createSessionManager({
    backend: app.engine ? standIn(messages, app.id, app.engine) : messages,
    // An engine that brings its own modes has decided already, so every request it still makes is the person's.
    ...(app.host ?? { policy: () => ({ verdict: "ask" }) }),
    store: {
      load: async () => saved.record,
      save: async (_, record) => keep({ record }),
    },
    sinkFor,
    taps: [
      (_, bodies) =>
        keep({ events: [...saved.events, ...bodies.filter((b) => b.type !== "item_delta")] }),
    ],
    specFor: () => ({
      cwd: "/",
      ...(saved.mode ? { settings: { mode: saved.mode } } : {}),
      tools: "inherit",
      settingSources: "inherit",
      plugins: "inherit",
      mcp: {
        strict: {
          [app.id]: { transport: "inproc", tools: planner ? [...tools, planner] : tools },
        },
      },
      writeFence: "none",
      env: "inherit",
    }),
    clock: systemClock,
    random: systemRandom,
    ids: systemIds,
    requestTimeoutMs: {},
    idleStopMs: 300_000,
    readyTimeoutMs: 5000,
    restart: { baseMs: 250, maxMs: 2000, jitter: "none", maxAttempts: 2 },
    maxQueued: 4,
    coalesce: { windowMs: 30, maxBytes: 4096 },
  });

  const feed = memoryLogFeed<Json>();
  let head = 0;
  const unsubscribe = log.subscribe(app.id, {
    frame({ changes }) {
      const rows: LogRow[] = JSON.parse(JSON.stringify(changesToRows(changes)));
      feed.push(rows.filter((r) => r.seq > head));
      head = Math.max(head, ...rows.map((r) => r.seq));
    },
  });
  feed.phase("replaying");
  const ready = (async () => {
    await log.start();
    await unsubscribe.ready;
    if (earlier.length) await sinkFor().write(earlier);
    feed.phase("live");
  })();
  const chat = createChatStore({
    key: app.id,
    feed,
    clock: systemClock,
    ids: systemIds,
    meta: () => ({}),
    transport: {
      async dispatch({ key, command }) {
        await ready;
        return ok(await manager.dispatch(key, command));
      },
    },
  });
  const { ids, start } = modesOf(app);
  const chosen = () => saved.record?.settings?.mode ?? saved.mode;
  return {
    chat,
    modes: {
      before: { ids, start: chosen() ?? start },
      ...(app.labels ? { labels: app.labels } : {}),
    },
    desk: () => saved.desk,
    onDesk(cb) {
      watchers.add(cb);
      return () => watchers.delete(cb);
    },
    async reset() {
      open = false;
      localStorage.setItem(place(app), JSON.stringify({ mode: chosen() }));
      chat.dispose();
      await manager.shutdown(0);
      unsubscribe();
      await log.stop();
    },
  };
}
