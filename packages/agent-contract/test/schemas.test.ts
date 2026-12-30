import { MAX_NAME_BYTES } from "@keel-kit/event-log";
import { describe, expect, it } from "vitest";
import {
  type AgentCommand,
  AgentCommandSchema,
  type AgentEventBody,
  AgentEventBodySchema,
  AgentRequestSchema,
  AskLimitsSchema,
  agentEventTypes,
  DecisionSchema,
  PartSchema,
  SendCommandSchema,
  ToolSelectorSchema,
  UsageSchema,
} from "../src/index.ts";
import { DispatchRequestSchema, SettledSchema } from "../src/wire.ts";

const BODIES: AgentEventBody[] = [
  { type: "session_ready", handle: "h", settings: { model: "m" }, offers: { models: ["m"] } },
  { type: "settings", settings: {}, pending: { effort: "high" } },
  { type: "turn_started", turnId: "t", clientIds: ["c"] },
  {
    type: "item_open",
    itemId: "p",
    kind: "prompt",
    clientId: "c",
    content: [{ type: "image", mediaType: "image/png", data: "iVBORw0KGgo=" }],
    meta: { a: [1, { b: null }] },
  },
  { type: "item_delta", itemId: "x", channel: "tool_output", text: "" },
  {
    type: "item_final",
    itemId: "k",
    tool: { name: "t", family: "mcp", input: {}, server: "s" },
    output: [1],
    status: "completed",
  },
  { type: "item_enrich", itemId: "x", data: { durationMs: 12 } },
  { type: "tool_update", itemId: "k", status: "background" },
  {
    type: "request_open",
    request: {
      requestKey: "r",
      kind: "question",
      offered: ["cancel"],
      questions: [
        {
          id: "0",
          prompt: "?",
          multiSelect: false,
          allowOther: true,
          options: [{ label: "A", preview: "a" }],
        },
      ],
    },
  },
  {
    type: "request_closed",
    requestKey: "r",
    how: "answered",
    decision: { kind: "answer", answers: { "0": { selected: ["A"] } } },
    by: "person",
  },
  { type: "notice", notice: { kind: "rate_limited", retryAfterMs: 1000, native: { raw: true } } },
  {
    type: "turn_ended",
    turnId: "t",
    outcome: "interrupted",
    reason: "lost",
    usage: { cacheReadTokens: 3 },
    costUsd: 0,
  },
  {
    type: "session_exited",
    reason: "spec_rejected",
    resumable: false,
    message: "tools: not proven",
  },
];

describe("event bodies", () => {
  it.each(BODIES.map((b) => [b.type, b] as const))(
    "%s round-trips through the registry",
    (_type, body) => {
      const stored: unknown = JSON.parse(JSON.stringify(body));
      const r = agentEventTypes.parseStoredBody(stored, 1);
      expect(r.ok && r.value).toEqual(body);
      expect(AgentEventBodySchema.parse(stored)).toEqual(body);
    },
  );

  it.each<[string, unknown]>([
    [
      "a negative token count",
      { type: "turn_ended", turnId: "t", outcome: "completed", usage: { inputTokens: -1 } },
    ],
    ["an unknown reason", { type: "turn_ended", turnId: "t", outcome: "failed", reason: "tired" }],
    ["an unknown item kind", { type: "item_open", itemId: "x", kind: "image" }],
    ["an unknown channel", { type: "item_delta", itemId: "x", channel: "stderr", text: "" }],
    [
      "an explicit undefined field",
      { type: "notice", notice: { kind: "other", message: undefined } },
    ],
  ])("refuses %s", (_name, body) => {
    expect(AgentEventBodySchema.safeParse(body).success).toBe(false);
  });

  it.each<[string, string]>([
    ["U+0000", "pasted\u0000output"],
    ["a lone high surrogate", "wave \ud83c"],
    ["a lone low surrogate", "\udf0a wave"],
  ])("refuses text holding %s, which the log cannot store", (_name, text) => {
    const delta = { type: "item_delta", itemId: "x", channel: "text", text };
    const r = AgentEventBodySchema.safeParse(delta);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["text"]);
    const enrich = { type: "item_enrich", itemId: "x", data: { [text]: 1 } };
    expect(AgentEventBodySchema.safeParse(enrich).success).toBe(false);
  });

  it("keeps text with whole surrogate pairs", () => {
    const delta = { type: "item_delta", itemId: "x", channel: "text", text: "waves \ud83c\udf0a" };
    expect(AgentEventBodySchema.parse(delta)).toEqual(delta);
  });
});

const q = (id: string, options: { label: string }[] = [{ label: "A" }], allowOther = false) => ({
  id,
  prompt: "p",
  multiSelect: false,
  allowOther,
  options,
});

const text = { type: "text", text: "x" } as const;

describe("shapes", () => {
  it.each<[string, unknown, boolean]>([
    ["a text part", { type: "text", text: "" }, true],
    ["an image part", { type: "image", mediaType: "image/webp", data: "AA==" }, true],
    [
      "an image of an unknown type",
      { type: "image", mediaType: "image/tiff", data: "AA==" },
      false,
    ],
    ["an empty image", { type: "image", mediaType: "image/png", data: "" }, false],
    [
      "image data that is not base64",
      { type: "image", mediaType: "image/png", data: "not base64!" },
      false,
    ],
    ["unpadded image data", { type: "image", mediaType: "image/png", data: "AA" }, false],
  ])("Part: %s", (_name, v, okay) => {
    expect(PartSchema.safeParse(v).success).toBe(okay);
  });

  it.each<[unknown, boolean]>([
    [{ name: "Read" }, true],
    [{ family: "web" }, true],
    [{ mcpServer: "files" }, true],
    [{ name: "Read", family: "read" }, false],
    [{}, false],
  ])("ToolSelector %j", (v, okay) => {
    expect(ToolSelectorSchema.safeParse(v).success).toBe(okay);
  });

  it.each<[string, unknown, boolean]>([
    [
      "a question request",
      { requestKey: "r", kind: "question", offered: [], questions: [q("0")] },
      true,
    ],
    [
      "a question request without questions",
      { requestKey: "r", kind: "question", offered: [] },
      false,
    ],
    [
      "repeated question ids",
      { requestKey: "r", kind: "question", offered: [], questions: [q("0"), q("0")] },
      false,
    ],
    [
      "a question id __proto__",
      { requestKey: "r", kind: "question", offered: [], questions: [q("__proto__")] },
      false,
    ],
    [
      "a question with neither options nor own words",
      { requestKey: "r", kind: "question", offered: [], questions: [q("0", [])] },
      false,
    ],
    [
      "a question without options that takes own words",
      { requestKey: "r", kind: "question", offered: [], questions: [q("0", [], true)] },
      true,
    ],
    ["a form request", { requestKey: "r", kind: "form", offered: [], schema: {} }, true],
    ["a form request without a schema", { requestKey: "r", kind: "form", offered: [] }, false],
  ])("AgentRequest: %s", (_name, v, okay) => {
    expect(AgentRequestSchema.safeParse(v).success).toBe(okay);
  });

  it.each<[string, string]>([
    ["at the top of meta", '{"__proto__":{"polluted":true}}'],
    ["nested in meta", '{"ask":{"__proto__":{"polluted":true}}}'],
    ["inside a list in meta", '{"ask":[{"__proto__":1}]}'],
  ])("a send whose meta holds __proto__ %s is refused, not dropped", (_where, meta) => {
    const command: unknown = JSON.parse(
      `{"op":"send","clientId":"c","content":[{"type":"text","text":"x"}],"meta":${meta}}`,
    );
    expect(AgentCommandSchema.safeParse(command).success).toBe(false);
    expect(DispatchRequestSchema.safeParse({ key: "s1", command }).success).toBe(false);
    const turn: unknown = JSON.parse(`{"context":${meta}}`);
    expect(
      AgentCommandSchema.safeParse({ op: "send", clientId: "c", content: [text], turn }).success,
    ).toBe(false);
  });

  it("a send needs at least one part", () => {
    expect(AgentCommandSchema.safeParse({ op: "send", clientId: "c", content: [] }).success).toBe(
      false,
    );
    expect(
      DispatchRequestSchema.safeParse({
        key: "s1",
        command: { op: "send", clientId: "c", content: [] },
      }).success,
    ).toBe(false);
  });

  it("a send's meta parses to an equal copy", () => {
    const meta = { ask: { id: "a1", list: [1, "two", null, { deep: true }] } };
    const r = AgentCommandSchema.safeParse({ op: "send", clientId: "c", content: [text], meta });
    expect(r.success && r.data.op === "send" && r.data.meta).toEqual(meta);
  });

  it("an answer keyed __proto__ is refused, not dropped", () => {
    const d: unknown = JSON.parse('{"kind":"answer","answers":{"__proto__":{"selected":["A"]}}}');
    expect(DecisionSchema.safeParse(d).success).toBe(false);
  });

  it("Usage counts are whole and non-negative", () => {
    expect(UsageSchema.safeParse({ inputTokens: 1.5 }).success).toBe(false);
    expect(UsageSchema.safeParse({}).success).toBe(true);
  });

  it("AskLimits needs every bound", () => {
    const limits = {
      questions: 4,
      optionsMin: 2,
      optionsMax: 4,
      header: 12,
      question: 200,
      label: 60,
      preview: 2000,
    };
    expect(AskLimitsSchema.safeParse(limits).success).toBe(true);
    expect(AskLimitsSchema.safeParse({ ...limits, preview: undefined }).success).toBe(false);
  });
});

describe("commands and the wire", () => {
  const commands: AgentCommand[] = [
    {
      op: "send",
      clientId: "c",
      content: [{ type: "text", text: "hi" }],
      meta: { author: "p1" },
      turn: { context: { key: "k" }, tools: { only: { allow: [{ family: "read" }] } } },
    },
    { op: "interrupt" },
    { op: "withdraw", clientId: "c" },
    { op: "respond", requestKey: "r", decision: { kind: "allow", scope: "session" } },
    { op: "configure", settings: { mode: "plan" } },
  ];

  it.each(commands.map((c) => [c.op, c] as const))(
    "%s parses as a command and a dispatch request",
    (_op, command) => {
      expect(AgentCommandSchema.parse(command)).toEqual(command);
      const req = { key: "session-1", command, tabId: "tab-1" };
      expect(DispatchRequestSchema.parse(req)).toEqual(req);
    },
  );

  it.each<[unknown]>([
    [{ op: "native", name: "x" }],
    [{ op: "send", clientId: "", content: [] }],
    [{ op: "respond", requestKey: "r" }],
    [null],
  ])("refuses %j", (command) => {
    expect(AgentCommandSchema.safeParse(command).success).toBe(false);
    expect(DispatchRequestSchema.safeParse({ key: "k", command }).success).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["U+0000 in a text part", { content: [{ type: "text", text: "a\u0000b" }] }],
    ["a lone surrogate in a text part", { content: [{ type: "text", text: "\ud83c" }] }],
    ["U+0000 in meta", { meta: { note: "\u0000" } }],
    ["a lone surrogate in a clientId", { clientId: "c\udfff" }],
  ])("refuses a send with %s, which the log cannot store", (_name, patch) => {
    const command = { op: "send", clientId: "c", content: [text], ...patch };
    const r = AgentCommandSchema.safeParse(command);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/U\+0000 or a lone surrogate/);
    expect(SendCommandSchema.safeParse(command).success).toBe(false);
    expect(DispatchRequestSchema.safeParse({ key: "k", command }).success).toBe(false);
  });

  it("names an unstorable property in an escape, so the refusal itself can be stored", () => {
    for (const key of ["\ud800", "a\u0000b", "\udc00x"]) {
      const command = { op: "send", clientId: "c", content: [text], meta: { [key]: 1 } };
      const message = AgentCommandSchema.safeParse(command).error?.issues[0]?.message ?? "";
      expect(message).toMatch(/^meta\.\S*\\u(0000|d800|dc00)\S* holds U\+0000 or a lone surrogate/);
      expect(message.isWellFormed() && !message.includes("\u0000")).toBe(true);
      const notice = { type: "notice", notice: { kind: "other", message: `refused: ${message}` } };
      expect(AgentEventBodySchema.safeParse(notice).success).toBe(true);
    }
  });

  it("refuses a clientId longer than an event-log key", () => {
    const long = "c".repeat(MAX_NAME_BYTES + 1);
    for (const command of [
      { op: "send", clientId: long, content: [text] },
      { op: "withdraw", clientId: long },
    ]) {
      const r = AgentCommandSchema.safeParse(command);
      expect(r.error?.issues[0]?.message).toMatch(/clientId is longer than 1024 bytes/);
    }
    const fits = { op: "send", clientId: "c".repeat(MAX_NAME_BYTES), content: [text] };
    expect(AgentCommandSchema.safeParse(fits).success).toBe(true);
  });

  it("reads an optional field set to undefined as absent", () => {
    const command = {
      op: "send",
      clientId: "c",
      content: [text],
      meta: undefined,
      turn: { systemPromptAppend: undefined, context: { a: 1 } },
    };
    const want = { op: "send", clientId: "c", content: [text], turn: { context: { a: 1 } } };
    expect(AgentCommandSchema.parse(command)).toStrictEqual(want);
    expect(SendCommandSchema.parse(command)).toStrictEqual(want);
    expect(DispatchRequestSchema.parse({ key: "k", command, tabId: undefined })).toStrictEqual({
      key: "k",
      command: want,
    });
  });

  it.each<[unknown, boolean]>([
    [{ status: "ok" }, true],
    [{ status: "ok", delivery: "queued", data: { n: 1 } }, true],
    [{ status: "refused", reason: "busy", message: "a turn is running" }, true],
    [{ status: "error", message: "boom" }, true],
    [{ status: "refused", reason: "nope" }, false],
    [{ status: "pending" }, false],
  ])("Settled %j", (v, okay) => {
    expect(SettledSchema.safeParse(v).success).toBe(okay);
  });
});
