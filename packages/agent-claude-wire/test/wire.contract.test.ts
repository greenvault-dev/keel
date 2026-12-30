import { readFileSync } from "node:fs";
import { checkEventInvariants } from "@keel-kit/agent-contract/testing";
import { expect, it } from "vitest";
import {
  ASK_LIMITS,
  askUserQuestionAnswer,
  ClaudeFrameSchema,
  callIdIn,
  classifyRisk,
  controlRequest,
  createClaudeFold,
  findPolicyBypass,
  KNOWN_REASON_TYPES,
  offeredModes,
  POLICY_BYPASSING_SETTINGS,
  parseInitializeReply,
  permissionResponse,
  requestFromCanUseTool,
  transcriptFiles,
  userMessage,
} from "../src/index.ts";
import { generated, target } from "./generate.ts";

const tokens = (text: string) =>
  text
    .replace(/"([a-zA-Z_]\w*)"/g, "$1")
    .replace(/\s/g, "")
    .replace(/[;,]}/g, "}");
it("generates the control types and limits from the same contract", () => {
  expect(tokens(readFileSync(target, "utf8"))).toEqual(tokens(generated));
  expect(ASK_LIMITS.questions).toBe(4);
  expect(controlRequest("q", "set_model", { model: "model" })).toEqual({
    type: "control_request",
    request_id: "q",
    request: { subtype: "set_model", model: "model" },
  });
  expect(
    parseInitializeReply({
      models: [{ value: "model", supportedEffortLevels: ["low"] }],
      permissionModes: ["default"],
    }),
  ).toEqual({
    models: ["model"],
    permissionModes: ["default"],
    efforts: ["low"],
    autoMode: false,
  });
  expect(userMessage([{ type: "image", mediaType: "image/png", data: "YQ==" }])).toMatchObject({
    message: { content: [{ source: { media_type: "image/png" } }] },
  });
});
it("classifies conservatively and locates policy keys inside nested layers", () => {
  for (const [type, risk] of Object.entries(KNOWN_REASON_TYPES))
    expect(classifyRisk({ decision_reason_type: type })).toBe(risk);
  for (const path of POLICY_BYPASSING_SETTINGS) {
    const nested = path.reduceRight<import("@keel-kit/base").Json>(
      (value, key) => ({ [key]: value }),
      true,
    );
    expect(findPolicyBypass({ layers: [nested] })).toEqual(["layers", "0", ...path]);
  }
});
it.each<[string, import("@keel-kit/base").JsonObject, string]>([
  ["no reason", { blocked_path: "/a" }, "ordinary"],
  ["an unknown type", { decision_reason_type: "toString" }, "decision"],
  ["a text without a type", { decision_reason: "outside" }, "decision"],
  ["a person's ask rule", { matched_ask_rule: { source: "userSettings" } }, "decision"],
  ["an adapter's ask rule", { matched_ask_rule: { source: "flagSettings" } }, "ordinary"],
  [
    "a nested safety check",
    { decision_reason_type: "subcommandResults", classifier_approvable: true },
    "guarded",
  ],
  [
    "a strict safety check",
    { decision_reason_type: "safetyCheck", classifier_approvable: false },
    "decision",
  ],
  [
    "a strict safety check without its flag, as the SDK passes it on",
    { decision_reason_type: "safetyCheck", suppress_always_allow_rule: true },
    "decision",
  ],
  [
    "the same inside a compound command",
    { decision_reason_type: "subcommandResults", suppress_always_allow_rule: true },
    "decision",
  ],
  [
    "a safety check with the flag that allows it",
    {
      decision_reason_type: "safetyCheck",
      classifier_approvable: true,
      suppress_always_allow_rule: true,
    },
    "guarded",
  ],
  [
    "a withheld standing permission alone",
    { decision_reason_type: "rule", suppress_always_allow_rule: true },
    "guarded",
  ],
  ["the person themself", { requires_user_interaction: true }, "decision"],
  ["a plan", { tool_name: "ExitPlanMode" }, "decision"],
])("rates %s", (_, body, risk) => {
  expect(classifyRisk(body)).toBe(risk);
});
const start = (models: import("@keel-kit/base").Json) =>
  parseInitializeReply({ models, current_permission_mode: "plan" });
it("offers modes in order and leaves out what the engine or the app does not allow", () => {
  expect(offeredModes()).toEqual(["plan", "default", "acceptEdits", "auto"]);
  expect(offeredModes({ unrestricted: true }).at(-1)).toBe("bypassPermissions");
  expect(start([{ value: "a" }, { value: "b", supportsAutoMode: true }])).toMatchObject({
    mode: "plan",
    autoMode: true,
  });
  expect(start([]).autoMode).toBe(true);
  expect(offeredModes(start([{ value: "a" }]))).not.toContain("auto");
});
it("keys questions by index and returns the original input with answers by text", () => {
  const input = {
    questions: [{ question: "Pick", multiSelect: true, options: [{ label: "A" }, { label: "B" }] }],
  };
  const request = {
    subtype: "can_use_tool",
    tool_name: "AskUserQuestion",
    tool_use_id: "t",
    input,
  };
  const req = requestFromCanUseTool({ type: "control_request", request_id: "r", request });
  expect(req.questions?.[0]?.id).toBe("0");
  const answers = { "0": { selected: ["A", "B"], other: " C " } };
  expect(askUserQuestionAnswer(input, answers)).toEqual({ ...input, answers: { Pick: "A, B, C" } });
  expect(permissionResponse("r", { kind: "answer", answers }, input, request)).toMatchObject({
    response: {
      response: {
        toolUseID: "t",
        behavior: "allow",
        updatedInput: { answers: { Pick: "A, B, C" } },
      },
    },
  });
});
it.each([false, true])("folds a streamed turn exactly once, idle gated = %s", (idleGatedTurns) => {
  const fold = createClaudeFold({ idleGatedTurns, ids: { next: () => "turn" } });
  const push = (f: unknown) => fold.push(ClaudeFrameSchema.parse(f));
  const stream = (event: unknown) => push({ type: "stream_event", event });
  const tool = { type: "tool_use", id: "tool", name: "Read", input: { path: "example" } };
  const assistant = {
    type: "assistant",
    message: { id: "m", content: [{ type: "text", text: "A long reply" }, tool] },
  };
  const events = [
    ...fold.noteSend("c", [{ type: "text", text: "Hello" }], { tag: "example" }),
    ...push({ type: "system", subtype: "init", session_id: "s" }),
    ...stream({ type: "message_start", message: { id: "m" } }),
    ...stream({ type: "content_block_start", index: 0, content_block: { type: "text" } }),
    ...stream({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "A long reply" },
    }),
    ...stream({ type: "content_block_start", index: 1, content_block: tool }),
    ...push(assistant),
    ...push(assistant),
    ...push({
      type: "control_request",
      request_id: "r",
      request: {
        subtype: "can_use_tool",
        tool_use_id: "tool",
        tool_name: "Read",
        input: tool.input,
      },
    }),
    ...fold.answered("r", { kind: "allow", scope: "once" }),
    ...push({
      type: "assistant",
      parent_tool_use_id: "tool",
      message: { id: "sub", content: [{ type: "thinking", thinking: "Bearer abcdefghijkl" }] },
    }),
    ...push({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "tool", content: "done" }] },
    }),
    ...push({
      type: "result",
      subtype: "success",
      usage: { input_tokens: 2, cache_read_input_tokens: 1 },
      total_cost_usd: 0,
    }),
  ];
  expect(events.some((e) => e.type === "turn_ended")).toBe(!idleGatedTurns);
  events.push(
    ...push({ type: "system", subtype: "session_state_changed", state: "idle" }),
    ...push({ type: "system", subtype: "api_retry" }),
    ...push({ type: "system", subtype: "session_writes_lost" }),
  );
  expect(checkEventInvariants(events)).toEqual([]);
  expect(events.filter((e) => e.type === "item_open").map((e) => e.itemId)).toEqual([
    "prompt:c",
    "m#0",
    "m#1",
    "sub#0",
  ]);
  expect(events).toContainEqual({ type: "item_final", itemId: "sub#0", text: "[redacted]" });
  expect(events).toContainEqual({
    type: "turn_ended",
    turnId: "turn",
    outcome: "completed",
    usage: { inputTokens: 2, cacheReadTokens: 1 },
    costUsd: 0,
  });
  expect(events.slice(-2).map((e) => e.type === "notice" && e.notice.kind)).toEqual([
    "retrying",
    "storage_loss",
  ]);
});
it("handles singleton blocks, splits a credential across chunks and settles on interrupt", () => {
  const fold = createClaudeFold({ idleGatedTurns: false, ids: { next: () => "turn" } });
  const events = fold.push({ type: "system", subtype: "init", session_id: "s" });
  events.push(
    ...fold.push({ type: "stream_event", event: { type: "message_start", message: { id: "m" } } }),
  );
  for (const index of [0, 1]) {
    const content = { type: "text", text: "" };
    events.push(
      ...fold.push({
        type: "stream_event",
        event: { type: "content_block_start", index, content_block: content },
      }),
    );
    for (const text of ["Bearer abc", "defghijk finished "])
      events.push(
        ...fold.push({
          type: "stream_event",
          event: { type: "content_block_delta", index, delta: { type: "text_delta", text } },
        }),
      );
    events.push(
      ...fold.push({
        type: "assistant",
        message: { id: "m", content: [{ type: "text", text: "final " + index }] },
      }),
    );
  }
  events.push(
    ...fold.push({
      type: "control_request",
      request_id: "key",
      request: { subtype: "can_use_tool", tool_name: "Read" },
    }),
    ...fold.settle("interrupted"),
  );
  expect(checkEventInvariants(events)).toEqual([]);
  expect(JSON.stringify(events)).not.toContain("abcdefghijk");
  expect(events).toContainEqual({ type: "item_final", itemId: "m#1", text: "final 1" });
  expect(events.at(-1)).toMatchObject({ outcome: "interrupted" });
});
it("respects explicit user consent and suppressed permission suggestions", () => {
  const request = {
    subtype: "can_use_tool",
    tool_name: "Read",
    tool_use_id: "t",
    input: {},
    decision_reason_type: "mode",
    permission_suggestions: [
      { type: "addRules", behavior: "allow", rules: [{ toolName: "Read" }] },
    ],
  };
  const frame = { type: "control_request" as const, request_id: "key" };
  const forced = { ...request, matched_ask_rule: { source: "user", tool_name: "Read" } };
  expect(requestFromCanUseTool({ ...frame, request: forced }).risk).toBe("decision");
  const suppressed = { ...request, suppress_always_allow_rule: true };
  expect(requestFromCanUseTool({ ...frame, request: suppressed }).offered).not.toContain(
    "allow_session",
  );
  expect(() =>
    permissionResponse("key", { kind: "allow", scope: "session" }, {}, suppressed),
  ).toThrow();
  expect(
    requestFromCanUseTool({ ...frame, request: { ...request, requires_user_interaction: true } })
      .offered,
  ).toEqual(["cancel"]);
  expect(
    requestFromCanUseTool({
      ...frame,
      request: { ...request, tool_name: "ExitPlanMode", requires_user_interaction: true },
    }).offered,
  ).toEqual(["allow_once", "deny", "cancel"]);
  expect(requestFromCanUseTool({ ...frame, request }).offered).toContain("allow_session");
});
it("keeps distinct SDK envelopes and reports the turn share of cumulative costs", () => {
  let id = 0;
  const fold = createClaudeFold({ idleGatedTurns: false, ids: { next: () => String(++id) } });
  const events = fold.push({ type: "system", subtype: "init", session_id: "s" });
  for (const n of [1, 2]) {
    for (const i of [1, 2, 2])
      events.push(
        ...fold.push({
          type: "assistant",
          uuid: "u" + n + i,
          message: { id: "m" + n, content: [{ type: "text", text: "part" + i }] },
        }),
      );
    events.push(...fold.push({ type: "result", subtype: "success", total_cost_usd: n }));
  }
  expect(checkEventInvariants(events)).toEqual([]);
  expect(events.filter((e) => e.type === "item_final").map((e) => e.itemId)).toEqual([
    "m1#0",
    "m1#1",
    "m2#0",
    "m2#1",
  ]);
  expect(events.filter((e) => e.type === "turn_ended").map((e) => e.costUsd)).toEqual([1, 1]);
});
const failure = (code: string) => Object.assign(new Error(code), { code });
it("finds a session under the name the engine gave its folder", async () => {
  const handle = "11111111-2222-4333-8444-555555555555";
  const file = "store/-real-work/" + handle + ".jsonl";
  const stray = ["-other", "a-file"];
  const files = transcriptFiles("store", {
    async readText(path) {
      if (path.length > 255) throw failure("ENAMETOOLONG");
      if (path.startsWith("store/a-file/")) throw failure("ENOTDIR");
      if (path.startsWith("store/-locked/")) throw failure("EACCES");
      return path === file ? '{"type":"user"}\n' : undefined;
    },
    async list(dir) {
      if (dir !== "store") throw failure("ENOENT");
      return [...stray, "-real-work"].map((name) => ({ name, mtimeMs: 0 }));
    },
  });
  for (const cwd of ["/real/work", "/link", "/" + "long/".repeat(60)])
    expect(await files.read(handle, cwd)).toEqual([{ type: "user" }]);
  const unknown = handle.replace("1", "2");
  expect(await files.read(unknown, "/link")).toBeUndefined();
  // A folder nobody may read could hold the session, so it is not reported as unknown.
  stray.push("-locked");
  expect(await files.read(handle, "/link")).toEqual([{ type: "user" }]);
  await expect(files.read(unknown, "/link")).rejects.toMatchObject({ code: "EACCES" });
});
const live = () => {
  const fold = createClaudeFold({ idleGatedTurns: false, ids: { next: () => "turn" } });
  const events = fold.push({ type: "system", subtype: "init", session_id: "s" });
  events.push(...fold.noteSend("one", [{ type: "text", text: "Go" }]), ...fold.begin());
  return { fold, events };
};
it("tells a limit and a lost engine from other failures", () => {
  const reasonOf = (subtype: string) =>
    live().fold.push({ type: "result", subtype, is_error: true }).at(-1);
  expect(reasonOf("error_max_turns")).toMatchObject({ outcome: "failed", reason: "limit" });
  expect(reasonOf("error_during_execution")).not.toHaveProperty("reason");
  expect(live().fold.settle("lost")).toMatchObject([{ outcome: "failed", reason: "lost" }]);
  expect(live().fold.settle("exited")[0]).not.toHaveProperty("reason");
});
it("opens a held message once and gives it back or starts it", () => {
  const { fold, events } = live();
  const content = [{ type: "text" as const, text: "Then" }];
  events.push(...fold.hold("two", content), ...fold.hold("three", content));
  events.push(...fold.withdraw("two"), ...fold.withdraw("unknown"));
  events.push(...fold.push({ type: "result", subtype: "success" }));
  events.push(...fold.noteSend("three", content), ...fold.begin());
  expect(events.slice(3)).toMatchObject([
    { type: "item_open", clientId: "two", delivery: "queued" },
    { type: "item_open", clientId: "three", delivery: "queued" },
    { type: "item_final", itemId: "prompt:two", delivery: "withdrawn" },
    { type: "turn_ended", outcome: "completed" },
    { type: "turn_started", clientIds: ["three"] },
  ]);
});
it("reads the id of a call only where the engine names it", () => {
  expect(callIdIn({ "claudecode/toolUseId": "toolu_1", other: 1 })).toEqual({ callId: "toolu_1" });
  for (const meta of [undefined, null, {}, { "claudecode/toolUseId": 7 }])
    expect(callIdIn(meta)).toEqual({});
});
