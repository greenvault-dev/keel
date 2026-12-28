import type { BackendFactory, ConformanceRole } from "@keel-kit/agent-contract/testing";
import {
  createReplaySpawner,
  type RecordedLine,
  type ReplayDialect,
} from "@keel-kit/agent-stdio/testing/spawner";
import type { Json, JsonObject } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { backend } from "./backend.ts";
import { record, string } from "./protocol.ts";
export const codexDialect: ReplayDialect = {
  match(expected, actual, ids) {
    const a = record(actual),
      b = record(expected);
    if (a["method"] !== b["method"]) return false;
    if (b["method"] && b["id"]) ids.set(string(b["id"]), string(a["id"]));
    if (!b["method"])
      return a["id"] === b["id"] && JSON.stringify(a["result"]) === JSON.stringify(b["result"]);
    return true;
  },
  remap(value, ids) {
    const v = record(value),
      id = string(v["id"]);
    return id && ids.has(id) && !v["method"] ? { ...v, id: ids.get(id) ?? id } : value;
  },
};
export function captures(role: ConformanceRole, instance = 0): RecordedLine[] {
  const lines: RecordedLine[] = [];
  const input = (value: Json) => lines.push({ dir: "in", value });
  const output = (value: Json) => lines.push({ dir: "out", value });
  function rpc(method: string, result: Json) {
    output({ method, id: method });
    input({ id: method, result });
  }
  rpc("initialize", { userAgent: "keel" });
  output({ method: "initialized" });
  const presets = {
    data: [
      { name: "Plan", mode: "plan" },
      { name: "Default", mode: "default" },
    ],
  };
  const item = { type: "agentMessage", id: "msg_2", text: "Local reply" };
  const user = { type: "userMessage", id: "first", content: [{ type: "text", text: "test" }] };
  if (role === "history" && instance > 0) {
    if (instance === 1) rpc("thread/list", { data: [{ id: "thread" }] });
    else if (instance === 2) rpc("thread/items/list", { data: [{ item: user }, { item }] });
    else {
      output({ method: "thread/items/list", id: "missing" });
      input({ id: "missing", error: { message: "thread/items/list is not supported yet" } });
      output({ method: "thread/read", id: "read" });
      input({ id: "read", error: { message: "thread not loaded: missing" } });
    }
    return lines;
  }
  rpc("collaborationMode/list", presets);
  const resume = role === "resume" || (role === "resume_after_idle_stop" && instance > 0);
  if (role === "auth_required") {
    output({ method: "thread/start", id: "start" });
    input({ id: "start", error: { message: "Authentication failed" } });
    return lines;
  }
  rpc(role === "fork" ? "thread/fork" : resume ? "thread/resume" : "thread/start", {
    thread: { id: "thread" },
    model: "fixture",
    approvalPolicy: "on-request",
    sandbox: { type: "readOnly", networkAccess: false },
  });
  const notify = (method: string, params: JsonObject) => input({ method, params });
  if (role === "configure") {
    rpc("thread/settings/update", {});
    notify("thread/settings/updated", {
      threadId: "thread",
      threadSettings: {
        model: "fixture",
        effort: "low",
        approvalPolicy: "on-request",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        collaborationMode: { mode: "default", settings: { model: "fixture" } },
      },
    });
  }
  function start(id: string) {
    rpc("turn/start", { turn: { id, status: "inProgress" } });
    notify("turn/started", { turn: { id, status: "inProgress" } });
  }
  start("t");
  const tool = {
    type: "commandExecution",
    id: "tool",
    command: "echo sample",
    status: "completed",
  };
  if (role === "crash_mid_turn") {
    lines.push({ dir: "exit", code: 1 });
    return lines;
  }
  if (role === "send_mid_turn") rpc("turn/steer", { turnId: "t" });
  if (role.startsWith("permission_") || role === "tool_auto") {
    notify("item/started", { item: tool });
    if (role !== "tool_auto") {
      input({
        id: 1,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "tool", availableDecisions: ["accept", "decline", "cancel"] },
      });
      if (role !== "permission_interrupt")
        output({ id: 1, result: { decision: role === "permission_deny" ? "decline" : "accept" } });
    }
    if (role !== "permission_interrupt") notify("item/completed", { item: tool });
  }
  if (role === "question" || role === "answer_validation") {
    input({
      id: 2,
      method: "item/tool/requestUserInput",
      params: {
        itemId: "question",
        questions: [
          {
            id: "a",
            header: "Choice",
            question: "Pick",
            options: [{ label: "First" }, { label: "Second" }],
          },
        ],
      },
    });
    output({ id: 2, result: { answers: { a: { answers: ["First"] } } } });
  }
  let id = "t";
  if (role === "interrupt_mid_turn" || role === "permission_interrupt") {
    rpc("turn/interrupt", {});
    notify("turn/completed", { turn: { id, status: "interrupted" } });
    if (role === "permission_interrupt") return lines;
    id = "next";
    start(id);
  }
  notify("item/started", { item: { ...item, text: "" } });
  notify("item/agentMessage/delta", { itemId: item.id, delta: item.text });
  notify("item/completed", { item });
  notify("turn/completed", { turn: { id, status: "completed" } });
  notify("account/rateLimits/updated", { rateLimits: {} });
  return lines;
}
export const conformance: BackendFactory = (role) => {
  let n = 0;
  const spawner = createReplaySpawner(() => ({
    lines: captures(role, n++),
    dialect: codexDialect,
  }));
  return {
    clock: fakeClock(),
    backend: backend({ spawner, env: {} }, () => "fixture"),
    spec: {
      cwd: ".",
      env: "inherit",
      plugins: "inherit",
      tools: "inherit",
      mcp: "inherit",
      settingSources: "inherit",
      writeFence: "none",
      ...(role === "fork"
        ? { resume: "source", fork: true }
        : role === "resume"
          ? { resume: "thread" }
          : {}),
    },
  };
};
