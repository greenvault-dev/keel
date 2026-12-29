import { readFileSync } from "node:fs";
import { checkEventInvariants, checkSnapshot } from "@keel-kit/agent-conformance";
import type { AgentEventBody, Decision } from "@keel-kit/agent-contract";
import type { Json, JsonObject } from "@keel-kit/base";
import { readPin, verifyArtifacts } from "@keel-kit/cli-pin";
import { expect, it } from "vitest";
import { fold, offered } from "../src/fold.ts";
import { CODEX_TOOLS, pin } from "../src/index.ts";
import { type Observation, snapshot } from "../src/probe.ts";
import { NotificationSchema, questions, RequestSchema, ResponseSchema } from "../src/protocol.ts";
import { required } from "../src/required.ts";

function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}
const { version } = readPin(pin);
const schema: {
  methods: Record<string, { result: { required?: string[] } }>;
  items: { properties: { type: { enum: string[] } } }[];
  notifications: string[];
  requests: string[];
} = JSON.parse(read("../vendor/" + version + "/protocol.schemas.json"));
it("binds RPC and tool catalogs, risk table and observed capabilities to one pin", () => {
  expect(verifyArtifacts(pin, new URL("../", import.meta.url)).ok).toBe(true);
  expect(required).toEqual(
    Object.fromEntries(
      Object.entries(schema.methods).map(([m, s]) => [m, s.result.required ?? []]),
    ),
  );
  const items = schema.items.flatMap((x) => x.properties.type.enum);
  for (const tool of CODEX_TOOLS) expect(items).toContain(tool.name);
  const observation: Observation = JSON.parse(read("observation.json"));
  expect(observation.version).toBe(version);
  expect(
    checkSnapshot({
      file: new URL("../contract.json", import.meta.url),
      live: snapshot(observation),
      env: {},
    }),
  ).toEqual({ ok: true, value: { written: false } });
});
it("replays a projected command approval and a truncated-stream retry from the pin", () => {
  const events: AgentEventBody[] = [{ type: "session_ready", handle: "thread", settings: {} }];
  const f = fold(
    (e) => events.push(e),
    "generation",
    () => true,
  );
  const frames: unknown[] = JSON.parse(read("observed.json"));
  for (const frame of frames) {
    const req = RequestSchema.safeParse(frame).data;
    if (req) {
      expect(schema.requests).toContain(req.method);
      f.request(req);
      for (const [key, slot] of f.requests) {
        expect(slot.request.offered).toEqual(["allow_once", "cancel"]);
        f.respond(key, { kind: "cancel" });
      }
    } else {
      const n = NotificationSchema.parse(frame);
      expect(schema.notifications).toContain(n.method);
      f.notification(n);
    }
  }
  expect(checkEventInvariants(events)).toEqual([]);
  expect(events.at(-1)).toMatchObject({ type: "notice", notice: { kind: "retrying" } });
  expect(offered(["decline"])).toEqual(["deny"]);
  expect(ResponseSchema.safeParse({ id: "bad" }).success).toBe(false);
  expect(questions("i", [{ title: "Same" }, { title: "Same" }]).map((q) => q.id)).toEqual([
    "i:0",
    "i:1",
  ]);
});

it("asks about a connected server's tool that runs, and ends it with the turn", () => {
  const events: AgentEventBody[] = [{ type: "session_ready", handle: "thread", settings: {} }],
    written: Json[] = [];
  const f = fold(
    (e) => events.push(e),
    "generation",
    (v) => written.push(v) > 0,
  );
  const call = { type: "mcpToolCall", server: "app", tool: "send", arguments: { to: "x" } };
  const started = (id: string) =>
    f.notification({ method: "item/started", params: { item: { ...call, id } } });
  function ask(id: number, meta: JsonObject = {}) {
    f.request({
      id,
      method: "mcpServer/elicitation/request",
      params: {
        serverName: "app",
        _meta: {
          codex_approval_kind: "mcp_tool_call",
          persist: ["session", "always"],
          tool_name: "send",
          tool_params: { to: "x" },
          ...meta,
        },
      },
    });
    return [...f.requests].find(([key]) => key === JSON.stringify(["generation", id]));
  }
  f.notification({ method: "turn/started", params: { turn: { id: "t", status: "inProgress" } } });
  const replies: [Decision, Json][] = [
    [
      { kind: "allow", scope: "once" },
      { action: "accept", content: {} },
    ],
    [{ kind: "deny", message: "no" }, { action: "decline" }],
  ];
  for (const [id, [decision, result]] of replies.entries()) {
    started("item" + id);
    const [key = "", slot] = ask(id) ?? [];
    expect(slot?.request).toMatchObject({
      kind: "permission",
      itemId: "item" + id,
      tool: { name: "send", family: "mcp", server: "app", input: { to: "x" } },
      risk: "guarded",
      offered: ["allow_once", "deny"],
    });
    f.respond(key, decision);
    expect(written.at(-1)).toEqual({ id, result });
  }
  started("waiting");
  for (const meta of [{ codex_approval_kind: "other" }, { tool_name: "another" }]) {
    expect(ask(8, meta)).toBeUndefined();
    expect(written.at(-1)).toMatchObject({ id: 8, error: { message: "Unsupported request" } });
  }
  expect(ask(9)).toBeDefined();
  f.notification({ method: "serverRequest/resolved", params: { requestId: 9 } });
  expect(f.requests.size).toBe(0);
  expect(events.at(-1)).toMatchObject({ type: "request_closed", how: "cancelled" });
  started("asked");
  expect(ask(10)?.[1].request.itemId).toBe("asked");
  const before = events.length;
  f.notification({
    method: "turn/completed",
    params: { turn: { id: "t", status: "interrupted" } },
  });
  expect(events.slice(before).filter((e) => e.type !== "settings")).toMatchObject([
    { type: "request_closed", how: "cancelled" },
    { type: "item_final", itemId: "item0", status: "cancelled" },
    { type: "item_final", itemId: "item1", status: "denied" },
    { type: "item_final", itemId: "waiting", status: "cancelled" },
    { type: "item_final", itemId: "asked", status: "cancelled" },
    { type: "turn_ended", outcome: "interrupted" },
  ]);
  expect(checkEventInvariants(events)).toEqual([]);
});

it("names what a command or a file change works on, without the engine's own fields", () => {
  const events: AgentEventBody[] = [];
  const f = fold(
    (e) => events.push(e),
    "generation",
    () => true,
  );
  f.notification({ method: "turn/started", params: { turn: { id: "t", status: "inProgress" } } });
  const change = { path: "log.md", kind: { type: "add" }, diff: "+1" };
  for (const [i, item] of [
    { type: "commandExecution", command: "make", cwd: "/ship", exitCode: null },
    { type: "fileChange", changes: [change] },
  ].entries()) {
    const id = "item" + i;
    f.notification({
      method: "item/started",
      params: { item: { ...item, id, status: "inProgress" } },
    });
    f.request({ id: i, method: `item/${item.type}/requestApproval`, params: { itemId: id } });
  }
  const inputs = events.flatMap((e) => (e.type === "request_open" ? [e.request.tool?.input] : []));
  expect(inputs).toEqual([{ command: "make", cwd: "/ship" }, change]);
});

it("leaves a command that outlives a completed turn to its own end", () => {
  const events: AgentEventBody[] = [{ type: "session_ready", handle: "thread", settings: {} }];
  const f = fold(
    (e) => events.push(e),
    "generation",
    () => true,
  );
  const item = { type: "commandExecution", id: "server", command: "serve" };
  f.notification({ method: "turn/started", params: { turn: { id: "one", status: "inProgress" } } });
  f.notification({ method: "item/started", params: { item } });
  f.notification({
    method: "turn/completed",
    params: { turn: { id: "one", status: "completed" } },
  });
  f.notification({ method: "turn/started", params: { turn: { id: "two", status: "inProgress" } } });
  f.notification({
    method: "turn/completed",
    params: { turn: { id: "two", status: "interrupted" } },
  });
  expect(events.filter((e) => e.type === "item_final")).toEqual([]);
  f.notification({
    method: "item/completed",
    params: { item: { ...item, status: "completed", aggregatedOutput: "late" } },
  });
  expect(events.at(-1)).toMatchObject({ itemId: "server", status: "completed", output: "late" });
  expect(checkEventInvariants(events)).toEqual([]);
});
