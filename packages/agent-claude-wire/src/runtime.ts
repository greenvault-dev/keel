import type { InprocTool, InprocToolContext } from "@keel-kit/agent-contract";
import {
  type AgentBackend,
  type AgentCommand,
  AgentCommandSchema,
  type AgentEventBody,
  AgentEventBodySchema,
  type AgentRequest,
  type BackendDeps,
  type Capabilities,
  checkDecision,
  checkSpec,
  type ExitReason,
  type HistoryEntry,
  HistoryFailures,
  MINIMAL_CAPABILITIES,
  type Offers,
  type Outcome,
  PartSchema,
  permitsTool,
  type SendCommand,
  type Settings,
  type StartSpec,
  type ToolsSpec,
  toolContent,
} from "@keel-kit/agent-contract";
import type { Json } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import { z } from "zod";
import { createClaudeFold } from "./fold.ts";
import {
  CLAUDE_TOOLS,
  type ClaudeFrame,
  ClaudeFrameSchema,
  findPolicyBypass,
  PLAN_EXIT,
  permissionResponse,
  record,
  string,
  toolCall,
} from "./vocabulary.ts";

/** The engine's permission modes in display order, the strictest first. The last one runs without checks. */
export const modes = ["plan", "default", "acceptEdits", "auto", "bypassPermissions"] as const;
export const uncheckedMode = "bypassPermissions";
export function offeredModes(o: { unrestricted?: boolean; autoMode?: boolean } = {}): string[] {
  return modes.filter(
    (m) =>
      (m !== uncheckedMode || o.unrestricted === true) && (m !== "auto" || o.autoMode !== false),
  );
}
/** Starts in the default mode what asks for the mode without checks and may not have it. */
export function safeStart(spec: StartSpec, unrestricted = false): StartSpec {
  return !unrestricted && spec?.settings?.mode === uncheckedMode
    ? { ...spec, settings: { ...spec.settings, mode: "default" } }
    : spec;
}
export const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
export const sources = ["user", "project", "local"] as const;
function settingsProblem(
  s: Settings,
  taken: readonly string[],
  offered: readonly string[] = taken,
): string | undefined {
  if (s.mode && !taken.includes(s.mode))
    return `settings.mode: ${s.mode} is not one of the modes ${offered.join(", ")}`;
  if (s.effort && !efforts.some((e) => e === s.effort))
    return `settings.effort: ${s.effort} is not one of the efforts ${efforts.join(", ")}`;
  if (s.model && (!/^[\w.:/-]+$/u.test(s.model) || s.model.startsWith("-")))
    return "settings.model: this is not a model name";
  return undefined;
}
/** Why the engine cannot start a spec with the app's own `settings`, without a path or a secret. */
export function specProblem(
  spec: StartSpec,
  caps: Capabilities,
  { settings, unrestricted }: { settings?: Json; unrestricted?: boolean },
): string | undefined {
  const problems = checkSpec(spec, caps);
  if (problems.length) return problems.join(", ");
  // The mode without checks starts in the default mode where it is not offered.
  const chosen = settingsProblem(
    spec.settings ?? {},
    modes,
    offeredModes(unrestricted ? { unrestricted } : {}),
  );
  if (chosen) return chosen;
  for (const field of ["handle", "resume"] as const)
    if (spec[field] !== undefined && !sessionIdPattern.test(spec[field]))
      return `${field}: this is not a session id of Claude. A handle saved by another backend does not work here`;
  if (settings !== undefined && record(settings) !== settings)
    return "The app's engine settings must be an object";
  if (
    settings !== undefined &&
    (findPolicyBypass(settings) || Object.hasOwn(record(settings), "permissions"))
  )
    return "The app's engine settings may not set permissions or how the engine asks for them";
  if (spec.settingSources !== "inherit") {
    const unknown = spec.settingSources.find((x) => !sources.some((s) => s === x));
    if (unknown !== undefined)
      return `settingSources: ${unknown} is not one of ${sources.join(", ")}`;
  }
  if (spec.mcp !== "inherit") {
    const name = Object.keys(spec.mcp.strict).find((k) => !/^[\w-]+$/u.test(k) || k.includes("__"));
    if (name !== undefined)
      return `mcp.${name}: a server's name may only have letters, digits, _ and -, and no __`;
  }
  return undefined;
}
/** The engine keeps no session under the handle it should resume. */
export const unknownSession =
  "resume: Claude has no saved session with this handle. It may have been deleted, or another backend saved it";
/** An in-process tool the engine cannot be told about. */
export const unusableTools =
  "mcp: an in-process tool needs an inputSchema for an object and a name of its own";
/**
 * What the engine runs unasked in its default mode although it outlasts the call or leaves the machine:
 * timers, worktrees, messages to other agents, pages of sites the engine trusts and the resources of
 * connected servers. Subagents are not among them, because their calls are asked about one by one.
 */
export const unaskedTools = [
  "CronCreate",
  "CronDelete",
  "ScheduleWakeup",
  "EnterWorktree",
  "ExitWorktree",
  "SendMessage",
  "WebFetch",
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
  "ReadMcpResourceDirTool",
] as const;
/** The app's engine settings, with a rule to ask about those tools when the host decides about every call. */
export function engineSettings(spec: StartSpec, settings?: Json): Json | undefined {
  return spec.hostPolicy
    ? { ...record(settings), permissions: { ask: [...unaskedTools] } }
    : settings;
}
export function toolAllowed(spec: ToolsSpec, name: string, server?: string): boolean {
  if (spec === "inherit") return true;
  const family = server ? "mcp" : toolCall(name, null).family;
  return permitsTool(spec, { name, family, ...(server === undefined ? {} : { server }) });
}
export function builtinTools(...specs: ToolsSpec[]): string[] | undefined {
  return specs.every((s) => s === "inherit")
    ? undefined
    : CLAUDE_TOOLS.map((t) => t.name).filter((name) => specs.every((s) => toolAllowed(s, name)));
}
export function claudeCapabilities(): Capabilities {
  return {
    ...MINIMAL_CAPABILITIES,
    commands: ["send", "interrupt", "respond", "configure"],
    requestKinds: ["permission", "question"],
    history: true,
    mintHandle: true,
    limits: ["maxTurns"],
    isolation: ["env", "tools", "settingSources", "systemPromptAppend", "mcp"],
    mcpTransports: ["stdio", "http", "inproc"],
    callIds: true,
    hostPolicy: { mode: "default" },
  };
}
type Respond = Extract<AgentCommand, { op: "respond" }>;
/** What an adapter does for the shared dispatcher. */
export interface ClaudeActions {
  send(command: SendCommand): Outcome;
  interrupt(): Outcome;
  /** For an adapter that holds messages and announces the command. */
  withdraw?(clientId: string): Outcome;
  configure(settings: Settings): Outcome;
  answer(key: string, response: Json): boolean;
  /** Put the engine back into its default mode. It runs without checks, which the app did not allow. */
  restrict(): void;
}
/** What the engine said when it came up. */
export interface ClaudeReady {
  models?: string[];
  mode?: string;
  autoMode?: boolean;
  /** The start asked for the mode without checks and got the default mode. */
  modeRefused?: boolean;
}
export interface ClaudeRuntime {
  dispatch(value: AgentCommand): Outcome;
  readonly handle: string | undefined;
  readonly turn: string | undefined;
  readonly settings: Settings;
  /** What the person chose for the next turn. */
  readonly pending: Settings | undefined;
  /** The modes a host may choose now. */
  readonly modes: readonly string[];
  readonly exited: boolean;
  ready(id: string, o?: ClaudeReady): void;
  begin(c: SendCommand): void;
  /** Shows a message that waits for the running answer. */
  hold(c: SendCommand): void;
  /** Gives back a message that was held, or all of them. */
  withdraw(clientId?: string): void;
  configure(next: Settings, pending?: boolean): void;
  push(f: ClaudeFrame): AgentEventBody[];
  settle(): void;
  /** `message` is stored and shown, so it holds no path and no secret. */
  exit(reason: ExitReason, message?: string): void;
}
export function runtime(
  deps: BackendDeps,
  spec: StartSpec,
  caps: Capabilities,
  actions: ClaudeActions,
  o: { unrestricted?: boolean } = {},
): ClaudeRuntime {
  const fold = createClaudeFold({ idleGatedTurns: !caps.persistentProcess, ids: deps.ids });
  const requests = new Map<string, AgentRequest>();
  const clients = new Set<string>();
  let exited = false,
    handle: string | undefined,
    turn: string | undefined,
    settings = spec?.settings ?? {},
    pending: Settings | undefined,
    restricting = false,
    offers: Offers & { modes: readonly string[] } = {
      modes: offeredModes(o),
      efforts: [...efforts],
    };
  function publishSettings() {
    publish([{ type: "settings", settings, ...(pending ? { pending } : {}) }]);
  }
  function refuseMode() {
    publish([{ type: "notice", notice: { kind: "mode_not_offered" } }]);
  }
  /** Follows the mode the engine reports, whoever changed it. */
  function follow(mode: string) {
    if (mode === uncheckedMode && !o.unrestricted) {
      if (restricting) return;
      restricting = true;
      refuseMode();
      actions.restrict();
      return;
    }
    restricting = false;
    if (mode === settings.mode) return;
    settings = { ...settings, mode };
    publishSettings();
  }
  function publish(events: AgentEventBody[]) {
    for (const event of events) {
      if (exited) return;
      switch (event.type) {
        case "session_ready":
          handle = event.handle;
          event.settings = {
            ...settings,
            ...event.settings,
            ...(settings.mode ? { mode: settings.mode } : {}),
          };
          settings = event.settings;
          event.offers = offers;
          break;
        case "turn_started":
          turn = event.turnId;
          break;
        case "turn_ended":
          turn = undefined;
          break;
        case "request_open":
          requests.set(event.request.requestKey, event.request);
          break;
        case "request_closed":
          requests.delete(event.requestKey);
          break;
        case "session_exited":
          exited = true;
          if (event.reason !== "stopped")
            deps.logger?.warn("claude.exit", { reason: event.reason });
          break;
      }
      deps.emit(event);
    }
  }
  function answer(c: Respond): Outcome {
    const req = requests.get(c.requestKey);
    if (!req) return { status: "refused", reason: "unknown_request" };
    if (!checkDecision(req, c.decision).ok) return { status: "refused", reason: "rejected" };
    // An approved plan would go on in the mode before it, which can be freer than one chosen since.
    const leaving = c.decision.kind === "allow" && req.tool?.name === PLAN_EXIT;
    const { mode: chosen, ...rest } = (leaving && pending) || {};
    const mode = chosen === "plan" ? "default" : chosen;
    const response = permissionResponse(
      c.requestKey,
      c.decision,
      req.tool?.input ?? {},
      record(record(req.native)["request"]),
      mode,
    );
    if (!actions.answer(c.requestKey, response))
      return { status: "refused", reason: "not_running" };
    publish(fold.answered(c.requestKey, c.decision));
    if (mode) {
      settings = { ...settings, mode };
      pending = Object.keys(rest).length ? rest : undefined;
      publishSettings();
    }
    return { status: "ok" };
  }
  function dispatch(value: AgentCommand): Outcome {
    try {
      if (exited) return { status: "refused", reason: "not_running" };
      const c = AgentCommandSchema.parse(value);
      if (!caps.commands.includes(c.op)) return { status: "refused", reason: "unsupported" };
      if (!handle) return { status: "refused", reason: "not_ready" };
      switch (c.op) {
        case "send": {
          if (clients.has(c.clientId)) return { status: "refused", reason: "rejected" };
          if (Object.keys(c.turn ?? {}).some((k) => !caps.perTurn.some((field) => field === k)))
            return { status: "refused", reason: "unsupported" };
          if (turn && caps.midTurnSend === "none") return { status: "refused", reason: "busy" };
          clients.add(c.clientId);
          const result = actions.send(c);
          if (result.status !== "ok" && result.status !== "pending") clients.delete(c.clientId);
          return result;
        }
        case "interrupt":
          return actions.interrupt();
        case "withdraw":
          return actions.withdraw?.(c.clientId) ?? { status: "refused", reason: "unsupported" };
        case "respond":
          return answer(c);
        case "configure":
          return settingsProblem(c.settings, offers.modes) === undefined
            ? actions.configure(c.settings)
            : { status: "refused", reason: "rejected" };
        default:
          return { status: "refused", reason: "unsupported" };
      }
    } catch {
      return { status: "refused", reason: "rejected" };
    }
  }
  return {
    dispatch,
    get handle() {
      return handle;
    },
    get turn() {
      return turn;
    },
    get settings() {
      return settings;
    },
    get pending() {
      return pending;
    },
    get modes() {
      return offers.modes;
    },
    get exited() {
      return exited;
    },
    ready(id: string, r: ClaudeReady = {}) {
      offers = {
        ...offers,
        modes: offeredModes({ ...o, ...r }),
        ...(r.models?.length ? { models: r.models } : {}),
      };
      if (r.mode) settings = { ...settings, mode: r.mode };
      publish(fold.push({ type: "system", subtype: "init", session_id: id }));
      if (r.modeRefused) refuseMode();
    },
    begin(c: SendCommand) {
      publish([...fold.noteSend(c.clientId, c.content, c.meta), ...fold.begin()]);
    },
    hold(c: SendCommand) {
      publish(fold.hold(c.clientId, c.content, c.meta));
    },
    withdraw(clientId?: string) {
      publish(fold.withdraw(clientId));
    },
    configure(next: Settings, later = false) {
      pending = later ? next : undefined;
      if (!later) settings = { ...settings, ...next };
      publishSettings();
    },
    push(f: ClaudeFrame) {
      const mode = string(f["permissionMode"]);
      if (handle && mode && f.type === "system" && !f["parent_tool_use_id"]) follow(mode);
      const events = fold.push(f);
      if (events.some((e) => !AgentEventBodySchema.safeParse(e).success))
        throw new Error("Invalid engine event");
      publish(events);
      return events;
    },
    settle() {
      publish(fold.settle("interrupted"));
    },
    exit(reason: ExitReason, message?: string) {
      if (exited) return;
      const lost = reason === "crashed" && handle !== undefined;
      publish([
        ...fold.withdraw(),
        ...fold.settle(reason === "stopped" ? "interrupted" : lost ? "lost" : "exited"),
        {
          type: "session_exited",
          reason,
          resumable: !!handle && (reason === "stopped" || reason === "crashed"),
          ...(message === undefined ? {} : { message }),
        },
      ]);
    },
  };
}
export function historyEvents(handle: string, rows: readonly unknown[]): AgentEventBody[] {
  let index = 0;
  // Nothing goes on after a saved turn, which the idle signal says.
  const fold = createClaudeFold({
    idleGatedTurns: true,
    ids: { next: () => "history-" + String(++index) },
  });
  const end = () => [
    ...fold.push({ type: "result", subtype: "success" }),
    ...fold.push({ type: "system", subtype: "session_state_changed", state: "idle" }),
  ];
  const events = fold.push({ type: "system", subtype: "init", session_id: handle });
  let active = false;
  for (const row of rows) {
    const f = ClaudeFrameSchema.safeParse(row).data;
    if (!f) continue;
    if (f.type === "user" && !f["parent_tool_use_id"] && !f["isMeta"]) {
      const content = record(f["message"])["content"];
      const parts = (
        Array.isArray(content) ? content : [{ type: "text", text: content ?? null }]
      ).flatMap((raw) => {
        const b = record(raw),
          s = record(b["source"]);
        const part = PartSchema.safeParse(
          b["type"] === "image"
            ? { type: "image", mediaType: s["media_type"], data: s["data"] }
            : b,
        ).data;
        return part ? [part] : [];
      });
      if (parts.length) {
        if (active) events.push(...end());
        active = true;
        events.push(
          ...fold.noteSend(string(f["uuid"]) ?? "row-" + String(++index), parts),
          ...fold.begin(),
        );
      }
    }
    if (f.type === "user" || f.type === "assistant") events.push(...fold.push(f));
  }
  if (active) events.push(...end());
  return events.map((e) => AgentEventBodySchema.parse(e));
}
export function remoteServers(
  spec: StartSpec,
  turn: ToolsSpec = "inherit",
): Record<
  string,
  | { type: "stdio"; args: string[]; env: Readonly<Record<string, string>>; command: string }
  | { type: "http"; url: string; headers?: Readonly<Record<string, string>> }
> {
  if (spec.mcp === "inherit") return {};
  return Object.fromEntries(
    Object.entries(spec.mcp.strict).flatMap(([name, s]) => {
      if (
        s.transport === "inproc" ||
        ![spec.tools, turn].every(
          (t) =>
            toolAllowed(t, "mcp__" + name + "__*", name) &&
            (t === "inherit" ||
              !t.only.deny?.some((d) => "name" in d && d.name.startsWith("mcp__" + name + "__"))),
        )
      )
        return [];
      return [
        [
          name,
          s.transport === "stdio"
            ? { type: "stdio" as const, command: s.command, args: [...s.args], env: s.env }
            : { type: "http" as const, url: s.url, ...(s.headers ? { headers: s.headers } : {}) },
        ],
      ];
    }),
  );
}

export const sessionIdPattern: RegExp = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
export function projectKey(cwd: string): string {
  return cwd.replace(/[^a-z0-9]/giu, "-");
}
export function authFailure(f: ClaudeFrame): boolean {
  return (
    f["error"] === "authentication_failed" ||
    (f.type === "result" &&
      f["is_error"] === true &&
      /invalid api key|authentication failed|not logged in|please run \/login|authentication_error/iu.test(
        JSON.stringify(f["result"] ?? f["errors"]),
      ))
  );
}

export interface HistorySource {
  list(cwd?: string): Promise<HistoryEntry[]>;
  read(handle: string, cwd?: string): Promise<readonly unknown[] | undefined>;
}
export function history(
  source: HistorySource,
): Required<Pick<AgentBackend, "listHistory" | "readHistory">> {
  return {
    async *listHistory(o) {
      yield* await source.list(o?.cwd);
    },
    async readHistory(handle, o) {
      try {
        const rows = sessionIdPattern.test(handle) ? await source.read(handle, o?.cwd) : undefined;
        return rows?.length
          ? ok(historyEvents(handle, rows))
          : err(HistoryFailures.make("not_found", "Unknown session"));
      } catch {
        return err(HistoryFailures.make("unreadable", "Cannot read session"));
      }
    },
  };
}
/**
 * What a read found, or undefined when nothing is there: no such entry, a file where a folder is looked for, or
 * a name too long to exist.
 */
async function there<T>(found: Promise<T>): Promise<T | undefined> {
  try {
    return await found;
  } catch (e) {
    const code = e && typeof e === "object" && "code" in e ? e.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ENAMETOOLONG") return undefined;
    throw e;
  }
}
export function transcriptFiles(
  store: string,
  fs: {
    readText(path: string): Promise<string | undefined>;
    list(dir: string): Promise<{ name: string; mtimeMs: number }[]>;
  },
): HistorySource {
  const list = async (path: string) => (await there(fs.list(path))) ?? [];
  const folders = async () =>
    (await list(store)).map((d) => d.name).filter((n) => /^[\w-]+$/u.test(n));
  return {
    async list(cwd) {
      const entries: HistoryEntry[] = [];
      for (const dir of cwd ? [projectKey(cwd)] : await folders()) {
        for (const { name, mtimeMs } of await list(store + "/" + dir)) {
          const handle = name.slice(0, -6);
          if (name.endsWith(".jsonl") && sessionIdPattern.test(handle))
            entries.push({ handle, updatedAt: new Date(mtimeMs).toISOString() });
        }
      }
      return entries;
    },
    async read(handle, cwd) {
      if (!sessionIdPattern.test(handle)) return undefined;
      const from = (dir: string) => there(fs.readText(store + "/" + dir + "/" + handle + ".jsonl"));
      let data = cwd && (await from(projectKey(cwd)));
      // The engine names a folder after the real path and shortens a long one, so the name made here can miss.
      let unreadable: unknown;
      if (!data)
        for (const dir of await folders())
          try {
            if ((data = await from(dir))) break;
          } catch (e) {
            unreadable = e;
          }
      // Only a search that saw every folder may say that the session is unknown.
      if (!data && unreadable) throw unreadable;
      return data
        ?.split("\n")
        .filter((line) => line.trim())
        .map((line): unknown => JSON.parse(line));
    },
  };
}

export interface ToolEntry {
  tool: InprocTool;
  input: z.ZodObject;
}
export function inprocTools(
  spec: StartSpec,
  turn: ToolsSpec = "inherit",
): Map<string, ToolEntry[]> {
  const servers = new Map<string, ToolEntry[]>();
  if (spec.mcp === "inherit") return servers;
  for (const [name, s] of Object.entries(spec.mcp.strict)) {
    if (s.transport !== "inproc") continue;
    const tools = s.tools
      .filter((t) =>
        [spec.tools, turn].every((rule) => toolAllowed(rule, "mcp__" + name + "__" + t.name, name)),
      )
      .map((tool) => {
        const input = z.fromJSONSchema(record(tool.inputSchema));
        if (!(input instanceof z.ZodObject)) throw new Error("Expected an object tool schema");
        return { tool, input };
      });
    if (new Set(tools.map((t) => t.tool.name)).size !== tools.length)
      throw new Error("Duplicate tool");
    if (tools.length) servers.set(name, tools);
  }
  return servers;
}
export async function invokeTool(
  tool: InprocTool,
  input: z.ZodObject,
  args: unknown,
  ctx: InprocToolContext,
): Promise<Json> {
  try {
    if (ctx.signal.aborted) throw new Error();
    const result = await tool.run(z.json().parse(input.parse(args)), ctx);
    return { ...result, content: toolContent(result.content) };
  } catch {
    return { content: [{ type: "text", text: "Tool failed" }], isError: true };
  }
}
