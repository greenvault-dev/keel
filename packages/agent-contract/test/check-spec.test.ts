import { describe, expect, it } from "vitest";
import {
  type Capabilities,
  CapabilitiesSchema,
  checkSpec,
  type InprocTool,
  ISOLATION,
  type McpServerSpec,
  type StartSpec,
} from "../src/index.ts";

const caps: Capabilities = {
  commands: ["send", "interrupt", "respond"],
  requestKinds: ["permission"],
  midTurnSend: "none",
  liveSettings: false,
  persistentProcess: true,
  mintHandle: false,
  fork: false,
  history: false,
  subagents: false,
  hooks: false,
  compaction: false,
  perTurn: [],
  mcpTransports: ["stdio"],
  isolation: [],
  limits: [],
  settleBoundMs: 5000,
};
const all: Capabilities = {
  ...caps,
  mintHandle: true,
  fork: true,
  mcpTransports: ["stdio", "http", "inproc"],
  isolation: ISOLATION,
  limits: ["maxTurns"],
};

const inherit: StartSpec = {
  cwd: "/work",
  tools: "inherit",
  settingSources: "inherit",
  plugins: "inherit",
  mcp: "inherit",
  writeFence: "none",
  env: "inherit",
};
const tool: InprocTool = {
  name: "lookup",
  description: "Looks a word up",
  inputSchema: { type: "object" },
  run: () => Promise.resolve({ content: "x" }),
};
/** A tool whose run is missing, as a hostile caller could pass one. */
function withoutRun(): InprocTool {
  const t = { ...tool };
  Reflect.deleteProperty(t, "run");
  return t;
}
const restrictive: StartSpec = {
  cwd: "/work",
  handle: "h-1",
  limits: { maxTurns: 3 },
  tools: { only: { allow: [{ family: "read" }], deny: [{ name: "shell" }] } },
  settingSources: [],
  plugins: [],
  mcp: {
    strict: {
      files: { transport: "stdio", command: "srv", args: [], env: {} },
      web: { transport: "http", url: "https://example.com/mcp" },
      app: { transport: "inproc", tools: [tool] },
    },
  },
  systemPromptAppend: "Be brief.",
  writeFence: "cwd",
  env: { only: { LANG: "C" } },
};

describe("checkSpec", () => {
  it("capabilities fixtures are valid", () => {
    expect(CapabilitiesSchema.safeParse(caps).success).toBe(true);
    expect(CapabilitiesSchema.safeParse(all).success).toBe(true);
  });

  it("accepts inherit everywhere on any backend", () => {
    expect(checkSpec(inherit, caps)).toEqual([]);
  });

  it("accepts a fully restrictive spec when every field is proven", () => {
    expect(checkSpec(restrictive, all)).toEqual([]);
  });

  it("reports every problem at once", () => {
    const problems = checkSpec(restrictive, caps);
    for (const field of ISOLATION)
      expect(problems.some((p) => p.startsWith(`${field}:`))).toBe(true);
    expect(problems).toContain("mcp.web: transport http is not supported");
    expect(problems).toContain("mcp.app: transport inproc is not supported");
    expect(problems.some((p) => p.startsWith("limits.maxTurns"))).toBe(true);
    expect(problems.some((p) => p.startsWith("handle:"))).toBe(true);
    expect(problems).toHaveLength(ISOLATION.length + 4);
  });

  it.each<[string, Partial<StartSpec>, Partial<Capabilities>, string]>([
    ["an empty tool allow-list is restrictive", { tools: { only: { allow: [] } } }, {}, "tools:"],
    ["an empty append is restrictive", { systemPromptAppend: "" }, {}, "systemPromptAppend:"],
    ["fork needs the capability", { resume: "h-0", fork: true }, {}, "fork: this backend"],
    ["fork needs resume", { fork: true }, { fork: true }, "fork: needs resume"],
    ["a deciding host needs the capability", { hostPolicy: true }, {}, "hostPolicy: this backend"],
    [
      "a handle beside resume needs fork",
      { resume: "h-0", handle: "h-1" },
      { mintHandle: true },
      "handle: a resumed",
    ],
    ["a malformed spec reports its schema problems", { cwd: "" }, {}, "spec.cwd:"],
    [
      "a malformed http url",
      { mcp: { strict: { w: { transport: "http", url: "file:///x" } } } },
      all,
      "spec.mcp.strict.w.url",
    ],
    [
      "an inproc tool without run",
      { mcp: { strict: { a: { transport: "inproc", tools: [withoutRun()] } } } },
      all,
      "spec.mcp.strict.a.tools.0: not an InprocTool",
    ],
    [
      "an inproc tool whose recover is no function",
      {
        mcp: {
          strict: {
            a: { transport: "inproc", tools: [Object.assign({ ...tool }, { recover: "yes" })] },
          },
        },
      },
      all,
      "spec.mcp.strict.a.tools.0: not an InprocTool",
    ],
    [
      "an inproc tool whose name an engine would change",
      {
        mcp: { strict: { a: { transport: "inproc", tools: [{ ...tool, name: "notes.find" }] } } },
      },
      all,
      'spec.mcp.strict.a.tools.0.name: the tool name "notes.find" may only have letters, digits, _ and -',
    ],
  ])("%s", (_name, patch, capPatch, prefix) => {
    const spec: StartSpec = { ...inherit, ...patch };
    const problems = checkSpec(spec, { ...caps, ...capPatch });
    expect(problems.some((p) => p.startsWith(prefix))).toBe(true);
  });

  it("names every form of a field that is missing", () => {
    const { settingSources: _, ...rest } = inherit;
    // @ts-expect-error the field is required
    const spec: StartSpec = rest;
    expect(checkSpec(spec, caps)).toEqual([
      'spec.settingSources: Invalid input: expected "inherit" or expected array, received undefined',
    ]);
  });

  it("reads an optional field set to undefined as absent", () => {
    const spec: StartSpec = { ...inherit };
    for (const key of ["resume", "handle", "fork", "systemPromptAppend", "settings", "limits"])
      Reflect.set(spec, key, undefined);
    expect(checkSpec(spec, caps)).toEqual([]);
    const web: McpServerSpec = { transport: "http", url: "https://example.com/mcp" };
    Reflect.set(web, "headers", undefined);
    const strict: StartSpec = { ...inherit, mcp: { strict: { web } } };
    expect(checkSpec(strict, { ...caps, mcpTransports: ["http"], isolation: ["mcp"] })).toEqual([]);
  });

  it("names the capability a restrictive value needs", () => {
    const spec: StartSpec = {
      ...inherit,
      mcp: { strict: { app: { transport: "inproc", tools: [tool] } } },
    };
    expect(checkSpec(spec, { ...caps, mcpTransports: ["inproc"] })).toEqual([
      "mcp: a restrictive value is not proven by this backend (capabilities.isolation does not list mcp; strict MCP servers, in-process tools included, need it)",
    ]);
  });

  it("refuses a strict server named __proto__ rather than dropping it", () => {
    // An own __proto__ key, as JSON.parse makes one.
    const strict: Record<string, McpServerSpec> = {};
    Object.defineProperty(strict, "__proto__", {
      value: { transport: "stdio", command: "x", args: [], env: {} },
      enumerable: true,
    });
    const spec: StartSpec = { ...inherit, mcp: { strict } };
    expect(checkSpec(spec, { ...all, isolation: ["mcp"], mcpTransports: ["inproc"] })).toEqual([
      "spec.mcp.strict: the key __proto__ is not allowed",
    ]);
  });

  it("allows resume without fork and keeps the handle", () => {
    expect(checkSpec({ ...inherit, resume: "h-0" }, caps)).toEqual([]);
  });
});
