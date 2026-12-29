import type { Question, ToolCall, ToolRef } from "@keel-kit/agent-contract";
import type { Json, JsonObject } from "@keel-kit/base";
import { z } from "zod";
export interface CodexNotification {
  method: string;
  params: JsonObject;
}
const id = z.union([z.string(), z.number()]);
const data = z.record(z.string(), z.json());
export const NotificationSchema: z.ZodType<CodexNotification> = z.object({
  method: z.string().min(1),
  params: data,
});
export const RequestSchema: z.ZodType<CodexNotification & { id: string | number }> = z.object({
  method: z.string().min(1),
  params: data,
  id,
});
export const ResponseSchema: z.ZodType<
  { id: string | number; result: Json } | { id: string | number; error: { message: string } }
> = z.union([
  z.object({ id, result: z.json() }),
  z.object({ id, error: z.object({ message: z.string() }) }),
]);
export const ItemSchema: z.ZodType<JsonObject & { id: string; type: string }> = z
  .object({ id: z.string().min(1), type: z.string().min(1) })
  .catchall(z.json());
export const TurnSchema: z.ZodType<{ id: string; status: string }> = z.object({
  id: z.string().min(1),
  status: z.string(),
});
/** The engine's question whether a tool of a connected server may run. The pinned schema leaves `_meta` open. */
export interface McpApproval {
  serverName: string;
  _meta: {
    codex_approval_kind: "mcp_tool_call";
    tool_name: string;
    tool_params: Json;
  };
}
export const McpApprovalSchema: z.ZodType<McpApproval> = z.object({
  serverName: z.string().min(1),
  _meta: z.object({
    codex_approval_kind: z.literal("mcp_tool_call"),
    tool_name: z.string().min(1),
    tool_params: z.json().default({}),
  }),
});
export const CODEX_TOOLS: readonly ToolRef[] = [
  { name: "commandExecution", family: "shell" },
  { name: "fileChange", family: "write" },
  { name: "mcpToolCall", family: "mcp" },
  { name: "webSearch", family: "web" },
];
export function record(v: unknown): JsonObject {
  return data.safeParse(v).data ?? {};
}
export function string(v: unknown): string {
  return typeof v === "string" ? v : "";
}
/** What the engine keeps about an item for itself, and what came out of it. None of it is input. */
const BOOKKEEPING: ReadonlySet<string> = new Set([
  "id",
  "itemId",
  "threadId",
  "turnId",
  "type",
  "status",
  "source",
  "processId",
  "pluginId",
  "startedAtMs",
  "durationMs",
  "commandActions",
  "aggregatedOutput",
  "exitCode",
  "result",
  "results",
  "error",
  "availableDecisions",
]);
/** What the tool was given, without the engine's own fields. One changed file reads as that file. */
function inputOf(v: JsonObject): JsonObject {
  const input = Object.fromEntries(
    Object.entries(v).filter(([key, value]) => value !== null && !BOOKKEEPING.has(key)),
  );
  const { changes, ...rest } = input;
  if (!Array.isArray(changes) || changes.length !== 1) return input;
  return { ...record(changes[0]), ...rest };
}
/** The call of an item. A connected server's tool goes by its own name and arguments, beside its server. */
export function toolOf(type: string, v: JsonObject): ToolCall {
  const family = CODEX_TOOLS.find((t) => t.name === type)?.family ?? "other";
  const server = string(v["server"]),
    tool = string(v["tool"]);
  return family === "mcp" && server && tool
    ? { name: tool, family, input: v["arguments"] ?? {}, server }
    : { name: type, family, input: inputOf(v) };
}
export function asyncAnswerKey(itemId: string, index: number): string {
  return itemId + ":" + index;
}
export function questions(itemId: string, value: Json | undefined): Question[] {
  if (!Array.isArray(value)) return [];
  return value.map((v, i) => {
    const q = record(v),
      options = q["options"];
    return {
      id: string(q["id"]) || asyncAnswerKey(itemId, i),
      prompt: string(q["question"]) || string(q["title"]),
      header: string(q["header"]),
      multiSelect: false,
      allowOther: q["isOther"] === true || !Array.isArray(options) || !options.length,
      options: Array.isArray(options)
        ? options.map((x) => ({ label: string(x) || string(record(x)["label"]) }))
        : [],
    };
  });
}
