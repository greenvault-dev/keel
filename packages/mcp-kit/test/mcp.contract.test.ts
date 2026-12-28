import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  describeMcpClientFactoryConformance,
  MCP_CONFORMANCE_TOOLS,
} from "@keel-kit/agent-contract/testing";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";
import { type Json, systemClock, systemRandom } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import {
  JSONRPCResultResponseSchema,
  ListToolsResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createMcpClientFactory, httpConnector, serveInprocTools } from "../src/index.ts";
import { exitOnStdinEnd, listenLoopback, stdioConnector } from "../src/node.ts";

const factory = createMcpClientFactory({
  clock: systemClock,
  connectors: {
    http: httpConnector({ fetch }),
    stdio: stdioConnector({ spawner: nodeSpawner, env: {} }),
  },
});
let loop: Awaited<ReturnType<typeof listenLoopback>>;
beforeAll(async () => {
  loop = await listenLoopback(
    serveInprocTools(MCP_CONFORMANCE_TOOLS, { name: "tools", version: "1" }),
    { random: systemRandom },
  );
});
afterAll(async () => {
  await loop?.close();
});
describeMcpClientFactoryConformance(
  () => ({
    factory,
    server: {
      name: "tools",
      spec: {
        transport: "http",
        url: loop.url,
        headers: { Authorization: "Bearer " + loop.bearer },
      },
    },
    unreachable: { name: "missing", spec: { transport: "http", url: loop.url } },
  }),
  vitestApi,
  { label: "http" },
);
describeMcpClientFactoryConformance(
  () => ({
    factory,
    server: {
      name: "tools",
      spec: {
        transport: "stdio",
        command: process.execPath,
        args: ["--conditions=keel-source", fileURLToPath(new URL("./stdio.ts", import.meta.url))],
        env: {},
      },
    },
    unreachable: {
      name: "missing",
      spec: { transport: "stdio", command: "./missing-command", args: [], env: {} },
    },
  }),
  vitestApi,
  { label: "stdio" },
);
it("bounds cleanup after EOF", async () => {
  const stdin = new PassThrough();
  const codes: number[] = [];
  const clock = fakeClock();
  exitOnStdinEnd({
    stdin,
    clock,
    watchdog: false,
    graceMs: 10,
    onClose: () => new Promise(() => {}),
    exit: (n) => codes.push(n),
  });
  stdin.emit("end");
  await clock.advance(9);
  expect(codes).toEqual([]);
  await clock.advance(1);
  expect(codes).toEqual([1]);
});
it("cancels the running HTTP tool without closing the connection", async () => {
  const started = Promise.withResolvers<void>(),
    stopped = Promise.withResolvers<void>();
  const handler = serveInprocTools(
    [
      {
        name: "block",
        description: "Wait",
        inputSchema: { type: "object" },
        async run(_, ctx) {
          started.resolve();
          ctx.signal.addEventListener("abort", () => stopped.resolve(), { once: true });
          await stopped.promise;
          return { content: [] };
        },
      },
    ],
    { name: "test", version: "1" },
  );
  const local = createMcpClientFactory({
    clock: systemClock,
    connectors: { http: httpConnector({ fetch: (url, init) => handler(new Request(url, init)) }) },
  });
  const c = await local.connect(
    "test",
    { transport: "http", url: "https://example.invalid/" },
    new AbortController().signal,
  );
  if (!c.ok) throw new Error(c.error.message);
  try {
    const ac = new AbortController();
    const answer = c.value.callTool("block", {}, ac.signal);
    await started.promise;
    ac.abort();
    expect(await answer).toMatchObject({ ok: false, error: { kind: "aborted" } });
    await stopped.promise;
    expect((await c.value.listTools(new AbortController().signal)).ok).toBe(true);
  } finally {
    await c.value.close();
  }
});
it("marks the tools that only look things up, unless one asks first", async () => {
  const declared = [
    { family: "read" },
    { family: "search" },
    { family: "write" },
    { family: "read", askFirst: true },
  ] as const;
  const tools = declared.map((d, i) => ({
    ...d,
    name: "tool" + i,
    description: d.family,
    inputSchema: { type: "object" },
    run: () => Promise.resolve({ content: [] }),
  }));
  const answer = await serveInprocTools(tools, { name: "test", version: "1" })(
    new Request("https://example.invalid/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
  const { result } = JSONRPCResultResponseSchema.parse(await answer.json());
  const { tools: listed } = ListToolsResultSchema.parse(result);
  expect(listed.map((t) => t.annotations)).toEqual([
    { readOnlyHint: true },
    { readOnlyHint: true },
    undefined,
    undefined,
  ]);
});
const text = (value: string) => [{ type: "text", text: value }];
it("answers with content blocks whatever shape a tool returns", async () => {
  const notes = { annotations: { audience: ["user"], priority: 1 }, _meta: { a: 1 } };
  const blocks = [
    { ...notes, type: "text", text: "" },
    { ...notes, type: "image", data: "aGk=", mimeType: "image/png" },
    { ...notes, type: "audio", data: "aGk=", mimeType: "audio/wav" },
    { ...notes, type: "resource", resource: { uri: "x:1", text: "a" } },
    { ...notes, type: "resource", resource: { uri: "x:1", blob: "aGk=" } },
    { ...notes, type: "resource_link", uri: "x:1", name: "a", size: 1 },
  ];
  const cases: [Json, Json][] = [
    ["Saved", text("Saved")],
    [{ id: 1 }, text('{"id":1}')],
    [blocks, blocks],
  ];
  const handler = serveInprocTools(
    cases.map(([content], i) => ({
      name: "tool" + i,
      description: "",
      inputSchema: { type: "object" },
      run: () => Promise.resolve({ content }),
    })),
    { name: "test", version: "1" },
  );
  const local = createMcpClientFactory({
    clock: systemClock,
    connectors: { http: httpConnector({ fetch: (url, init) => handler(new Request(url, init)) }) },
  });
  const { signal } = new AbortController();
  const c = await local.connect(
    "test",
    { transport: "http", url: "https://example.invalid/" },
    signal,
  );
  if (!c.ok) throw new Error(c.error.message);
  try {
    for (const [i, [, content]] of cases.entries())
      expect(await c.value.callTool("tool" + i, {}, signal)).toEqual({
        ok: true,
        value: { content, isError: false },
      });
  } finally {
    await c.value.close();
  }
});
