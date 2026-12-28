import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type getSessionMessages,
  type listSessions,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type SDKUserMessage,
  query as sdkQuery,
} from "@anthropic-ai/claude-agent-sdk";
import {
  authFailure,
  builtinTools,
  type ClaudeActions,
  ClaudeFrameSchema,
  claudeCapabilities,
  efforts,
  engineSettings,
  type HistorySource,
  history,
  inprocTools,
  isClaudeIdle,
  modes,
  record,
  runtime,
  safeStart,
  specProblem,
  transcriptFiles,
  unknownSession,
  unusableTools,
  userMessage,
} from "@keel-kit/agent-claude-wire";
import type {
  AgentBackend,
  Capabilities,
  SendCommand,
  StartSpec,
  TurnInput,
} from "@keel-kit/agent-contract";
import { buildChildEnv, type ConfigDirs, type Spawner } from "@keel-kit/agent-stdio";
import { linkedConfigDirs, nodeChildFs, nodeSpawner } from "@keel-kit/agent-stdio/node";
import type { Cancel, Json } from "@keel-kit/base";
import { keelPaths } from "@keel-kit/base/paths";
import type { Logger } from "@keel-kit/log";
import { z } from "zod";
import { bridge, bundled } from "./process.ts";
import { servers } from "./tools.ts";

export { ENGINE } from "./process.ts";

export interface ApiKeyCredential {
  kind: "api_key";
  read(): Promise<string>;
}
export interface TurnHookContext {
  key: string;
  turnId: string;
  context?: TurnInput["context"];
}
export interface QueryStream extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>;
  setPermissionMode?(mode: PermissionMode): Promise<unknown>;
  close(): void;
}
export type QueryFactory = (args: Parameters<typeof sdkQuery>[0]) => QueryStream;
export interface ClaudeSdkOptions {
  credential: ApiKeyCredential;
  query?: QueryFactory;
  history?: { listSessions: typeof listSessions; getSessionMessages: typeof getSessionMessages };
  spawner?: Spawner;
  configDirs?: ConfigDirs;
  settings?: Json;
  /** Also offer the engine's mode without checks. */
  unrestricted?: boolean;
  hooks?(turn: TurnHookContext): Options["hooks"];
  interruptFallbackMs?: number;
  logger?: Logger;
}
function capabilities(): Capabilities {
  return {
    ...claudeCapabilities(),

    hooks: true,
    perTurn: ["systemPromptAppend", "tools", "context"],
  };
}
function source(o: ClaudeSdkOptions, dirs: ConfigDirs): HistorySource {
  const readers = o.history;
  if (!readers) return transcriptFiles(dirs.sessionsStore, nodeChildFs);
  return {
    async list(cwd) {
      return (
        await readers.listSessions({ ...(cwd ? { dir: cwd } : {}), includeWorktrees: false })
      ).map((s) => ({
        handle: s.sessionId,
        summary: s.summary,
        updatedAt: new Date(s.lastModified).toISOString(),
      }));
    },
    read: (handle, cwd) => readers.getSessionMessages(handle, cwd ? { dir: cwd } : {}),
  };
}
/** At this pin the permission callback also gets these fields, which its type leaves out. */
const AskDetails = z.object({
  decisionReasonType: z.string().optional(),
  decisionReasonCode: z.string().optional(),
  requiresUserInteraction: z.boolean().optional(),
});
/** What this adapter rejects beyond the shared checks. */
function ownProblem({ settingSources, env }: StartSpec): string | undefined {
  if (settingSources !== "inherit" && settingSources.length)
    return "settingSources: this backend reads no personal settings. Pass []";
  if (env === "inherit") return undefined;
  const name = Object.keys(env.only).find((k) =>
    /^(ANTHROPIC|CLAUDE|AWS_|GOOGLE_|NODE_|DYLD_|LD_|.*PROXY)/iu.test(k),
  );
  return name && `env: this backend decides about ${name} itself. Leave it out`;
}
const deny: PermissionResult = { behavior: "deny", message: "Cancelled" };
export function createClaudeSdkBackend(o: ClaudeSdkOptions): AgentBackend {
  const root = join(keelPaths(process.env, { home: homedir() }).state, "agent-claude-sdk");
  const dirs =
    o.configDirs ??
    linkedConfigDirs({ root, home: root, sessionsStore: join(root, "projects"), link: "projects" });
  const files = source(o, dirs);
  return {
    id: "claude-sdk",
    capabilities,
    ...history(files),
    start(asked, deps) {
      const caps = capabilities();
      const spec = safeStart(asked, o.unrestricted);
      let stopping = false,
        resume = spec?.resume,
        key = "",
        bin = "";
      let current: QueryStream | undefined,
        controller: AbortController | undefined,
        cancel: Cancel | undefined;
      let interrupted = false;
      let draining = Promise.resolve();
      const answers = new Map<string, (result: PermissionResult) => void>();
      const actions: ClaudeActions = {
        send(c) {
          interrupted = false;
          controller = new AbortController();
          rt.begin(c);
          if (rt.pending) rt.configure(rt.pending);
          const abort = controller;
          draining = draining
            .then(() => run(c, abort))
            .catch(() => {
              if (!stopping) rt.exit("crashed");
            });
          return { status: "ok", delivery: "started" };
        },
        configure(settings) {
          rt.configure({ ...rt.pending, ...settings }, true);
          return { status: "ok" };
        },
        interrupt() {
          if (!rt.turn || !controller) return { status: "refused", reason: "not_ready" };
          interrupted = true;
          const abort = controller;
          cancel?.();
          cancel = deps.clock.setTimeout(() => abort.abort(), o.interruptFallbackMs ?? 10000);
          if (current) void current.interrupt().catch(() => abort.abort());
          else abort.abort();
          for (const answer of answers.values()) answer(deny);
          return { status: "ok" };
        },
        answer(id, frame) {
          const resolve = answers.get(id);
          if (!resolve) return false;
          const response = record(record(record(frame)["response"])["response"]);
          if (
            response["behavior"] === "allow" &&
            record(response["updatedInput"]) !== response["updatedInput"]
          )
            return false;
          resolve(
            z
              .discriminatedUnion("behavior", [
                z.object({ behavior: z.literal("deny"), message: z.string() }),
                z.object({
                  behavior: z.literal("allow"),
                  updatedInput: z.record(z.string(), z.unknown()),
                  updatedPermissions: z
                    .array(
                      z.discriminatedUnion("type", [
                        z.object({
                          type: z.literal("addRules"),
                          behavior: z.literal("allow"),
                          destination: z.literal("session"),
                          rules: z.array(
                            z.object({
                              toolName: z.string(),
                              ruleContent: z.string().exactOptional(),
                            }),
                          ),
                        }),
                        z.object({
                          type: z.literal("setMode"),
                          mode: z.enum(modes),
                          destination: z.literal("session"),
                        }),
                      ]),
                    )
                    .exactOptional(),
                }),
              ])
              .parse(response),
          );
          return true;
        },
        restrict() {
          const abort = controller;
          const back = current?.setPermissionMode?.("default") ?? Promise.reject(new Error());
          void back.catch(() => abort?.abort());
        },
      };
      const rt = runtime(
        { ...deps, ...(o.logger ? { logger: o.logger } : {}) },
        spec,
        caps,
        actions,
        o,
      );
      async function run(c: SendCommand, abort: AbortController) {
        if (stopping) return;
        const id = rt.handle,
          turnId = rt.turn;
        if (!turnId || !id) return;
        const turn = c.turn ?? {};
        const done = Promise.withResolvers<void>();
        const dir = await dirs.fresh(id);
        let transport: ReturnType<typeof bridge> | undefined;
        const end = () => done.resolve();
        abort.signal.addEventListener("abort", end, { once: true });
        async function* prompt(): AsyncGenerator<SDKUserMessage> {
          yield userMessage(c.content);
          await done.promise;
        }
        const notices: unknown[] = [];
        let idle: unknown,
          auth = false;
        try {
          if (abort.signal.aborted) return;
          const from = spec.env === "inherit" ? process.env : spec.env.only;
          const env = buildChildEnv({
            from,
            pass:
              spec.env === "inherit"
                ? ["PATH", "LANG", "LC_ALL", "TZ", "TMPDIR"]
                : Object.keys(from),
            set: {
              HOME: dir.path,
              CLAUDE_CONFIG_DIR: dir.path,
              CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
              CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            },
          });
          transport = bridge({
            env,
            bin,
            key,
            clock: deps.clock,
            cwd: spec.cwd,
            spawner: o.spawner ?? nodeSpawner,
          });
          const append = [spec.systemPromptAppend, turn.systemPromptAppend]
            .filter(Boolean)
            .join("\n");
          const tools = builtinTools(spec.tools, turn.tools ?? "inherit");
          const hooks = o.hooks?.({ key: id, turnId, context: turn.context });
          const options: Options = {
            cwd: spec.cwd,
            env,
            abortController: abort,
            pathToClaudeCodeExecutable: bin,
            spawnClaudeCodeProcess: transport.spawn,
            ...(resume ? { resume } : { sessionId: id }),
            settingSources: [],
            strictMcpConfig: true,
            mcpServersDelivery: "initialize",
            mcpServers: servers(spec, turn, abort.signal),
            includePartialMessages: true,
            ...(spec.limits?.maxTurns ? { maxTurns: spec.limits.maxTurns } : {}),
            settings: {
              ...record(engineSettings(spec, o.settings)),
              disableClaudeAiConnectors: true,
            },
            // `dontAsk` is not offered, but the engine may have reported it.
            permissionMode:
              ([...modes, "dontAsk"] as const).find((m) => m === rt.settings.mode) ?? "default",
            ...(o.unrestricted ? { allowDangerouslySkipPermissions: true } : {}),
            ...(rt.settings.model ? { model: rt.settings.model } : {}),
            ...(rt.settings.effort ? { effort: z.enum(efforts).parse(rt.settings.effort) } : {}),
            ...(tools ? { tools } : {}),
            ...(hooks ? { hooks } : {}),
            systemPrompt: { type: "preset", preset: "claude_code", ...(append ? { append } : {}) },
            canUseTool(name, input, info) {
              if (abort.signal.aborted || info.signal.aborted || interrupted || stopping)
                return Promise.resolve(deny);
              const requestId = info.requestId || deps.ids.next();
              return new Promise<PermissionResult>((resolve) => {
                const cancelRequest = () => {
                  rt.push({ type: "control_cancel_request", request_id: requestId });
                  finish(deny);
                };
                function finish(result: PermissionResult) {
                  info.signal.removeEventListener("abort", cancelRequest);
                  answers.delete(requestId);
                  resolve(result);
                }
                answers.set(requestId, finish);
                info.signal.addEventListener("abort", cancelRequest, { once: true });
                const details = AskDetails.parse(info);
                const events = rt.push({
                  type: "control_request",
                  request_id: requestId,
                  request: z.json().parse(
                    JSON.parse(
                      JSON.stringify({
                        subtype: "can_use_tool",
                        tool_name: name,
                        input,
                        tool_use_id: info.toolUseID,
                        permission_suggestions: info.suggestions,
                        suppress_always_allow_rule: info.suppressAlwaysAllowRule,
                        default_to_no: info.defaultToNo,
                        matched_ask_rule: info.matchedAskRule,
                        mcp_server: info.mcpServer,
                        blocked_path: info.blockedPath,
                        decision_reason: info.decisionReason,
                        decision_reason_type: details.decisionReasonType,
                        decision_reason_code: details.decisionReasonCode,
                        requires_user_interaction: details.requiresUserInteraction,
                        title: info.title,
                        display_name: info.displayName,
                        description: info.description,
                        agent_id: info.agentID,
                      }),
                    ),
                  ),
                });
                if (!events.some((e) => e.type === "request_open")) finish(deny);
              });
            },
          };
          current = (o.query ?? sdkQuery)({ options, prompt: prompt() });
          let result = false;
          for await (const value of current) {
            if (stopping) break;
            const f = ClaudeFrameSchema.parse(value);
            if (f.type === "system" && f["subtype"] === "init")
              resume = typeof f["session_id"] === "string" ? f["session_id"] : resume;
            if (authFailure(f)) {
              auth = true;
              break;
            }
            if (idle) {
              notices.push(f);
              continue;
            }
            if (f.type === "result" && !f["parent_tool_use_id"]) result = true;
            if (result && isClaudeIdle(f)) {
              idle = f;
              resume = rt.handle;
              end();
              continue;
            }
            rt.push(f);
          }
        } catch {
          if (!interrupted && !stopping && !idle && !auth) throw new Error("SDK turn failed");
        } finally {
          cancel?.();
          end();
          abort.abort();
          for (const answer of answers.values()) answer(deny);
          current?.close();
          current = undefined;
          try {
            await transport?.close();
          } finally {
            await dir.remove();
          }
          if (!stopping) {
            if (auth) rt.exit("auth_required");
            else if (interrupted) rt.settle();
            else if (idle) {
              rt.push(ClaudeFrameSchema.parse(idle));
              for (const row of notices) {
                const f = ClaudeFrameSchema.parse(row);
                if (f.type === "system" || f.type === "rate_limit_event") rt.push(f);
              }
            } else rt.exit("crashed");
          }
        }
      }
      async function boot() {
        const problem = specProblem(spec, caps, o.settings) ?? ownProblem(spec);
        if (problem) {
          rt.exit("spec_rejected", problem);
          return;
        }
        try {
          inprocTools(spec);
        } catch {
          rt.exit("spec_rejected", unusableTools);
          return;
        }
        try {
          if (o.credential.kind !== "api_key") throw new Error();
          key = await o.credential.read();
          if (!key || /\s|\0|sk-ant-oat|oauth|^Bearer|^eyJ/iu.test(key)) throw new Error();
        } catch {
          if (!stopping) rt.exit("auth_required");
          return;
        }
        if (stopping) return;
        try {
          bin = bundled();
        } catch {
          rt.exit("engine_mismatch");
          return;
        }
        if (resume && !(await files.read(resume, spec.cwd))?.length) {
          if (!stopping) rt.exit("spec_rejected", unknownSession);
          return;
        }
        if (!stopping)
          rt.ready(resume ?? spec.handle ?? randomUUID(), {
            mode: rt.settings.mode ?? "default",
            modeRefused: spec !== asked,
          });
      }
      void Promise.resolve()
        .then(async () => {
          if (!stopping) await boot();
        })
        .catch(() => {
          if (!stopping)
            rt.exit("spec_rejected", "The saved session of this chat could not be read");
        });
      return {
        dispatch: (c) => (stopping ? { status: "refused", reason: "not_running" } : rt.dispatch(c)),
        async stop() {
          stopping = true;
          controller?.abort();
          current?.close();
          await draining;
          key = "";
          rt.exit("stopped");
        },
      };
    },
  };
}
