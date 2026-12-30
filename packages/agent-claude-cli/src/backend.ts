import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  authFailure,
  builtinTools,
  type ClaudeActions,
  type ClaudeControlMap,
  type ClaudeFrame,
  ClaudeFrameSchema,
  callIdIn,
  claudeCapabilities,
  controlEnvelope,
  engineSettings,
  history,
  inprocTools,
  invokeTool,
  parseInitializeReply,
  record,
  remoteServers,
  runtime,
  safeStart,
  specProblem,
  string,
  type ToolEntry,
  transcriptFiles,
  uncheckedMode,
  unknownSession,
  unusableTools,
  userMessage,
} from "@keel-kit/agent-claude-wire";
import type {
  AgentBackend,
  AgentSession,
  BackendDeps,
  Capabilities,
  ExitReason,
  Outcome,
  SendCommand,
  Settled,
  StartSpec,
} from "@keel-kit/agent-contract";
import {
  buildChildEnv,
  type ChildFs,
  type ChildLike,
  type ConfigDirs,
  type CorrelatorFailure,
  CorrelatorFailures,
  createCorrelator,
  readJsonLines,
  type Spawner,
  stopChild,
  toSettled,
  writeJsonLine,
} from "@keel-kit/agent-stdio";
import { linkedConfigDirs, nodeChildFs } from "@keel-kit/agent-stdio/node";
import type { Cancel, Json } from "@keel-kit/base";
import { keelPaths } from "@keel-kit/base/paths";
import {
  type CacheOptions,
  ensurePinned,
  type Installed,
  type PinFailure,
  type PinRef,
} from "@keel-kit/cli-pin";
import type { Logger } from "@keel-kit/log";
import { err, type Result } from "@keel-kit/result";

export const probes: WeakMap<
  ClaudeControlClient,
  (subtype: string, payload: Json) => Promise<Result<Json, CorrelatorFailure>>
> = new WeakMap();
export const pin: PinRef = { pinFile: new URL("../pin.json", import.meta.url) };
export function ensureEngine(o: CacheOptions = {}): Promise<Result<Installed, PinFailure>> {
  return ensurePinned(pin, o);
}
type Env = Readonly<Record<string, string | undefined>>;
export function resolveHome(env: Env): string {
  return resolve(env["CLAUDE_CONFIG_DIR"] || join(env["HOME"] || homedir(), ".claude"));
}
export function createConfigDirs(o: {
  root?: string;
  sessionsStore?: string;
  env: Env;
}): ConfigDirs {
  const home = resolveHome(o.env);
  const root =
    o.root ??
    join(keelPaths(o.env, { home: o.env["HOME"] || homedir() }).state, "agent-claude-cli");
  return linkedConfigDirs({
    root,
    home,
    sessionsStore: o.sessionsStore ?? join(root, "projects"),
    link: "projects",
  });
}
export interface ClaudeCliOptions {
  cacheRoot?: string;
  spawner: Spawner;
  configDirs?: ConfigDirs;
  fs?: ChildFs;
  settings?: Json;
  /** Also offer the engine's mode without checks. Off, a start or a change into that mode ends in `default`. */
  unrestricted?: boolean;
  entrypoint: string;
  stream?: { subagentText?: boolean; hookEvents?: boolean; thinking?: "summarized" | "omitted" };
  controlTimeoutMs?: number;
  stopGraceMs?: number;
  logger?: Logger;
  rawTap?(frame: Json, dir: "in" | "out"): void;
}
export interface ClaudeControlClient {
  request<S extends keyof ClaudeControlMap>(
    s: S,
    p: ClaudeControlMap[S]["req"],
    timeoutMs?: number,
  ): Promise<Result<ClaudeControlMap[S]["res"], CorrelatorFailure>>;
  onFrame(fn: (f: ClaudeFrame) => void): Cancel;
}
export interface ClaudeCliSession extends AgentSession {
  readonly control: ClaudeControlClient;
  readonly pid?: number | undefined;
}
export type ClaudeCliBackend = Omit<AgentBackend, "start"> & {
  start(s: StartSpec, d: BackendDeps): ClaudeCliSession;
};
export function buildArgv(
  asked: StartSpec,
  o: Pick<ClaudeCliOptions, "settings" | "stream" | "unrestricted"> = {},
): string[] {
  const spec = safeStart(asked, o.unrestricted);
  const args = [
    "--output-format",
    "stream-json",
    "--verbose",
    "--input-format",
    "stream-json",
    "--include-partial-messages",
    "--permission-prompt-tool",
    "stdio",
  ];
  if (spec.handle) args.push("--session-id", spec.handle);
  if (spec.resume) args.push("--resume", spec.resume);
  if (spec.fork) args.push("--fork-session");
  if (spec.settings?.model) args.push("--model", spec.settings.model);
  if (spec.settings?.mode) args.push("--permission-mode", spec.settings.mode);
  if (o.unrestricted) args.push("--allow-dangerously-skip-permissions");
  if (spec.settings?.effort) args.push("--effort", spec.settings.effort);
  const settings = engineSettings(spec, o.settings);
  if (settings) args.push("--settings", JSON.stringify(settings));
  if (o.stream?.subagentText) args.push("--forward-subagent-text");
  if (o.stream?.hookEvents) args.push("--include-hook-events");
  if (spec.settingSources !== "inherit")
    args.push("--setting-sources", spec.settingSources.join(","));
  if (spec.plugins !== "inherit") for (const path of spec.plugins) args.push("--plugin-dir", path);
  if (spec.mcp !== "inherit" || spec.tools !== "inherit") args.push("--strict-mcp-config");
  if (spec.mcp !== "inherit") args.push("--await-initialize");
  if (spec.systemPromptAppend) args.push("--append-system-prompt", spec.systemPromptAppend);
  if (spec.limits?.maxTurns) args.push("--max-turns", String(spec.limits.maxTurns));
  const tools = builtinTools(spec.tools);
  if (tools) args.push("--tools", tools.join(","));
  return args;
}
function capabilities(o: ClaudeCliOptions): Capabilities {
  return {
    ...claudeCapabilities(),
    commands: ["send", "interrupt", "withdraw", "respond", "configure"],
    persistentProcess: true,
    liveSettings: true,
    midTurnSend: "queue",
    fork: true,
    settleBoundMs: o.controlTimeoutMs ?? 10000,
  };
}
export function backend(
  o: ClaudeCliOptions,
  resolveBin: () => string | undefined,
): ClaudeCliBackend {
  const files = transcriptFiles(
    o.configDirs?.sessionsStore ?? join(resolveHome(process.env), "projects"),
    o.fs ?? nodeChildFs,
  );
  return {
    id: "claude-cli",
    capabilities: () => capabilities(o),
    ...history(files),
    start(asked, deps) {
      const caps = capabilities(o);
      const spec = safeStart(asked, o.unrestricted);
      const pending = createCorrelator({ clock: deps.clock, ids: deps.ids });
      const keys = new Map<string, string>();
      const frames = new Set<(f: ClaudeFrame) => void>();
      const queue: SendCommand[] = [];
      let tools = new Map<string, ToolEntry[]>();
      const calls = new Map<string, AbortController>();
      function cancelTools() {
        for (const abort of calls.values()) abort.abort();
        calls.clear();
      }
      async function mcp(f: ClaudeFrame) {
        const req = record(f["request"]),
          message = record(req["message"]),
          params = record(message["params"]);
        const server = string(req["server_name"]) ?? "",
          id = string(f["request_id"]) ?? "";
        const entries = tools.get(server);
        const rpc = { jsonrpc: "2.0", id: message["id"] ?? null };
        let result: Json | undefined;
        switch (message["method"]) {
          case "initialize":
            result = {
              protocolVersion: params["protocolVersion"] ?? "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: server, version: "1" },
            };
            break;
          case "ping":
            result = {};
            break;
          case "tools/list":
            result = {
              tools:
                entries?.map(({ tool: { name, description, inputSchema } }) => ({
                  name,
                  description,
                  inputSchema,
                })) ?? [],
            };
            break;
          case "tools/call": {
            const entry = entries?.find((e) => e.tool.name === params["name"]);
            // A subagent may call a tool when no turn is open.
            if (!entry || interrupting) break;
            const abort = new AbortController();
            calls.set(id, abort);
            result = await invokeTool(entry.tool, entry.input, params["arguments"] ?? {}, {
              signal: abort.signal,
              ...callIdIn(params["_meta"]),
            });
            if (!calls.delete(id)) return;
            break;
          }
        }
        const reply =
          result === undefined
            ? { ...rpc, error: { code: -32601, message: "Unsupported call" } }
            : { ...rpc, result };
        write({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: id,
            response: message["id"] === undefined ? {} : { mcp_response: reply },
          },
        });
      }
      let child: ChildLike | undefined, dir: Awaited<ReturnType<ConfigDirs["fresh"]>> | undefined;
      let stopping: Promise<void> | undefined,
        closing = false,
        /** The engine answers a prompt or a subagent's report, and will say when that has ended. */
        answering = false,
        interrupting = false;
      const actions: ClaudeActions = {
        send(c) {
          if (rt.turn || queue.length) {
            queue.push(c);
            rt.hold(c);
            return { status: "ok", delivery: "queued" };
          }
          return send(c);
        },
        answer: (_, response) => write(response),
        interrupt() {
          if (!rt.turn) return { status: "refused", reason: "not_ready" };
          // What waits goes back to the person. One sent after this has its turn once the engine has stopped.
          queue.length = 0;
          rt.withdraw();
          interrupting = true;
          cancelTools();
          return {
            status: "pending",
            settled: request("interrupt", {}).then((r) => {
              if (!r.ok) interrupting = false;
              // With only subagents at work the engine stops them and reports no end.
              else if (!answering && interrupting) ended();
              return toSettled(r);
            }),
          };
        },
        withdraw(clientId) {
          const at = queue.findIndex((c) => c.clientId === clientId);
          if (at < 0) return { status: "refused", reason: "rejected" };
          queue.splice(at, 1);
          rt.withdraw(clientId);
          return { status: "ok", delivery: "withdrawn" };
        },
        configure(settings) {
          const changes = Object.keys(settings);
          if (changes.length !== 1) return { status: "refused", reason: "rejected" };
          const reply = settings.model
            ? request("set_model", { model: settings.model })
            : settings.mode
              ? request("set_permission_mode", { mode: settings.mode })
              : request("apply_flag_settings", {
                  settings: { effortLevel: settings.effort ?? null },
                });
          const before = rt.settings;
          return {
            status: "pending",
            settled: reply.then((r) => {
              // The engine's own report of the new mode can come first.
              const reported = settings.mode !== undefined && rt.settings !== before;
              if (r.ok && !closing && !reported) rt.configure(settings);
              return toSettled(r);
            }),
          };
        },
        restrict() {
          void restrict().then((done) => {
            if (!done) void close("crashed");
          });
        },
      };
      /** The turn is over, so the next message can go. */
      function ended(result?: ClaudeFrame) {
        if (interrupting || !result) rt.settle();
        else rt.push(result);
        interrupting = answering = false;
        const next = queue.shift();
        if (!closing && next && send(next).status !== "ok") void close("crashed");
      }
      const rt = runtime(
        { ...deps, ...(o.logger ? { logger: o.logger } : {}) },
        spec,
        caps,
        actions,
        o,
      );
      async function restrict(): Promise<boolean> {
        return (await request("set_permission_mode", { mode: "default" })).ok;
      }
      function write(frame: Json): boolean {
        if (closing || !child) return false;
        try {
          o.rawTap?.(frame, "out");
          return writeJsonLine(child.stdin, frame);
        } catch {
          return false;
        }
      }
      function send(c: SendCommand): Settled {
        if (!write(userMessage(c.content)))
          return { status: "error", message: "Cannot write prompt" };
        answering = true;
        rt.begin(c);
        return { status: "ok", delivery: "started" };
      }
      async function request(
        subtype: string,
        payload: Json,
        timeout = caps.settleBoundMs,
      ): Promise<Result<Json, CorrelatorFailure>> {
        if (!child || closing)
          return err(CorrelatorFailures.make("not_running", "Engine unavailable"));
        const slot = pending.open(timeout);
        keys.set(slot.id, slot.key);
        if (!write(controlEnvelope(slot.id, subtype, payload)))
          pending.fail(slot.key, "Control write failed");
        try {
          return await slot.settled;
        } finally {
          keys.delete(slot.id);
        }
      }
      const control: ClaudeControlClient = {
        async request<S extends keyof ClaudeControlMap>(
          s: S,
          p: ClaudeControlMap[S]["req"],
          timeout?: number,
        ) {
          if (
            (s === "set_permission_mode" && !rt.modes.some((m) => m === record(p)["mode"])) ||
            s === "apply_flag_settings" ||
            s === "initialize" ||
            (s === "mcp_set_servers" && (spec.mcp !== "inherit" || spec.tools !== "inherit"))
          )
            return err(CorrelatorFailures.make("remote_error", "Control conflicts with policy"));
          const result = await request(s, p, timeout);
          return result;
        },
        onFrame(fn) {
          frames.add(fn);
          return () => {
            frames.delete(fn);
          };
        },
      };
      probes.set(control, request);
      function receive(value: unknown) {
        if (closing) return;
        try {
          const f = ClaudeFrameSchema.parse(value);
          o.rawTap?.(f, "in");
          for (const fn of frames) fn(f);
          if (f.type === "control_response") {
            const r = record(f["response"]),
              key = keys.get(string(r["request_id"]) ?? "");
            if (key) {
              if (r["subtype"] === "success") pending.resolve(key, r["response"] ?? {});
              else pending.fail(key, "Engine refused control");
              return;
            }
          }
          if (f.type === "control_request" && record(f["request"])["subtype"] === "mcp_message") {
            void mcp(f).catch(() => close("crashed"));
            return;
          }
          if (f.type === "control_cancel_request") {
            const id = string(f["request_id"]) ?? "";
            calls.get(id)?.abort();
            calls.delete(id);
          }
          if (authFailure(f)) {
            void close("auth_required");
            return;
          }
          if (f.type === "system" && f["subtype"] === "init") {
            if (f["session_id"] !== rt.handle) {
              void close("handshake_failed");
              return;
            }
            // Comes before every answer, also before one to a subagent's report.
            answering = true;
          }
          if (f.type === "result" && !f["parent_tool_use_id"]) {
            ended(f);
            return;
          }
          const events = rt.push(f);
          if (f.type === "control_request" && !events.some((e) => e.type === "request_open")) {
            write({
              type: "control_response",
              response: {
                subtype: "error",
                request_id: f["request_id"] ?? null,
                error: "Unsupported request",
              },
            });
          }
        } catch {
          void close("crashed");
        }
      }
      async function launch(): Promise<void> {
        if (closing) return;
        const problem =
          specProblem(spec, caps, o) ??
          (o.entrypoint ? undefined : "The backend's option entrypoint is empty");
        if (problem) {
          void close("spec_rejected", { message: problem });
          return;
        }
        if (spec.hostPolicy && (spec.settingSources === "inherit" || spec.settingSources.length)) {
          void close("spec_rejected", {
            message:
              "The app decides about every tool call, so the person's own rules, hooks and sandbox must not answer first. Pass settingSources: []",
          });
          return;
        }
        try {
          tools = inprocTools(spec);
        } catch {
          void close("spec_rejected", { message: unusableTools });
          return;
        }
        const bin = resolveBin();
        if (!bin) {
          void close("engine_mismatch");
          return;
        }
        if (spec.resume && !(await files.read(spec.resume, spec.cwd))?.length) {
          void close("spec_rejected", { message: unknownSession });
          return;
        }
        const handle = spec.handle ?? ((!spec.fork && spec.resume) || randomUUID());
        dir = await o.configDirs?.fresh(handle);
        if (closing) return;
        const from = spec.env === "inherit" ? process.env : spec.env.only;
        const env = buildChildEnv({
          from,
          pass: Object.keys(from),
          set: {
            CLAUDE_CODE_ENTRYPOINT: o.entrypoint,
            ...(dir ? { CLAUDE_CONFIG_DIR: dir.path } : {}),
          },
          drop: ["CLAUDECODE", "CLAUDE_CODE_SSE_PORT"],
        });
        child = await o.spawner.spawn({
          command: bin,
          args: buildArgv(spec.resume && !spec.fork ? spec : { ...spec, handle }, o),
          cwd: spec.cwd,
          env,
        });
        if (closing) return;
        child.stderr.onData(() => {});
        child.onGone(() => {
          void close("crashed");
        });
        child.onExit(() => {
          void close(rt.handle ? "crashed" : "handshake_failed");
        });
        readJsonLines(child.stdout, receive, () => {
          void close("crashed");
        });
        if (closing) return;
        const servers = remoteServers(spec);
        const init = await request(
          "initialize",
          spec.mcp === "inherit"
            ? {}
            : {
                mcpServers: servers,
                ...(tools.size ? { sdkMcpServers: [...tools.keys()] } : {}),
              },
        );
        if (
          !init.ok ||
          (Object.keys(servers).length > 0 && record(init.value)["mcp_servers_applied"] !== true)
        ) {
          void close("handshake_failed");
          return;
        }
        if (
          o.stream?.thinking &&
          !(await request("set_max_thinking_tokens", { thinking_display: o.stream.thinking })).ok
        ) {
          void close("handshake_failed");
          return;
        }
        const reply = parseInitializeReply(init.value);
        let modeRefused = spec !== asked;
        if (reply.mode === uncheckedMode && !o.unrestricted) {
          if (!(await restrict())) {
            void close("handshake_failed");
            return;
          }
          reply.mode = "default";
          modeRefused = true;
        }
        if (!closing) rt.ready(handle, { ...reply, modeRefused });
      }
      const launching = Promise.resolve()
        .then(launch)
        .catch(() => {
          void close("spawn_failed");
        });
      function close(
        reason: ExitReason,
        {
          graceMs = o.stopGraceMs ?? 1000,
          message,
        }: { graceMs?: number | undefined; message?: string } = {},
      ): Promise<void> {
        if (stopping) return stopping;
        closing = true;
        pending.closeAll();
        cancelTools();
        stopping = launching
          .then(async () => {
            try {
              if (child) await stopChild(child, { graceMs, clock: deps.clock });
            } finally {
              await dir?.remove();
            }
          })
          .catch(() => {
            reason = "crashed";
          })
          .then(() => {
            rt.exit(reason, message);
          });
        return stopping;
      }
      return {
        control,
        get pid() {
          return child?.pid;
        },
        dispatch(c): Outcome {
          return closing ? { status: "refused", reason: "not_running" } : rt.dispatch(c);
        },
        stop: (graceMs) => close("stopped", { graceMs }),
      };
    },
  };
}
