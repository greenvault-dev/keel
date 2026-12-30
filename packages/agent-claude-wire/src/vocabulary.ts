import {
  type AgentRequest,
  AgentRequestSchema,
  type AnswerDecision,
  type Decision,
  joinAnswer,
  type Part,
  QuestionOptionSchema,
  type Risk,
  TOOL_FAMILIES,
  type ToolCall,
  type ToolFamily,
  type ToolRef,
} from "@keel-kit/agent-contract";
import { type MessageContentBlock, messageContent } from "@keel-kit/agent-contract/messages";
import type { Json, JsonObject } from "@keel-kit/base";
import { z } from "zod";
import type { ClaudeControlMap } from "./generated.ts";

export type ClaudeFrame = JsonObject & { type: string };
export type ControlRequestFrame = ClaudeFrame & {
  type: "control_request";
  request_id: string;
  request: JsonObject & { subtype: string };
};
const object = z.record(z.string(), z.json());
const known: Record<string, z.ZodType> = {
  system: z.object({ subtype: z.string() }),
  stream_event: z.object({ event: z.object({ type: z.string() }) }),
  assistant: z.object({ message: z.object({ id: z.string(), content: z.array(object) }) }),
  user: z.object({ message: z.object({ content: z.union([z.string(), z.array(object)]) }) }),
  result: z.object({ subtype: z.string() }),
  control_request: z.object({
    request_id: z.string().min(1),
    request: z.object({ subtype: z.string() }),
  }),
  control_response: z.object({
    response: z.object({ request_id: z.string(), subtype: z.string() }),
  }),
};
export const ClaudeFrameSchema: z.ZodType<ClaudeFrame> = z.custom<ClaudeFrame>((value) => {
  const frame = object.safeParse(value).data;
  const type = frame?.["type"];
  return (
    typeof type === "string" &&
    type.length > 0 &&
    (!Object.hasOwn(known, type) || known[type]?.safeParse(value).success === true)
  );
});
export function record(value: Json | undefined): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
export function string(value: Json | undefined): string | undefined {
  return typeof value === "string" && value.length ? value : undefined;
}

const families: Record<ToolFamily, string[]> = {
  shell: ["Bash", "PowerShell", "KillShell"],
  read: ["Read", "NotebookRead", "LSP"],
  write: ["Write", "Edit", "MultiEdit", "NotebookEdit"],
  search: ["Grep", "Glob", "ToolSearch"],
  web: ["WebFetch", "WebSearch"],
  agent: ["Agent", "Task", "TaskOutput", "TaskStop", "SendMessage"],
  mcp: ["ListMcpResourcesTool", "ReadMcpResourceTool", "ReadMcpResourceDirTool"],
  other: [
    "AskUserQuestion",
    "EnterPlanMode",
    "ExitPlanMode",
    "TodoWrite",
    "Skill",
    "TaskCreate",
    "TaskGet",
    "TaskList",
    "TaskUpdate",
    "EnterWorktree",
    "ExitWorktree",
    "CronCreate",
    "CronDelete",
    "CronList",
    "Monitor",
    "ScheduleWakeup",
    "Workflow",
    "ReportFindings",
    "ListAgents",
  ],
};
export const CLAUDE_TOOLS: readonly ToolRef[] = TOOL_FAMILIES.flatMap((family) =>
  families[family].map((name) => ({ name, family })),
);
export function toolCall(name: string, input: Json): ToolCall {
  const server = /^mcp__(.+?)__/.exec(name)?.[1];
  return server
    ? { name, input, server, family: "mcp" }
    : { name, input, family: CLAUDE_TOOLS.find((t) => t.name === name)?.family ?? "other" };
}

export const KNOWN_REASON_TYPES: Readonly<Record<string, Risk>> = {
  permissionPromptTool: "decision",
  other: "ordinary",
  mode: "ordinary",
  classifier: "ordinary",
  asyncAgent: "ordinary",
  subcommandResults: "ordinary",
  safetyCheck: "guarded",
  rule: "guarded",
  hook: "guarded",
  sandboxOverride: "guarded",
  workingDir: "guarded",
};
/**
 * A safety check that only a person may approve. The SDK drops the flag that says so. The engine also
 * withholds the standing permission for every such check, and that field reaches the callback.
 */
function strictCheck(r: JsonObject): boolean {
  const approvable = r["classifier_approvable"];
  if (approvable !== undefined) return approvable === false;
  const type = r["decision_reason_type"];
  return (
    r["suppress_always_allow_rule"] === true &&
    (type === "safetyCheck" || type === "subcommandResults")
  );
}
/** The tool that asks the person to approve a plan and to leave plan mode. */
export const PLAN_EXIT = "ExitPlanMode";
/** Rates the body of a can_use_tool request. */
export function classifyRisk(r: JsonObject): Risk {
  const rule = r["matched_ask_rule"];
  if (
    r["tool_name"] === PLAN_EXIT ||
    r["requires_user_interaction"] === true ||
    // Only the adapters write ask rules into the settings of the launch, so no person wants to be asked.
    (rule !== undefined && record(rule)["source"] !== "flagSettings") ||
    r["decision_reason_code"] === "org_ask_ceiling" ||
    strictCheck(r)
  )
    return "decision";
  const type = r["decision_reason_type"];
  // Without any reason the engine merely asks, as it does for every tool in its default mode.
  if (type === undefined) return string(r["decision_reason"]) ? "decision" : "ordinary";
  const risk =
    typeof type === "string" && Object.hasOwn(KNOWN_REASON_TYPES, type)
      ? (KNOWN_REASON_TYPES[type] ?? "decision")
      : "decision";
  // The flag is present only when a safety check is involved.
  return risk === "ordinary" && r["classifier_approvable"] !== undefined ? "guarded" : risk;
}
export const POLICY_BYPASSING_SETTINGS: readonly string[][] = [
  ["permissions", "denyInsteadOfPrompting"],
  ["permissions", "allow"],
  ["permissions", "defaultMode"],
  ["allowDangerouslySkipPermissions"],
  ["bypassPermissions"],
  ["env"],
  ["apiKeyHelper"],
  ["hooks"],
  ["forceLoginMethod"],
  ["credentialsHelper"],
  ["enabledPlugins"],
  ["allowedTools"],
  ["dangerouslySkipPermissions"],
  ["skipDangerousModePermissionPrompt"],
];
function visit(value: Json | undefined, path: string[]): string[] | undefined {
  if (!value || typeof value !== "object") return undefined;
  for (const [key, child] of Object.entries(value)) {
    const next = [...path, key];
    if (
      POLICY_BYPASSING_SETTINGS.some((pattern) =>
        pattern.every((part, i) => part === next[next.length - pattern.length + i]),
      )
    )
      return next;
    const found = visit(child, next);
    if (found) return found;
  }
  return undefined;
}
export function findPolicyBypass(settings: Json | undefined): string[] | undefined {
  return visit(settings, []);
}
const questions = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().min(1),
        header: z.string().optional(),
        multiSelect: z.boolean().default(false),
        options: z.array(QuestionOptionSchema).default([]),
      }),
    )
    .min(1),
});
function grants(request: JsonObject): JsonObject[] {
  if (
    request["suppress_always_allow_rule"] === true ||
    request["requires_user_interaction"] === true ||
    request["matched_ask_rule"] !== undefined
  )
    return [];
  const suggestions = request["permission_suggestions"];
  return Array.isArray(suggestions)
    ? suggestions
        .map(record)
        .filter(
          (s) =>
            s["type"] === "addRules" &&
            s["behavior"] === "allow" &&
            Array.isArray(s["rules"]) &&
            s["rules"].length > 0,
        )
        .map((s) => ({ ...s, destination: "session" }))
    : [];
}
export function requestFromCanUseTool(f: ControlRequestFrame): AgentRequest {
  const r = f.request;
  const name = string(r["tool_name"]);
  if (!name || r.subtype !== "can_use_tool")
    throw new TypeError("expected can_use_tool with tool_name");
  const input = r["input"] ?? {};
  const base = {
    requestKey: f.request_id,
    tool: toolCall(name, input),
    ...(r["agent_id"] ? { subagent: true as const } : {}),
    native: f,
  };
  if (name === "AskUserQuestion") {
    const parsed = AgentRequestSchema.parse({
      ...base,
      kind: "question",
      risk: "decision",
      offered: ["cancel"],
      questions: questions.parse(input).questions.map(({ question, ...q }, i) => ({
        ...q,
        prompt: question,
        id: String(i),
        allowOther: true,
      })),
    });
    return { ...parsed, ...base };
  }
  return {
    ...base,
    kind: "permission",
    risk: classifyRisk(r),
    // The person approves a plan on the request itself. Other such requests need the engine's own surface.
    offered:
      r["requires_user_interaction"] === true && name !== PLAN_EXIT
        ? ["cancel"]
        : grants(r).length
          ? ["allow_once", "allow_session", "deny", "cancel"]
          : ["allow_once", "deny", "cancel"],
  };
}
export function askUserQuestionAnswer(input: Json, answers: AnswerDecision["answers"]): Json {
  const pairs = questions.parse(input).questions.map(({ question }, i) => {
    const a = answers[String(i)];
    if (!a) throw new TypeError("missing answer");
    return [question, joinAnswer(a.selected, a.other)] as const;
  });
  if (new Set(pairs.map(([key]) => key)).size !== pairs.length)
    throw new TypeError("duplicate question text on the wire");
  return { ...record(input), answers: Object.fromEntries(pairs) };
}
export function controlRequest<S extends keyof ClaudeControlMap>(
  requestId: string,
  subtype: S,
  payload: ClaudeControlMap[S]["req"],
): Json {
  return controlEnvelope(requestId, subtype, payload);
}
export function controlEnvelope(requestId: string, subtype: string, payload: Json): Json {
  return {
    type: "control_request",
    request_id: requestId,
    request: { ...record(payload), subtype },
  };
}
/** With `mode` an allowed call takes the session into that mode before any later tool runs. */
export function permissionResponse(
  requestId: string,
  d: Decision,
  originalInput: Json,
  request?: JsonObject,
  mode?: string,
): Json {
  let response: JsonObject;
  if (d.kind === "deny" || d.kind === "cancel")
    response = { behavior: "deny", message: d.kind === "deny" ? d.message : "Cancelled" };
  else if (d.kind === "submit") response = { action: "accept", content: d.content };
  else {
    const updatedInput =
      d.kind === "answer"
        ? askUserQuestionAnswer(originalInput, d.answers)
        : d.updatedInput === undefined
          ? originalInput
          : d.updatedInput;
    response = { behavior: "allow", updatedInput };
    if (d.kind === "allow" && d.scope === "session") {
      const updates = grants(request ?? {});
      if (!updates.length) throw new TypeError("session grant requires permission suggestions");
      response["updatedPermissions"] = updates;
      response["decisionClassification"] = "user_permanent";
    }
    if (mode)
      response["updatedPermissions"] = [
        ...(Array.isArray(response["updatedPermissions"]) ? response["updatedPermissions"] : []),
        { type: "setMode", mode, destination: "session" },
      ];
  }
  const id = string(request?.["tool_use_id"]);
  if (id) response["toolUseID"] = id;
  return {
    type: "control_response",
    response: { subtype: "success", request_id: requestId, response },
  };
}
export function userMessage(content: readonly Part[]): {
  type: "user";
  message: {
    role: "user";
    content: MessageContentBlock[];
  };
  parent_tool_use_id: null;
} {
  return {
    type: "user",
    message: {
      role: "user",
      content: messageContent(content),
    },
    parent_tool_use_id: null,
  };
}
export function parseInitializeReply(r: Json): {
  models: string[];
  permissionModes: string[];
  efforts: string[];
  /** The mode the session starts in. */
  mode?: string;
  /** False when the engine lists its models and none of them supports the mode `auto`. */
  autoMode: boolean;
} {
  const outer = record(r);
  const payload = record(record(outer["response"])["response"] ?? outer["response"] ?? r);
  function tokens(value: Json | undefined): string[] {
    return Array.isArray(value)
      ? value.flatMap(
          (v) => string(v) ?? string(record(v)["value"]) ?? string(record(v)["id"]) ?? [],
        )
      : [];
  }
  const models = payload["models"];
  const perModel = Array.isArray(models)
    ? models.flatMap((m) => tokens(record(m)["supportedEffortLevels"]))
    : [];
  const rows = Array.isArray(models) ? models.filter((m) => typeof m === "object") : [];
  const mode = string(payload["current_permission_mode"]);
  return {
    ...(mode ? { mode } : {}),
    autoMode: !rows.length || rows.some((m) => record(m)["supportsAutoMode"] === true),
    models: tokens(models),
    permissionModes: tokens(payload["permissionModes"] ?? payload["permission_modes"]),
    efforts: [...new Set([...tokens(payload["efforts"] ?? payload["effortLevels"]), ...perModel])],
  };
}

/**
 * The id of the model's call, from the `_meta` of the request by which the engine calls an in-process tool. Nothing
 * when the engine does not name it.
 */
export function callIdIn(meta: unknown): { callId?: string } {
  const callId = z.object({ "claudecode/toolUseId": z.string().min(1) }).safeParse(meta).data;
  return callId ? { callId: callId["claudecode/toolUseId"] } : {};
}
