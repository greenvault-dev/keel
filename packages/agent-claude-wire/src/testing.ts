// Synthetic protocol examples shared by both adapters. No engine recordings here.
import type { StartSpec } from "@keel-kit/agent-contract";
import type { ConformanceRole } from "@keel-kit/agent-contract/testing";
import type { Json } from "@keel-kit/base";
import type { ClaudeFrame } from "./index.ts";
export const fixtureHandle = "10000000-0000-4000-8000-000000000001";
export function fixtureSpec(role: ConformanceRole): StartSpec {
  const spec: StartSpec = {
    cwd: "/sandbox",
    env: { only: {} },
    tools: "inherit",
    settingSources: "inherit",
    plugins: "inherit",
    mcp: "inherit",
    writeFence: "none",
  };
  if (role === "resume" || role === "fork") {
    spec.resume = fixtureHandle;
    if (role === "fork") spec.fork = true;
  }
  if (role === "mint_handle" || role === "history") spec.handle = fixtureHandle;
  return spec;
}
export function example(
  role: ConformanceRole,
  index = 1,
): {
  assistant: ClaudeFrame;
  name: string;
  input: Record<string, Json>;
  ask: boolean;
  result: ClaudeFrame;
  notice: ClaudeFrame;
  /** The `_meta` with which the engine calls an in-process tool. */
  callMeta: Record<string, Json>;
  toolResult(content: Json): ClaudeFrame;
} {
  const question = role === "question" || role === "answer_validation";
  const ask = question || role.startsWith("permission_");
  const name = question
    ? "AskUserQuestion"
    : role === "inproc_tool" || role === "per_turn_input"
      ? "mcp__conformance__echo"
      : "Read";
  const input: Record<string, Json> = question
    ? { questions: [{ question: "Pick one", options: [{ label: "One" }, { label: "Two" }] }] }
    : { text: "test" };
  const id = "example-" + String(index);
  const block: Json =
    ask || role === "tool_auto" || name.startsWith("mcp__")
      ? { type: "tool_use", name, id, input }
      : { type: "text", text: "reply" };
  return {
    assistant: { type: "assistant", message: { id, content: [block] } },
    name,
    input,
    ask,
    result: { type: "result", subtype: "success" },
    notice: { type: "system", subtype: "session_writes_lost" },
    callMeta: { "claudecode/toolUseId": id },
    toolResult(content) {
      return {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: id, content }] },
      };
    },
  };
}
export const exampleHistory: ClaudeFrame[] = [
  { type: "user", uuid: "original", message: { content: "ping" } },
  example("plain_turn").assistant,
];
