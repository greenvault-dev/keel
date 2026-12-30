import { describe, expect, it } from "vitest";
import {
  callsTool,
  type InprocTool,
  InprocToolSchema,
  lostCallResult,
  type ToolCall,
  UNKNOWN_OUTCOME,
} from "../src/index.ts";

const about = { callId: "call-1", signal: new AbortController().signal };
function tool(recover?: InprocTool["recover"]): InprocTool {
  return {
    name: "save",
    description: "Saves.",
    inputSchema: { type: "object" },
    run: () => Promise.reject(new Error("a lost call must never run again")),
    ...(recover === undefined ? {} : { recover }),
  };
}

describe("a call whose result was lost", () => {
  it("keeps recover through the schema", () => {
    const t = tool(() => Promise.resolve(undefined));
    expect(InprocToolSchema.parse(t)).toBe(t);
  });

  it("gives what the tool recorded, looked up by the call's id", async () => {
    const t = tool(({ callId }) => Promise.resolve({ content: `saved by ${callId}` }));
    expect(await lostCallResult(t, about)).toEqual({ content: "saved by call-1" });
  });

  it.each<[string, InprocTool | undefined]>([
    ["is gone", undefined],
    ["cannot look", tool()],
    ["does not know", tool(() => Promise.resolve(undefined))],
    ["fails", tool(() => Promise.reject(new Error("no store")))],
    [
      "throws",
      tool(() => {
        throw new Error("no store");
      }),
    ],
  ])("says that the outcome is unknown when the tool %s", async (_, t) => {
    expect(await lostCallResult(t, about)).toEqual({ content: UNKNOWN_OUTCOME, isError: true });
  });
});

it.each<[string, Partial<ToolCall>, boolean, boolean]>([
  ["plain beside its server", { name: "save", server: "app" }, true, true],
  ["with its server in front", { name: "mcp__app__save", server: "app" }, true, true],
  ["of another server", { name: "mcp__other__save", server: "other" }, true, false],
  ["another tool", { name: "mcp__app__unsave", server: "app" }, false, false],
])("callsTool: %s", (_, call, anyServer, ofApp) => {
  const full: ToolCall = { name: "", family: "mcp", input: {}, ...call };
  expect(callsTool(full, "save")).toBe(anyServer);
  expect(callsTool(full, "save", "app")).toBe(ofApp);
});
