import { readFileSync } from "node:fs";
import { ClaudeFrameSchema } from "@keel-kit/agent-claude-wire";
import { example, fixtureHandle, fixtureSpec } from "@keel-kit/agent-claude-wire/testing";
import type { BackendFactory, ConformanceRole } from "@keel-kit/agent-contract/testing";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createClaudeSdkBackend, type QueryFactory } from "./index.ts";
export function createRecordedQuery(fixture: URL): QueryFactory {
  const frames = z.array(ClaudeFrameSchema).parse(JSON.parse(readFileSync(fixture, "utf8")));
  return () => ({
    async interrupt() {},
    close() {},
    async *[Symbol.asyncIterator]() {
      yield* frames;
    },
  });
}
function synthetic(role: ConformanceRole): QueryFactory {
  let index = 0;
  return ({ options }) => {
    const interrupted = Promise.withResolvers<void>();
    const current = ++index;
    return {
      async interrupt() {
        interrupted.resolve();
      },
      close() {
        interrupted.resolve();
      },
      async *[Symbol.asyncIterator]() {
        const server = options?.mcpServers?.["conformance"];
        const x = example(role === "per_turn_input" && !server ? "plain_turn" : role, current);
        yield x.assistant;
        if (x.ask)
          await options?.canUseTool?.(x.name, x.input, {
            requestId: "question",
            toolUseID: "example-1",
            signal: new AbortController().signal,
          });
        if (role === "interrupt_mid_turn" && current === 1) await interrupted.promise;
        if (server?.type === "sdk") {
          const [a, b] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: "fixture", version: "1" });
          try {
            await server.instance.connect(a);
            await client.connect(b);
            const result = await client.callTool({
              name: "echo",
              arguments: { text: "example" },
              _meta: x.callMeta,
            });
            yield x.toolResult(z.json().parse(result.content));
          } finally {
            await client.close();
            await server.instance.close();
          }
        } else if ((x.ask && role !== "permission_interrupt") || role === "tool_auto")
          yield x.toolResult("answer");
        yield x.result;
        yield { type: "system", subtype: "session_state_changed", state: "idle" };
        if (role === "notice_after_turn_end") yield x.notice;
      },
    };
  };
}
export const conformance: BackendFactory = (role) => ({
  spec: fixtureSpec(role),
  clock: fakeClock(),
  backend: createClaudeSdkBackend({
    query: synthetic(role),
    credential: { kind: "api_key", read: async () => (role === "auth_required" ? "" : "fixture") },
    configDirs: {
      sessionsStore: "fixture",
      resolveHome: () => "fixture",
      fresh: async () => ({ path: "fixture", async remove() {} }),
    },
    history: {
      listSessions: async () => [{ sessionId: fixtureHandle, summary: "fixture", lastModified: 0 }],
      getSessionMessages: async () => [
        {
          type: "user",
          message: { content: "ping" },
          uuid: "prompt",
          session_id: fixtureHandle,
          parent_tool_use_id: null,
          parent_agent_id: null,
        },
        {
          type: "assistant",
          message: { id: "reply", content: [{ type: "text", text: "answer" }] },
          uuid: "message",
          session_id: fixtureHandle,
          parent_tool_use_id: null,
          parent_agent_id: null,
        },
      ],
    },
  }),
});
