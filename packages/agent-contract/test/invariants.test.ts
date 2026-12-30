import { describe, expect, it } from "vitest";
import type { AgentEventBody } from "../src/events.ts";
import { checkEventInvariants } from "../src/testing.ts";

const ready: AgentEventBody = { type: "session_ready", handle: "h", settings: {} };
const prompt: AgentEventBody = { type: "item_open", itemId: "p", kind: "prompt", clientId: "c1" };
const started: AgentEventBody = { type: "turn_started", turnId: "t1", clientIds: ["c1"] };
const tool: AgentEventBody = {
  type: "item_open",
  itemId: "k",
  kind: "tool",
  turnId: "t1",
  tool: { name: "ls", family: "shell", input: {} },
};
const ended: AgentEventBody = { type: "turn_ended", turnId: "t1", outcome: "completed" };
const exited: AgentEventBody = { type: "session_exited", reason: "stopped", resumable: true };

describe("checkEventInvariants", () => {
  it("accepts a well-formed session", () => {
    const stream: AgentEventBody[] = [
      { type: "notice", notice: { kind: "retrying" } },
      ready,
      prompt,
      started,
      tool,
      { type: "tool_update", itemId: "k", status: "running" },
      {
        type: "request_open",
        request: { requestKey: "r", kind: "permission", itemId: "k", offered: ["allow_once"] },
      },
      { type: "request_closed", requestKey: "r", how: "answered" },
      { type: "item_final", itemId: "k", status: "completed" },
      { type: "item_enrich", itemId: "k", data: { ms: 3 } },
      { type: "item_open", itemId: "s", kind: "text", parentId: "k", turnId: "t1" },
      { type: "item_delta", itemId: "s", channel: "text", text: "a" },
      { type: "item_final", itemId: "s", text: "a" },
      ended,
      { type: "notice", notice: { kind: "storage_loss" } },
      exited,
    ];
    expect(checkEventInvariants(stream)).toEqual([]);
    expect(checkEventInvariants([exited])).toEqual([]);
    expect(checkEventInvariants([ready, { ...ready, handle: "h-2" }])).toEqual([]);
    // A request opened between turns is not ended by a turn, and the session_exited may leave it open.
    const between: AgentEventBody = {
      type: "request_open",
      request: { requestKey: "q", kind: "permission", offered: ["deny"] },
    };
    expect(checkEventInvariants([ready, between, prompt, started, ended, exited])).toEqual([]);
  });

  it.each<[string, unknown[], string]>([
    ["a malformed body", [ready, { type: "item_open" }], "not an agent event body"],
    ["an event before ready", [prompt, ready], "before session_ready"],
    ["anything after exit", [ready, exited, prompt], "follows session_exited"],
    ["a second exit", [ready, exited, exited], "follows session_exited"],
    ["nested turns", [ready, started, { ...started, turnId: "t2" }], "still open"],
    ["an end of another turn", [ready, started, { ...ended, turnId: "t9" }], "not the open turn"],
    [
      "a completed turn with a reason",
      [ready, started, { ...ended, reason: "limit" }],
      "yet it gives the reason",
    ],
    ["a reused turn id", [ready, started, ended, started], "already ended"],
    ["a second open", [ready, prompt, prompt], "opened twice"],
    ["a repeated handle", [ready, ready], "repeats handle h"],
    [
      "a second prompt with one clientId",
      [ready, prompt, { ...prompt, itemId: "p2" }],
      "clientId c1 already has a prompt item",
    ],
    [
      "a delta the log cannot store",
      [
        ready,
        { type: "item_open", itemId: "x", kind: "text" },
        { type: "item_delta", itemId: "x", channel: "text", text: "\ud83c" },
      ],
      "not an agent event body",
    ],
    [
      "a turn that ends with its request open",
      [
        ready,
        prompt,
        started,
        tool,
        {
          type: "request_open",
          request: { requestKey: "r", kind: "permission", itemId: "k", offered: ["deny"] },
        },
        { type: "item_final", itemId: "k", status: "cancelled" },
        { ...ended, outcome: "interrupted" },
      ],
      "request r of turn t1 is still open",
    ],
    ["an optional field set to undefined", [{ ...ready, offers: undefined }], "(offers: "],
    [
      "a prompt without clientId",
      [ready, { type: "item_open", itemId: "p", kind: "prompt" }],
      "needs its clientId",
    ],
    [
      "a parent that is no tool",
      [ready, prompt, { type: "item_open", itemId: "x", kind: "text", parentId: "p" }],
      "not an opened tool",
    ],
    [
      "an item of an ended turn",
      [ready, started, ended, { ...tool, turnId: "t1" }],
      "already ended",
    ],
    [
      "a delta before open",
      [ready, { type: "item_delta", itemId: "x", channel: "text", text: "a" }],
      "not open",
    ],
    [
      "a delta after final",
      [
        ready,
        prompt,
        { type: "item_final", itemId: "p" },
        { type: "item_delta", itemId: "p", channel: "text", text: "a" },
      ],
      "already has its final",
    ],
    [
      "a second final",
      [ready, prompt, { type: "item_final", itemId: "p" }, { type: "item_final", itemId: "p" }],
      "already has its final",
    ],
    [
      "a status on a text item",
      [
        ready,
        { type: "item_open", itemId: "x", kind: "text" },
        { type: "item_final", itemId: "x", status: "completed" },
      ],
      "not a tool",
    ],
    [
      "a tool_update on a text item",
      [
        ready,
        { type: "item_open", itemId: "x", kind: "text" },
        { type: "tool_update", itemId: "x", status: "running" },
      ],
      "not a tool",
    ],
    [
      "a terminal status that moves",
      [
        ready,
        started,
        tool,
        { type: "tool_update", itemId: "k", status: "denied" },
        { type: "tool_update", itemId: "k", status: "running" },
      ],
      "moves from denied",
    ],
    [
      "a final that moves a terminal status",
      [
        ready,
        started,
        tool,
        { type: "tool_update", itemId: "k", status: "failed" },
        { type: "item_final", itemId: "k", status: "completed" },
      ],
      "moves from failed",
    ],
    [
      "an enrich of an unknown item",
      [ready, { type: "item_enrich", itemId: "x", data: {} }],
      "not open",
    ],
    [
      "a request opened twice",
      [
        ready,
        {
          type: "request_open",
          request: {
            requestKey: "r",
            kind: "question",
            offered: [],
            questions: [
              { id: "0", prompt: "p", multiSelect: false, allowOther: true, options: [] },
            ],
          },
        },
        {
          type: "request_open",
          request: {
            requestKey: "r",
            kind: "question",
            offered: [],
            questions: [
              { id: "0", prompt: "p", multiSelect: false, allowOther: true, options: [] },
            ],
          },
        },
      ],
      "opened twice",
    ],
    [
      "a request naming an unknown item",
      [
        ready,
        {
          type: "request_open",
          request: { requestKey: "r", kind: "permission", itemId: "x", offered: [] },
        },
      ],
      "not open",
    ],
    [
      "a close of an unknown request",
      [ready, { type: "request_closed", requestKey: "r", how: "answered" }],
      "not open",
    ],
  ])("reports %s", (_name, stream, problem) => {
    const problems = checkEventInvariants(stream);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toContain(problem);
  });

  it("lets only a subagent's request stay open when its turn ends", () => {
    const problems = [true, false].map((subagent) =>
      checkEventInvariants([
        ready,
        started,
        {
          type: "request_open",
          request: {
            requestKey: "r",
            kind: "permission",
            offered: ["deny"],
            ...(subagent ? { subagent } : {}),
          },
        },
        ended,
      ]),
    );
    expect(problems).toEqual([[], [expect.stringContaining("still open")]]);
  });
});
