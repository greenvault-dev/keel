// agent-contract/testing/mcp-client-factory (neutral): an McpClientFactory over in-memory servers whose tools
// are InprocTools; it passes mcpClientFactoryContract.
import type { Json } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import type { InprocTool } from "../backend.ts";
import {
  type McpCallResult,
  type McpClientFactory,
  type McpConnection,
  type McpFailure,
  McpFailures,
  type McpToolInfo,
} from "../messages.ts";
import { toolContent } from "../tool-content.ts";

/** One in-memory server: its tools, and optionally the failure every connect to it returns. */
export interface FakeMcpServer {
  tools: readonly InprocTool[];
  failConnect?: McpFailure["kind"];
}

/** The factory and the names of the connections it opened, in order. */
export interface FakeMcpClientFactory extends McpClientFactory {
  readonly connects: readonly string[];
}

const aborted = (): Result<never, McpFailure> =>
  err(McpFailures.make("aborted", "the call was aborted"));

/** Settles with `fallback` when `signal` aborts first; never rejects. */
function untilAbort<T>(work: Promise<T>, signal: AbortSignal, fallback: () => T): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback());
  return new Promise<T>((resolve) => {
    const onAbort = (): void => resolve(fallback());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(fallback());
      },
    );
  });
}

const closedErr = (): Result<never, McpFailure> =>
  err(McpFailures.make("closed", "the connection is closed"));

function connection(server: FakeMcpServer): McpConnection {
  let closed = false;
  // close() aborts this, so every call in flight settles `closed` before close resolves.
  const closing = new AbortController();
  return {
    listTools(signal) {
      if (closed) return Promise.resolve(closedErr());
      if (signal.aborted) return Promise.resolve(aborted());
      const tools: McpToolInfo[] = server.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      return Promise.resolve(ok(tools));
    },
    callTool(name, input: Json, signal) {
      if (closed) return Promise.resolve(closedErr());
      if (signal.aborted) return Promise.resolve(aborted());
      const tool = server.tools.find((t) => t.name === name);
      if (tool === undefined)
        return Promise.resolve(err(McpFailures.make("protocol", `unknown tool ${name}`)));
      const both = AbortSignal.any([signal, closing.signal]);
      const run = (async (): Promise<Result<McpCallResult, McpFailure>> => {
        try {
          const r = await tool.run(input, { signal: both });
          return ok({ content: toolContent(r.content), isError: r.isError === true });
        } catch (e) {
          // A tool that throws is reported to the model as a failed call, as an MCP server does.
          return ok({ content: [{ type: "text", text: String(e) }], isError: true });
        }
      })();
      return untilAbort(run, both, () => (closing.signal.aborted ? closedErr() : aborted()));
    },
    close() {
      closed = true;
      closing.abort();
      return Promise.resolve();
    },
  };
}

/**
 * Connects by name to `servers`; an unknown name or a server with `failConnect` returns that failure
 * (`connect_failed` for an unknown name). The spec is not read. An aborted signal returns `aborted`.
 */
export function fakeMcpClientFactory(servers: Record<string, FakeMcpServer>): FakeMcpClientFactory {
  const connects: string[] = [];
  return {
    connects,
    connect(name, _spec, signal) {
      connects.push(name);
      if (signal.aborted) return Promise.resolve(aborted());
      const server = Object.hasOwn(servers, name) ? servers[name] : undefined;
      if (server === undefined)
        return Promise.resolve(err(McpFailures.make("connect_failed", `no server named ${name}`)));
      if (server.failConnect !== undefined)
        return Promise.resolve(
          err(McpFailures.make(server.failConnect, `connecting to ${name} failed`)),
        );
      return Promise.resolve(ok(connection(server)));
    },
  };
}
