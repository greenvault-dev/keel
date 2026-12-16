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
export function toolOf(name: string, input: JsonObject): ToolCall {
  const server = string(input["server"]);
  return {
    name,
    family: CODEX_TOOLS.find((t) => t.name === name)?.family ?? "other",
    input,
    ...(server ? { server } : {}),
  };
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
