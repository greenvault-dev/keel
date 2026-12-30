import { ClaudeFrameSchema, record, string } from "@keel-kit/agent-claude-wire";
import {
  example,
  exampleHistory,
  fixtureHandle,
  fixtureSpec,
} from "@keel-kit/agent-claude-wire/testing";
import type { BackendFactory, ConformanceRole } from "@keel-kit/agent-contract/testing";
import {
  createReplaySpawner,
  type RecordedLine,
  type ReplayDialect,
} from "@keel-kit/agent-stdio/testing/spawner";
import { type Json, jsonEqual } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { backend } from "./backend.ts";

export const claudeDialect: ReplayDialect = {
  match(expected, actual, ids) {
    const f = ClaudeFrameSchema.safeParse(actual).data;
    if (!f) return false;
    const e = record(expected);
    if (e["type"] !== f.type) return false;
    if (f.type === "control_request") {
      const a = string(f["request_id"]),
        b = string(e["request_id"]);
      if (!a || !b) return false;
      ids.set(b, a);
    }
    return jsonEqual(this.remap(expected, ids), f);
  },
  remap(value, ids) {
    const frame = record(value);
    function remap(obj: Record<string, Json>) {
      const id = string(obj["request_id"]);
      return id && ids.has(id) ? { ...obj, request_id: ids.get(id) ?? id } : obj;
    }
    if (frame["type"] === "control_response")
      return { ...frame, response: remap(record(frame["response"])) };
    return frame["type"] === "control_request" ? remap(frame) : value;
  },
};
const synthetic: ReplayDialect = {
  ...claudeDialect,
  match(expected, actual, ids) {
    const f = ClaudeFrameSchema.safeParse(actual).data;
    if (f?.type === "user" && record(expected)["type"] === "user") return true;
    if (f?.type === "control_response" && record(expected)["request_id"] === "call")
      return JSON.stringify(f).includes("conformance-inproc-answer");
    if (f?.type === "control_response")
      return record(record(f["response"])["response"])["behavior"] === record(expected)["behavior"];
    return claudeDialect.match(expected, actual, ids);
  },
};
export function scenarios(role: ConformanceRole): RecordedLine[] {
  const lines: RecordedLine[] = [];
  const incoming = (value: Json) => lines.push({ dir: "in", value });
  const outgoing = (value: Json) => lines.push({ dir: "out", value });
  function control(subtype: string, request: Json = {}, response: Json = {}) {
    outgoing({
      type: "control_request",
      request_id: subtype,
      request: { subtype, ...record(request) },
    });
    incoming({
      type: "control_response",
      response: { subtype: "success", request_id: subtype, response },
    });
  }
  control(
    "initialize",
    role === "inproc_tool" ? { mcpServers: {}, sdkMcpServers: ["conformance"] } : {},
    { models: ["first", "second"] },
  );
  if (role === "configure") control("set_model", { model: "first" });
  outgoing({ type: "user" });
  const x = example(role);
  if (role === "auth_required")
    incoming({
      type: "assistant",
      error: "authentication_failed",
      message: { id: "error", content: [] },
    });
  else if (role === "crash_mid_turn") lines.push({ dir: "exit", code: 1 });
  else {
    incoming(x.assistant);
    if (role === "inproc_tool") {
      incoming({
        type: "control_request",
        request_id: "call",
        request: {
          subtype: "mcp_message",
          server_name: "conformance",
          message: {
            method: "tools/call",
            id: 1,
            params: { name: "echo", arguments: x.input, _meta: x.callMeta },
          },
        },
      });
      outgoing({ type: "control_response", request_id: "call" });
      incoming(x.toolResult("conformance-inproc-answer"));
    }
    if (x.ask)
      incoming({
        type: "control_request",
        request_id: "ask",
        request: {
          subtype: "can_use_tool",
          tool_name: x.name,
          tool_use_id: "example-1",
          input: x.input,
        },
      });
    if (role.includes("interrupt")) control("interrupt");
    else {
      if (x.ask) outgoing({ behavior: role === "permission_deny" ? "deny" : "allow" });
      if (x.ask || role === "tool_auto") incoming(x.toolResult("answer"));
    }
    incoming(x.result);
    if (role === "notice_after_turn_end") incoming(x.notice);
    if (role.startsWith("interrupt_") || role === "send_mid_turn") {
      outgoing({ type: "user" });
      incoming(example("plain_turn", 2).assistant);
      incoming(x.result);
    }
  }
  return lines;
}
export const conformance: BackendFactory = (role) => {
  const clock = fakeClock();
  const replay = createReplaySpawner(() => ({ lines: scenarios(role), dialect: synthetic }));
  const spawner: import("@keel-kit/agent-stdio").Spawner = {
    async spawn(req) {
      const child = await replay.spawn(req);
      if (role !== "send_mid_turn") return child;
      return {
        ...child,
        stdout: {
          onData: (cb) =>
            child.stdout.onData((text) => {
              if (text.includes('"type":"result"')) clock.setTimeout(() => cb(text), 100);
              else cb(text);
            }),
        },
      };
    },
  };
  const fs = {
    list: async () => [{ name: fixtureHandle + ".jsonl", mtimeMs: 0 }],
    readText: async () => exampleHistory.map((f) => JSON.stringify(f)).join("\n"),
  };
  return {
    backend: backend({ entrypoint: "fixture", spawner, fs }, () => "replay"),
    spec: fixtureSpec(role),
    clock,
  };
};
