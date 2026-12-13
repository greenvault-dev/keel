// mcpClientFactoryContract: any McpClientFactory against a server that serves MCP_CONFORMANCE_TOOLS.
import type { Json } from "@keel-kit/base";
import { type Contract, defineContract } from "@keel-kit/contract-kit";
import type { Result } from "@keel-kit/result";
import type { InprocTool } from "../backend.ts";
import {
  McpCallResultSchema,
  type McpClientFactory,
  type McpConnection,
  type McpFailure,
  McpFailures,
  type McpRemoteServerSpec,
  McpToolInfoSchema,
} from "../messages.ts";
import { check, settles, show } from "./support.ts";

/** The input the echo tool answers with `[{ type: "text", text }]`. */
export interface EchoInput {
  text: string;
}

/**
 * The tools a conformance server serves, as InprocTools, so the test of a factory can serve exactly these
 * from whatever MCP server it connects to: `echo` answers its `text` as one text content block, `fail`
 * answers with isError, and `wait` answers only once its call is aborted.
 */
export const MCP_CONFORMANCE_TOOLS: readonly InprocTool[] = [
  {
    name: "echo",
    description: "Answers its text.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    run: (input) => {
      const text =
        typeof input === "object" && input !== null && !Array.isArray(input)
          ? input["text"]
          : undefined;
      return Promise.resolve({
        content: [{ type: "text", text: typeof text === "string" ? text : "" }],
      });
    },
  },
  {
    name: "fail",
    description: "Always reports a failed call.",
    inputSchema: { type: "object", properties: {} },
    run: () =>
      Promise.resolve({ content: [{ type: "text", text: "conformance failure" }], isError: true }),
  },
  {
    name: "wait",
    description: "Answers only when the call is aborted.",
    inputSchema: { type: "object", properties: {} },
    run: (_input, ctx) =>
      new Promise((resolve) => {
        const done = (): void =>
          resolve({ content: [{ type: "text", text: "aborted" }], isError: true });
        if (ctx.signal.aborted) done();
        else ctx.signal.addEventListener("abort", done, { once: true });
      }),
  },
];

/** A factory, a server that serves MCP_CONFORMANCE_TOOLS, and a server spec whose connect must fail. */
export interface McpClientFactorySubject {
  readonly factory: McpClientFactory;
  readonly server: { readonly name: string; readonly spec: McpRemoteServerSpec };
  readonly unreachable: { readonly name: string; readonly spec: McpRemoteServerSpec };
}

const live = (): AbortSignal => new AbortController().signal;

function failureOf<T>(r: Result<T, McpFailure>, label: string): McpFailure {
  check(!r.ok, `${label}: expected a failure, got ${show(r.ok ? r.value : undefined)}`);
  check(
    McpFailures.is(r.error),
    `${label}: the failure is not an McpFailures kind: ${show(r.error)}`,
  );
  return r.error;
}

async function open(s: McpClientFactorySubject): Promise<McpConnection> {
  const r = await settles("connect", () => s.factory.connect(s.server.name, s.server.spec, live()));
  check(r.ok, `connect to the conformance server failed: ${show(r.ok ? undefined : r.error)}`);
  return r.value;
}

const echoContent = (text: string): Json => [{ type: "text", text }];

export const mcpClientFactoryContract: Contract<McpClientFactorySubject> = defineContract(
  "mcp-client-factory",
  [
    {
      name: "list round trip",
      run: async (s, ctx) => {
        const c = await open(s);
        ctx.onCleanup(() => c.close());
        const r = await settles("listTools", () => c.listTools(live()));
        check(r.ok, `listTools failed: ${show(r.ok ? undefined : r.error)}`);
        for (const t of r.value)
          check(McpToolInfoSchema.safeParse(t).success, `a listed tool is malformed: ${show(t)}`);
        const names = r.value.map((t) => t.name);
        for (const want of MCP_CONFORMANCE_TOOLS.map((t) => t.name))
          check(names.includes(want), `listTools lacks ${want}: ${show(names)}`);
      },
    },
    {
      name: "call round trip",
      run: async (s, ctx) => {
        const c = await open(s);
        ctx.onCleanup(() => c.close());
        const input: EchoInput = { text: "conformance echo" };
        const r = await settles("callTool", () => c.callTool("echo", { ...input }, live()));
        check(r.ok, `echo failed: ${show(r.ok ? undefined : r.error)}`);
        check(McpCallResultSchema.safeParse(r.value).success, `malformed result ${show(r.value)}`);
        check(!r.value.isError, "echo reported isError");
        ctx.equal(r.value.content, echoContent(input.text), "echo content");
      },
    },
    {
      name: "isError passes through",
      run: async (s, ctx) => {
        const c = await open(s);
        ctx.onCleanup(() => c.close());
        const r = await settles("callTool", () => c.callTool("fail", {}, live()));
        check(
          r.ok,
          `a tool's isError answer must be a value, not a failure: ${show(r.ok ? undefined : r.error)}`,
        );
        check(r.value.isError, "the fail tool's isError was lost");
        ctx.equal(r.value.content, echoContent("conformance failure"), "fail content");
      },
    },
    {
      name: "unknown tool",
      run: async (s, ctx) => {
        const c = await open(s);
        ctx.onCleanup(() => c.close());
        const r = await settles("callTool", () =>
          c.callTool("conformance-no-such-tool", {}, live()),
        );
        if (r.ok) check(r.value.isError, "an unknown tool answered as a successful call");
        else
          check(
            failureOf(r, "unknown tool").kind === "protocol",
            `unknown tool gave ${r.error.kind}`,
          );
      },
    },
    {
      name: "abort on signal",
      run: async (s, ctx) => {
        const c = await open(s);
        ctx.onCleanup(() => c.close());
        const ac = new AbortController();
        const pending = settles("callTool", () => c.callTool("wait", {}, ac.signal));
        ac.abort();
        const r = await pending;
        check(failureOf(r, "aborted call").kind === "aborted", "an aborted call must fail aborted");
        const before = new AbortController();
        before.abort();
        const r2 = await settles("callTool", () =>
          c.callTool("echo", { text: "x" }, before.signal),
        );
        check(
          failureOf(r2, "call with an aborted signal").kind === "aborted",
          "an aborted signal must fail aborted",
        );
        const r3 = await settles("connect", () =>
          s.factory.connect(s.server.name, s.server.spec, before.signal),
        );
        check(
          failureOf(r3, "connect with an aborted signal").kind === "aborted",
          "a connect with an aborted signal must fail aborted",
        );
      },
    },
    {
      name: "close settles every call in flight",
      run: async (s) => {
        const c = await open(s);
        let settled: Result<unknown, McpFailure> | undefined;
        const pending = settles("callTool", () => c.callTool("wait", {}, live())).then((r) => {
          settled = r;
          return r;
        });
        await settles("close", () => c.close());
        // One macrotask for the call's own continuations; no wait on the clock.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        check(settled !== undefined, "a call in flight was still pending after close resolved");
        const f = failureOf(await pending, "a call in flight at close");
        check(
          f.kind === "closed" || f.kind === "aborted",
          `a call in flight at close must fail closed or aborted, got ${f.kind}`,
        );
      },
    },
    {
      name: "close is idempotent",
      run: async (s) => {
        const c = await open(s);
        await settles("close", () => c.close());
        await settles("second close", () => c.close());
        const r = await settles("callTool after close", () =>
          c.callTool("echo", { text: "x" }, live()),
        );
        check(
          failureOf(r, "call after close").kind === "closed",
          "a call after close must fail closed",
        );
        const l = await settles("listTools after close", () => c.listTools(live()));
        check(
          failureOf(l, "list after close").kind === "closed",
          "a list after close must fail closed",
        );
      },
    },
    {
      name: "connect failure is a value",
      run: async (s) => {
        const r = await settles("connect", () =>
          s.factory.connect(s.unreachable.name, s.unreachable.spec, live()),
        );
        const f = failureOf(r, "connect to an unreachable server");
        check(
          f.kind === "connect_failed" || f.kind === "timeout" || f.kind === "protocol",
          `connect to an unreachable server gave ${f.kind}`,
        );
      },
    },
  ],
);
