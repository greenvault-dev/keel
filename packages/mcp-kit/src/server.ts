import { type InprocTool, toolContent } from "@keel-kit/agent-contract";
import type { Json } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { invariant } from "@keel-kit/result";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

export interface ServerOptions {
  name: string;
  version: string;
  logger?: Logger;
}
export function prepare(
  tools: readonly InprocTool[],
  o: ServerOptions,
): (context?: Record<string, Json>, signal?: AbortSignal) => Server {
  const ajv = new AjvJsonSchemaValidator();
  const entries = tools.map((tool) => {
    const schema = tool.inputSchema;
    invariant(
      schema !== null &&
        typeof schema === "object" &&
        !Array.isArray(schema) &&
        schema["type"] === "object",
      "expected an MCP object schema",
    );
    return { tool, validate: ajv.getValidator<Json>(schema) };
  });
  invariant(new Set(tools.map((t) => t.name)).size === tools.length, "duplicate MCP tool");
  return (context, signal) => {
    const server = new Server(
      { name: o.name, version: o.version },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map(({ name, description, inputSchema, family, askFirst }) => ({
        name,
        description,
        inputSchema,
        // An engine that heeds the hint runs the tool without a question, which askFirst rules out.
        ...((family === "read" || family === "search") && !askFirst
          ? { annotations: { readOnlyHint: true } }
          : {}),
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const entry = entries.find((e) => e.tool.name === req.params.name);
      if (!entry) throw new McpError(ErrorCode.InvalidParams, "unknown tool");
      const input = entry.validate(req.params.arguments ?? {});
      if (!input.valid) throw new McpError(ErrorCode.InvalidParams, "invalid tool arguments");
      const callSignal = signal ? AbortSignal.any([signal, extra.signal]) : extra.signal;
      try {
        const result = await entry.tool.run(input.data, {
          signal: callSignal,
          ...(context ? { context } : {}),
        });
        return { ...result, content: toolContent(result.content) };
      } catch {
        o.logger?.warn("mcp.tool_failed", { tool: entry.tool.name });
        return { isError: true, content: [{ type: "text", text: "Tool call failed" }] };
      }
    });
    return server;
  };
}
export function serveInprocTools(
  tools: readonly InprocTool[],
  o: ServerOptions & { context?(req: Request): Record<string, Json>; bearer?: string },
): (req: Request) => Promise<Response> {
  const make = prepare(tools, o);
  return async (req) => {
    if (
      o.bearer !== undefined &&
      (!o.bearer || req.headers.get("authorization") !== "Bearer " + o.bearer)
    )
      return new Response(null, { status: 401 });
    if (req.method !== "POST")
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    const server = make(o.context?.(req), req.signal);
    try {
      await server.connect(transport);
      return await transport.handleRequest(req);
    } finally {
      await server.close();
    }
  };
}
