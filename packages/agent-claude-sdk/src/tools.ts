import { createSdkMcpServer, type Options, tool } from "@anthropic-ai/claude-agent-sdk";
import { callIdIn, inprocTools, invokeTool, remoteServers } from "@keel-kit/agent-claude-wire";
import type { StartSpec, TurnInput } from "@keel-kit/agent-contract";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export function servers(
  spec: StartSpec,
  turn: TurnInput,
  signal: AbortSignal,
  turnId: string,
): NonNullable<Options["mcpServers"]> {
  const result: NonNullable<Options["mcpServers"]> = remoteServers(spec, turn.tools);
  for (const [name, entries] of inprocTools(spec, turn.tools)) {
    const tools = entries.map(({ tool: t, input }) => {
      return tool(t.name, t.description, input.shape, async (args, extra) => {
        const call = z.object({ signal: z.instanceof(AbortSignal) }).safeParse(extra);
        const meta = z.object({ _meta: z.unknown() }).safeParse(extra);
        const combined = call.success ? AbortSignal.any([signal, call.data.signal]) : signal;
        try {
          combined.throwIfAborted();
          const answer = await invokeTool(t, input, args, {
            signal: combined,
            turnId,
            ...callIdIn(meta.data?._meta),
            ...(turn.context ? { context: turn.context } : {}),
          });
          return CallToolResultSchema.parse(answer);
        } catch {
          return { content: [{ type: "text", text: "Tool failed" }], isError: true };
        }
      });
    });
    if (tools.length) result[name] = createSdkMcpServer({ name, tools });
  }
  return result;
}
