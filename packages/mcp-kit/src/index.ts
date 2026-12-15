import type {
  McpClientFactory,
  McpConnection,
  McpFailure,
  McpRemoteServerSpec,
  McpToolInfo,
} from "@keel-kit/agent-contract/messages";
import {
  McpCallResultSchema,
  McpFailures,
  McpToolInfoSchema,
} from "@keel-kit/agent-contract/messages";
import type { Clock, FetchLike } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CancelledNotificationSchema,
  ErrorCode,
  isJSONRPCRequest,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";

export { type ServerOptions, serveInprocTools } from "./server.ts";

type Connector<K extends McpRemoteServerSpec["transport"]> = (
  spec: Extract<McpRemoteServerSpec, { transport: K }>,
  clock: Clock,
) => Transport;
export type HttpConnector = Connector<"http">;
export type StdioConnector = Connector<"stdio">;
export function httpConnector(o: { fetch: FetchLike }): HttpConnector {
  return (spec) => {
    const calls = new Map<string | number, AbortController>();
    return new StreamableHTTPClientTransport(new URL(spec.url), {
      // Stateless servers handle cancellation notifications in a different request.
      // Abort the original POST too, so its request signal reaches the running tool.
      async fetch(url, init) {
        if (typeof init?.body !== "string") return o.fetch(url, init);
        const message: unknown = JSON.parse(init.body);
        if (!isJSONRPCRequest(message)) {
          const id = CancelledNotificationSchema.safeParse(message).data?.params.requestId;
          if (id !== undefined) calls.get(id)?.abort();
          return o.fetch(url, init);
        }
        const controller = new AbortController();
        calls.set(message.id, controller);
        const signal = init.signal
          ? AbortSignal.any([controller.signal, init.signal])
          : controller.signal;
        try {
          return await o.fetch(url, { ...init, signal });
        } finally {
          calls.delete(message.id);
        }
      },
      requestInit: { headers: { ...spec.headers } },
    });
  };
}
const requestTimeout: number = ErrorCode.RequestTimeout;
function failure(
  signal: AbortSignal,
  closed: boolean,
  connecting: boolean,
  cause: unknown,
): McpFailure {
  const kind = closed
    ? "closed"
    : signal.aborted
      ? "aborted"
      : cause instanceof McpError && cause.code === requestTimeout
        ? "timeout"
        : connecting
          ? "connect_failed"
          : "protocol";
  return McpFailures.make(kind, `MCP ${kind}`, {}, cause);
}
function connection(client: Client, logger?: Logger): McpConnection {
  let closed = false;
  let closing: Promise<void> | undefined;
  const pending = new Set<Promise<unknown>>();
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK exposes a callback property only
  client.onclose = () => {
    closed = true;
  };
  function run<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<Result<T, McpFailure>> {
    if (closed || signal.aborted)
      return Promise.resolve(err(failure(signal, closed, false, undefined)));
    const result = fn().then(
      (value) => ok(value),
      (cause) => err(failure(signal, closed, false, cause)),
    );
    pending.add(result);
    void result.then(() => pending.delete(result));
    return result;
  }
  async function shutdown(): Promise<void> {
    closed = true;
    try {
      await client.close();
    } catch {
      logger?.warn("mcp.close_failed");
    }
    await Promise.all(pending);
  }
  return {
    close() {
      closing ??= shutdown();
      return closing;
    },
    listTools(signal) {
      return run(signal, async () => {
        const tools: McpToolInfo[] = [];
        const seen = new Set<string>();
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor === undefined ? {} : { cursor }, { signal });
          for (const tool of page.tools) tools.push(McpToolInfoSchema.parse(tool));
          cursor = page.nextCursor;
          if (cursor !== undefined) {
            if (seen.has(cursor)) throw new Error("repeated tool cursor");
            seen.add(cursor);
          }
        } while (cursor !== undefined);
        return tools;
      });
    },
    callTool(name, input, signal) {
      return run(signal, async () => {
        if (!input || typeof input !== "object" || Array.isArray(input))
          throw new Error("tool arguments must be an object");
        const answer = await client.callTool({ name, arguments: input }, undefined, { signal });
        return McpCallResultSchema.parse({
          content: answer.content,
          isError: answer.isError ?? false,
        });
      });
    },
  };
}
export function createMcpClientFactory(o: {
  connectors: { http?: HttpConnector; stdio?: StdioConnector };
  clock: Clock;
  logger?: Logger;
}): McpClientFactory {
  return {
    async connect(name, spec, signal) {
      if (signal.aborted) return err(failure(signal, false, true, undefined));
      const client = new Client({ name, version: "1" });
      try {
        const transport =
          spec.transport === "http"
            ? o.connectors.http?.(spec, o.clock)
            : o.connectors.stdio?.(spec, o.clock);
        if (!transport) throw new Error("MCP connector missing");
        await client.connect(transport, { signal });
        signal.throwIfAborted();
        return ok(connection(client, o.logger));
      } catch (cause) {
        await client.close().catch(() => o.logger?.warn("mcp.close_failed"));
        return err(failure(signal, false, true, cause));
      }
    },
  };
}
